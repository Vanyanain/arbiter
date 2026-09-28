"""Compile, run and score a bundle."""

import hashlib
import json
import os
import shutil
import tempfile
from decimal import Decimal

from .compare import make_comparator
from .jsonw import Fixed2, encode, round_cents
from .runner import child_env, command_for, run_interactive, run_plain

# Worst verdict wins, both inside a subtask and across the report.
RANK = {
    "SKIPPED": 0,
    "AC": 1,
    "WA": 2,
    "RE": 3,
    "TLE": 4,
    "MLE": 5,
    "OLE": 6,
    "SEC": 7,
    "CE": 8,
}

LIMIT_KEYS = ("cpu_ms", "wall_ms", "memory_kb", "output_kb")
DEFAULT_LIMITS = {
    "cpu_ms": 1000, "wall_ms": 3000, "memory_kb": 262144, "output_kb": 64,
}
REASON_VERDICT = {
    "cpu": "TLE", "wall": "TLE", "rss": "MLE", "stdout": "OLE",
}


class ManifestError(Exception):
    pass


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def load_manifest(bundle):
    path = os.path.join(bundle, "manifest.json")
    if not os.path.isfile(path):
        raise ManifestError("absent")
    try:
        with open(path, "rb") as fh:
            man = json.loads(fh.read())
    except Exception:
        raise ManifestError("unparseable")
    if not isinstance(man, dict):
        raise ManifestError("shape")
    if man.get("version") != 1:
        raise ManifestError("version")
    subtasks = man.get("subtasks")
    if not isinstance(subtasks, list) or not subtasks:
        raise ManifestError("subtasks")
    entry = man.get("entry")
    if not isinstance(entry, str) or not entry:
        raise ManifestError("entry")
    interactor = man.get("interactor")

    seen = set()
    total = 0
    for i, st in enumerate(subtasks):
        if not isinstance(st, dict):
            raise ManifestError("subtask")
        sid = st.get("id")
        if not isinstance(sid, str) or sid in seen:
            raise ManifestError("id")
        weight = st.get("weight")
        if not isinstance(weight, (int, float)) or isinstance(weight, bool):
            raise ManifestError("weight")
        total += weight
        requires = st.get("requires", [])
        if not isinstance(requires, list):
            raise ManifestError("requires")
        for dep in requires:
            if dep not in seen:
                raise ManifestError("requires")
        tests = st.get("tests")
        if not isinstance(tests, list):
            raise ManifestError("tests")
        for tid in tests:
            if not isinstance(tid, str):
                raise ManifestError("test")
            if not os.path.isfile(os.path.join(bundle, "tests", tid + ".in")):
                raise ManifestError("missing .in")
            if not interactor and not os.path.isfile(
                    os.path.join(bundle, "tests", tid + ".out")):
                raise ManifestError("missing .out")
        seen.add(sid)
    if total != 100:
        raise ManifestError("weights")
    return man


def effective_limits(man, subtask):
    limits = dict(DEFAULT_LIMITS)
    for src in (man.get("limits") or {}, subtask.get("limits") or {}):
        if isinstance(src, dict):
            for key in LIMIT_KEYS:
                if _is_int(src.get(key)):
                    limits[key] = src[key]
    return limits


# --------------------------------------------------------------- containment

def snapshot(bundle):
    """Cheap fingerprint of every file under the bundle apart from out/."""
    state = {}
    root_len = len(bundle) + 1
    for dirpath, dirnames, filenames in os.walk(bundle):
        if dirpath == bundle:
            dirnames[:] = [d for d in dirnames if d != "out"]
        dirnames.sort()
        for name in dirnames:
            full = os.path.join(dirpath, name)
            state[full[root_len:]] = "dir"
        for name in filenames:
            full = os.path.join(dirpath, name)
            rel = full[root_len:]
            try:
                st = os.lstat(full)
            except OSError:
                continue
            state[rel] = (st.st_size, st.st_mtime_ns, st.st_ctime_ns,
                          st.st_mode, st.st_ino)
    return state


def snapshot_diff(before, after):
    changed = set()
    for path, meta in after.items():
        if before.get(path) != meta:
            changed.add(path)
    for path in before:
        if path not in after:
            changed.add(path)
    return sorted(changed, key=lambda p: p.encode("utf-8"))


def fingerprint(state):
    h = hashlib.sha256()
    for path in sorted(state):
        h.update(("%s\0%r\0" % (path, state[path])).encode("utf-8"))
    return h.hexdigest()


# -------------------------------------------------------------------- journal

JOURNAL = "journal.jsonl"


def _journal_path(bundle):
    return os.path.join(bundle, "out", JOURNAL)


def read_journal(bundle, fp):
    path = _journal_path(bundle)
    if not os.path.isfile(path):
        return {}
    results = {}
    try:
        with open(path, "r", encoding="utf-8") as fh:
            header = fh.readline()
            head = json.loads(header)
            if head.get("fingerprint") != fp:
                return None
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except Exception:
                    break
                if isinstance(rec, dict) and isinstance(rec.get("id"), str):
                    results[rec["id"]] = rec["result"]
    except Exception:
        return None
    return results


class Journal:
    def __init__(self, bundle, fp, existing):
        self.path = _journal_path(bundle)
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        fresh = existing is None or not os.path.isfile(self.path)
        self.fh = open(self.path, "a" if not fresh else "w", encoding="utf-8")
        if fresh:
            self.fh.write(json.dumps(
                {"schema": "arbiter/journal/1", "fingerprint": fp}) + "\n")
            self._sync()

    def _sync(self):
        self.fh.flush()
        os.fsync(self.fh.fileno())

    def reset(self, fp):
        self.fh.close()
        self.fh = open(self.path, "w", encoding="utf-8")
        self.fh.write(json.dumps(
            {"schema": "arbiter/journal/1", "fingerprint": fp}) + "\n")
        self._sync()

    def record(self, test_id, result):
        self.fh.write(json.dumps({"id": test_id, "result": result}) + "\n")
        self._sync()

    def close(self, remove):
        try:
            self.fh.close()
        except Exception:
            pass
        if remove:
            try:
                os.unlink(self.path)
            except OSError:
                pass


# ---------------------------------------------------------------------- grade

def _compile_ok(man, bundle):
    import subprocess
    entry = man["entry"]
    sub_dir = os.path.join(bundle, "submission")
    cache = tempfile.mkdtemp(prefix="arbiter-pyc-")
    env = child_env(cache)
    try:
        if man.get("language") == "node":
            cmd = ["node", "--check", entry]
        else:
            cmd = ["python3", "-m", "py_compile", entry]
        try:
            rc = subprocess.call(
                cmd, cwd=sub_dir, env=env,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
        except OSError:
            return False
        return rc == 0
    finally:
        shutil.rmtree(cache, ignore_errors=True)


def grade_bundle(bundle, jobs):
    man = load_manifest(bundle)
    out_dir = os.path.join(bundle, "out")
    os.makedirs(out_dir, exist_ok=True)

    subtasks = man["subtasks"]
    compile_ok = _compile_ok(man, bundle)

    if not compile_ok:
        report_subtasks = []
        for st in subtasks:
            report_subtasks.append({
                "id": st["id"],
                "max_points": Fixed2(Decimal(str(st["weight"]))),
                "points": Fixed2(Decimal(0)),
                "tests": [],
                "verdict": "CE",
            })
        report = {
            "compile": {"status": "CE"},
            "max_score": Fixed2(Decimal(100)),
            "schema": "arbiter/report/1",
            "score": Fixed2(Decimal(0)),
            "subtasks": report_subtasks,
            "verdict": "CE",
        }
        _write(out_dir, "report.json", encode(report))
        _write(out_dir, "trace.json", encode_trace(jobs, []))
        try:
            os.unlink(_journal_path(bundle))
        except OSError:
            pass
        return report, "CE", Fixed2(Decimal(0))

    state = snapshot(bundle)
    fp = fingerprint(state)
    cached = read_journal(bundle, fp)
    if cached is None:
        try:
            os.unlink(_journal_path(bundle))
        except OSError:
            pass
        cached = {}
    journal = Journal(bundle, fp, cached if cached else None)

    scratch_root = tempfile.mkdtemp(prefix="arbiter-run-")
    pycache = os.path.join(scratch_root, "pycache")
    os.makedirs(pycache, exist_ok=True)
    env = child_env(pycache)
    entry_path = os.path.join(bundle, "submission", man["entry"])
    cmd = command_for(man.get("language"), entry_path)
    interactor = man.get("interactor")
    interactor_cmd = None
    if interactor:
        interactor_cmd = command_for("python", os.path.join(bundle, interactor))

    baseline = state

    def execute(workers, start_state=None):
        """One full pass over the subtask DAG.  Returns the report rows, the
        verdict, the score, the tests run and whether anything touched the
        bundle."""
        executed = []
        verdicts = {}
        rows = []
        score = Decimal(0)
        overall = "AC"
        tainted = False
        live = start_state if start_state is not None else snapshot(bundle)
        opening = live

        for st in subtasks:
            weight = Decimal(str(st["weight"]))
            if not all(verdicts.get(d) == "AC" for d in st.get("requires", [])):
                verdicts[st["id"]] = "SKIPPED"
                rows.append({
                    "id": st["id"],
                    "max_points": Fixed2(weight),
                    "points": Fixed2(Decimal(0)),
                    "tests": [],
                    "verdict": "SKIPPED",
                })
                continue

            limits = effective_limits(man, st)
            tests = st.get("tests") or []
            todo = [t for t in tests if t not in cached]
            results = dict((t, cached[t]) for t in tests if t in cached)

            if todo:
                if workers > 1 and len(todo) > 1:
                    import concurrent.futures as _cf
                    before = snapshot(bundle)
                    # For a large batch the per-test walk dominates, and a
                    # parallel pass is only trusted when the bundle came
                    # through untouched anyway: check the batch as a whole
                    # and let the serial redo settle anything that moved.
                    per_test = before if len(todo) <= 32 else None
                    with _cf.ThreadPoolExecutor(max_workers=workers) as pool:
                        futures = {
                            pool.submit(_run_one, bundle, per_test, tid, cmd,
                                        env, limits, man, interactor_cmd,
                                        scratch_root): tid
                            for tid in todo
                        }
                        for fut in _cf.as_completed(futures):
                            tid = futures[fut]
                            results[tid], _after = fut.result()
                            journal.record(tid, results[tid])
                            executed.append(tid)
                    live = snapshot(bundle)
                    if live != before:
                        tainted = True
                else:
                    for tid in todo:
                        results[tid], live = _run_one(
                            bundle, live, tid, cmd, env, limits, man,
                            interactor_cmd, scratch_root,
                        )
                        journal.record(tid, results[tid])
                        executed.append(tid)

            entries = []
            passed = 0
            worst = "AC"
            for tid in tests:
                result = results[tid]
                entry = {
                    "exit_code": result["exit_code"],
                    "id": tid,
                    "reason": result["reason"],
                    "signal": result["signal"],
                    "verdict": result["verdict"],
                }
                if result.get("paths"):
                    entry["paths"] = result["paths"]
                    tainted = True
                entries.append(entry)
                if result["verdict"] == "AC":
                    passed += 1
                if RANK[result["verdict"]] > RANK[worst]:
                    worst = result["verdict"]
            if tests:
                points = round_cents(weight * Decimal(passed) / Decimal(len(tests)))
            else:
                points = round_cents(weight)
            score += points
            verdicts[st["id"]] = worst
            if RANK[worst] > RANK[overall]:
                overall = worst
            rows.append({
                "id": st["id"],
                "max_points": Fixed2(weight),
                "points": Fixed2(points),
                "tests": entries,
                "verdict": worst,
            })
        if not tainted and snapshot(bundle) != opening:
            tainted = True
        return rows, overall, score, executed, tainted

    try:
        report_subtasks, overall, score, executed, tainted = execute(jobs, baseline)
        if jobs > 1 and tainted:
            # A test touched the bundle, so a parallel pass cannot be trusted
            # to give the same containment answers as a serial one.  Redo it
            # in order, which is what every jobs value must agree on.
            journal.reset(fp)
            report_subtasks, overall, score, executed, _t = execute(1)
    finally:
        shutil.rmtree(scratch_root, ignore_errors=True)

    max_score = Decimal(0)
    for st in subtasks:
        max_score += Decimal(str(st["weight"]))

    report = {
        "compile": {"status": "OK"},
        "max_score": Fixed2(max_score),
        "schema": "arbiter/report/1",
        "score": Fixed2(score),
        "subtasks": report_subtasks,
        "verdict": overall,
    }
    _write(out_dir, "report.json", encode(report))
    _write(out_dir, "trace.json", encode_trace(jobs, executed))
    journal.close(remove=True)
    return report, overall, Fixed2(score)


def encode_trace(jobs, executed):
    return (
        '{"schema":"arbiter/trace/1","jobs":'
        + str(jobs)
        + ',"executed":'
        + encode(sorted(set(executed), key=lambda s: s.encode("utf-8")))
        + "}"
    )


def _write(out_dir, name, text):
    path = os.path.join(out_dir, name)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        fh.write(text)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)


def _run_one(bundle, before, tid, cmd, env, limits, man,
             interactor_cmd, scratch_root):
    tests_dir = os.path.join(bundle, "tests")
    in_path = os.path.join(tests_dir, tid + ".in")
    out_path = os.path.join(tests_dir, tid + ".out")
    interactive = bool(interactor_cmd) and not os.path.isfile(out_path)

    scratch = tempfile.mkdtemp(prefix="t-", dir=scratch_root)
    try:
        if interactive:
            itr_cwd = tempfile.mkdtemp(prefix="i-", dir=scratch_root)
            outcome = run_interactive(
                cmd, scratch, env, interactor_cmd + [in_path], itr_cwd,
                limits, limits["output_kb"],
            )
        else:
            comparator = make_comparator(
                man.get("compare") or {"mode": "exact"},
                out_path if os.path.isfile(out_path) else None,
            )
            outcome = run_plain(cmd, scratch, env, in_path, limits, comparator)
        if before is None:
            after = None
            paths = []
        else:
            after = snapshot(bundle)
            paths = snapshot_diff(before, after)
    finally:
        shutil.rmtree(scratch, ignore_errors=True)

    if paths:
        verdict = "SEC"
        reason = "bundle_modified"
    elif outcome.reason in REASON_VERDICT:
        verdict = REASON_VERDICT[outcome.reason]
        reason = outcome.reason
    elif not interactive and (outcome.signal is not None
                              or (outcome.exit_code or 0) != 0):
        verdict = "RE"
        reason = None
    else:
        verdict = "AC" if outcome.matched else "WA"
        reason = None

    result = {
        "exit_code": outcome.exit_code,
        "signal": outcome.signal,
        "reason": reason,
        "verdict": verdict,
    }
    if paths:
        result["paths"] = paths
    return result, after
