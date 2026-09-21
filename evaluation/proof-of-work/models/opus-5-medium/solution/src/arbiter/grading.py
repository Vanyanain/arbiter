"""Grading orchestration: containment, journalling, scoring and reporting
(instruction.md sections 4, 8, 9 and 10)."""

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from fractions import Fraction

from .canon import Cents, canonical_bytes, cents_from_fraction
from .compare import outputs_match
from .manifest import effective_limits
from . import runner

__all__ = ["grade_bundle", "write_atomic", "PRECEDENCE"]

PRECEDENCE = ("CE", "SEC", "RE", "MLE", "TLE", "OLE", "WA", "AC", "SKIPPED")
_RANK = {name: index for index, name in enumerate(PRECEDENCE)}

JOURNAL_NAME = "journal.jsonl"
_SKIP_DIRS = ("out", "__pycache__")


def _interpreter(language):
    if language == "node":
        return shutil.which("node") or "node"
    found = shutil.which("python3")
    if found:
        return found
    return sys.executable or "python3"


# --------------------------------------------------------------------------
# durable writes
# --------------------------------------------------------------------------

def write_atomic(path, data):
    directory = os.path.dirname(path)
    fd, temp = tempfile.mkstemp(dir=directory, prefix=".arbiter-")
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(temp, path)
        temp = None
    finally:
        if temp is not None and os.path.exists(temp):
            os.unlink(temp)
    _sync_dir(directory)


def _sync_dir(directory):
    try:
        fd = os.open(directory, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        pass
    finally:
        os.close(fd)


# --------------------------------------------------------------------------
# containment
# --------------------------------------------------------------------------

def digest_tree(root):
    """Map every file under root (bar out/ and __pycache__) to a digest."""
    table = {}
    root = os.path.abspath(root)
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        rel_dir = os.path.relpath(dirpath, root)
        if rel_dir == ".":
            rel_dir = ""
        dirnames[:] = sorted(d for d in dirnames if not _excluded(rel_dir, d))
        for name in sorted(filenames):
            rel = os.path.join(rel_dir, name) if rel_dir else name
            full = os.path.join(dirpath, name)
            table[rel] = _file_digest(full)
    return table


def _excluded(rel_dir, name):
    if name == "__pycache__":
        return True
    if rel_dir == "" and name == "out":
        return True
    return False


def _file_digest(path):
    try:
        if os.path.islink(path):
            return "l:" + hashlib.sha256(
                os.readlink(path).encode("utf-8", "surrogateescape")).hexdigest()
        digest = hashlib.sha256()
        with open(path, "rb") as fh:
            while True:
                chunk = fh.read(1 << 16)
                if not chunk:
                    break
                digest.update(chunk)
        return digest.hexdigest()
    except (IOError, OSError):
        return "unreadable"


def _fingerprint(table):
    digest = hashlib.sha256()
    for rel in sorted(table.keys(), key=lambda s: s.encode("utf-8", "surrogateescape")):
        digest.update(rel.encode("utf-8", "surrogateescape"))
        digest.update(b"\0")
        digest.update(table[rel].encode("ascii"))
        digest.update(b"\n")
    return digest.hexdigest()


def _changed_paths(before, after):
    names = set(before) | set(after)
    changed = [n for n in names if before.get(n) != after.get(n)]
    changed.sort(key=lambda s: s.encode("utf-8", "surrogateescape"))
    return changed


# --------------------------------------------------------------------------
# journal
# --------------------------------------------------------------------------

class Journal(object):
    def __init__(self, path, fingerprint):
        self.path = path
        self.fingerprint = fingerprint
        self.completed = {}
        self._lock = threading.Lock()
        self._fh = None

    def load(self):
        try:
            with open(self.path, "rb") as fh:
                lines = fh.read().decode("utf-8", "replace").split("\n")
        except (IOError, OSError):
            return
        if not lines:
            return
        try:
            header = json.loads(lines[0])
        except Exception:
            self.discard()
            return
        if not isinstance(header, dict) or header.get("fingerprint") != self.fingerprint:
            self.discard()
            return
        for line in lines[1:]:
            if not line.strip():
                continue
            try:
                record = json.loads(line)
            except Exception:
                break          # a torn tail: everything after it is unusable
            if not isinstance(record, dict) or "test" not in record:
                break
            self.completed[record["test"]] = record.get("result")

    def discard(self):
        self.completed = {}
        try:
            os.unlink(self.path)
        except OSError:
            pass

    def open(self):
        exists = os.path.isfile(self.path)
        self._fh = open(self.path, "ab", 0)
        if not exists:
            self._fh.write(canonical_bytes(
                {"fingerprint": self.fingerprint, "schema": "arbiter/journal/1"}) + b"\n")
            os.fsync(self._fh.fileno())
            _sync_dir(os.path.dirname(self.path))

    def record(self, test_id, result):
        with self._lock:
            if self._fh is None:
                return
            payload = json.dumps({"test": test_id, "result": result},
                                 sort_keys=True, separators=(",", ":"))
            self._fh.write(payload.encode("utf-8") + b"\n")
            os.fsync(self._fh.fileno())

    def close(self, remove):
        with self._lock:
            if self._fh is not None:
                try:
                    self._fh.close()
                except OSError:
                    pass
                self._fh = None
        if remove:
            try:
                os.unlink(self.path)
            except OSError:
                pass
            _sync_dir(os.path.dirname(self.path))


# --------------------------------------------------------------------------
# one test
# --------------------------------------------------------------------------

def _execute_test(bundle, manifest, subtask, test_id, limits, language, entry_path):
    interactor = manifest.get("interactor")
    out_path = os.path.join(bundle, "tests", test_id + ".out")
    in_path = os.path.join(bundle, "tests", test_id + ".in")
    is_interactive = interactor is not None and not os.path.isfile(out_path)

    scratch = tempfile.mkdtemp(prefix="arbiter-scratch-")
    interpreter = _interpreter(language)
    argv = [interpreter, entry_path]
    env = runner.child_env(scratch)

    before = digest_tree(bundle)
    try:
        if is_interactive:
            inter_scratch = tempfile.mkdtemp(prefix="arbiter-inter-")
            try:
                outcome = runner.run_interactive(
                    argv, scratch, env,
                    [_interpreter("python"), os.path.join(bundle, interactor), in_path],
                    inter_scratch, limits)
            finally:
                shutil.rmtree(inter_scratch, ignore_errors=True)
            run = outcome.submission
        else:
            outcome = None
            run = runner.run_batch(argv, scratch, env, in_path, limits)
    finally:
        after = digest_tree(bundle)
        shutil.rmtree(scratch, ignore_errors=True)

    changed = _changed_paths(before, after)

    if run.killed_for in ("rss", "cpu", "wall", "stdout"):
        exit_code, signal_name = None, "SIGKILL"
    else:
        exit_code, signal_name = run.exit_code, run.signal_name

    verdict = None
    reason = None
    paths = None

    if changed:
        verdict, reason = "SEC", "bundle_modified"
        paths = changed
    elif run.killed_for == "rss" or run.rss_kb > int(limits["memory_kb"]):
        verdict, reason = "MLE", "rss"
        exit_code, signal_name = None, "SIGKILL"
    elif (run.killed_for == "cpu" or run.cpu_ms > int(limits["cpu_ms"])
          or run.signal_name == "SIGXCPU"):
        verdict, reason = "TLE", "cpu"
        exit_code, signal_name = None, "SIGKILL"
    elif run.killed_for == "wall":
        verdict, reason = "TLE", "wall"
        exit_code, signal_name = None, "SIGKILL"
    elif run.killed_for == "stdout" or run.stdout_bytes > int(limits["output_kb"]) * 1024:
        verdict, reason = "OLE", "stdout"
        exit_code, signal_name = None, "SIGKILL"
    elif is_interactive:
        if outcome.interactor_exit == 0:
            verdict = "AC"
        else:
            verdict = "WA"
    elif exit_code not in (0, None) or signal_name is not None:
        verdict = "RE"
    else:
        expected = b""
        try:
            with open(out_path, "rb") as fh:
                expected = fh.read()
        except (IOError, OSError):
            expected = b""
        verdict = "AC" if outputs_match(run.stdout, expected,
                                        manifest["compare"]) else "WA"

    entry = {
        "id": test_id,
        "verdict": verdict,
        "reason": reason,
        "exit_code": exit_code,
        "signal": signal_name,
    }
    if paths is not None:
        entry["paths"] = paths
    trace = {
        "id": test_id,
        "cpu_ms": run.cpu_ms,
        "wall_ms": run.wall_ms,
        "rss_kb": run.rss_kb,
        "stdout_bytes": run.stdout_bytes,
    }
    return entry, trace


# --------------------------------------------------------------------------
# compile
# --------------------------------------------------------------------------

def _compile_ok(bundle, manifest):
    language = manifest["language"]
    entry = manifest["entry"]
    submission = os.path.join(bundle, "submission")
    cache = tempfile.mkdtemp(prefix="arbiter-pyc-")
    env = dict(os.environ)
    env["PYTHONPYCACHEPREFIX"] = cache
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    if language == "node":
        argv = [_interpreter("node"), "--check", entry]
    else:
        argv = [_interpreter("python"), "-m", "py_compile", entry]
    try:
        proc = subprocess.run(argv, cwd=submission, env=env,
                              stdin=subprocess.DEVNULL,
                              stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL,
                              timeout=60)
        code = proc.returncode
    except Exception:
        code = 1
    finally:
        shutil.rmtree(cache, ignore_errors=True)
    return code == 0


# --------------------------------------------------------------------------
# the grade
# --------------------------------------------------------------------------

def grade_bundle(bundle, manifest, jobs):
    out_dir = os.path.join(bundle, "out")
    os.makedirs(out_dir, exist_ok=True)

    table = digest_tree(bundle)
    fingerprint = _fingerprint(table)
    journal = Journal(os.path.join(out_dir, JOURNAL_NAME), fingerprint)
    journal.load()

    entry_path = os.path.join(bundle, "submission", manifest["entry"])
    language = manifest["language"]

    compiled = _compile_ok(bundle, manifest)

    executed = []
    executed_lock = threading.Lock()
    trace_details = []

    subtask_reports = []
    total_cents = 0
    full_weight = {}

    if not compiled:
        journal.discard()
        for subtask in manifest["subtasks"]:
            subtask_reports.append({
                "id": subtask["id"],
                "verdict": "CE",
                "points": Cents(0),
                "max_points": Cents(int(subtask["weight"]) * 100),
                "tests": [],
            })
        report = {
            "schema": "arbiter/report/1",
            "verdict": "CE",
            "score": Cents(0),
            "max_score": Cents(10000),
            "compile": {"status": "CE"},
            "subtasks": subtask_reports,
        }
        _write_outputs(out_dir, report, jobs, executed)
        journal.close(remove=True)
        return report

    journal.open()

    try:
        for subtask in manifest["subtasks"]:
            weight = int(subtask["weight"])
            tests = list(subtask.get("tests") or [])
            gated = any(not full_weight.get(dep, False)
                        for dep in subtask.get("requires") or [])
            if gated:
                subtask_reports.append({
                    "id": subtask["id"],
                    "verdict": "SKIPPED",
                    "points": Cents(0),
                    "max_points": Cents(weight * 100),
                    "tests": [],
                })
                full_weight[subtask["id"]] = (weight == 0)
                continue

            limits = effective_limits(manifest, subtask)
            results = {}

            pending = []
            for test_id in tests:
                cached = journal.completed.get(test_id)
                if isinstance(cached, dict) and cached.get("verdict"):
                    results[test_id] = _rehydrate(test_id, cached)
                else:
                    pending.append(test_id)

            def work(test_id):
                entry, trace = _execute_test(bundle, manifest, subtask, test_id,
                                             limits, language, entry_path)
                journal.record(test_id, {
                    "verdict": entry["verdict"],
                    "reason": entry["reason"],
                    "exit_code": entry["exit_code"],
                    "signal": entry["signal"],
                    "paths": entry.get("paths"),
                })
                with executed_lock:
                    executed.append(test_id)
                    trace_details.append(trace)
                return test_id, entry

            if pending:
                width = max(1, min(int(jobs), len(pending)))
                if width == 1:
                    for test_id in pending:
                        tid, entry = work(test_id)
                        results[tid] = entry
                else:
                    import concurrent.futures as futures
                    with futures.ThreadPoolExecutor(max_workers=width) as pool:
                        for tid, entry in pool.map(work, pending):
                            results[tid] = entry

            entries = [results[test_id] for test_id in tests]
            if entries:
                verdict = min((e["verdict"] for e in entries), key=lambda v: _RANK[v])
                passing = sum(1 for e in entries if e["verdict"] == "AC")
                points = cents_from_fraction(Fraction(weight * passing, len(entries)))
            else:
                verdict = "AC"
                points = Cents(weight * 100)
            total_cents += points.cents
            full_weight[subtask["id"]] = (points.cents == weight * 100)
            subtask_reports.append({
                "id": subtask["id"],
                "verdict": verdict,
                "points": points,
                "max_points": Cents(weight * 100),
                "tests": entries,
            })
    except BaseException:
        journal.close(remove=False)
        raise

    scored = [s for s in subtask_reports if s["verdict"] != "SKIPPED"]
    if scored:
        overall = min((s["verdict"] for s in scored), key=lambda v: _RANK[v])
    else:
        overall = "SKIPPED"

    score = cents_from_fraction(Fraction(total_cents, 100))
    report = {
        "schema": "arbiter/report/1",
        "verdict": overall,
        "score": score,
        "max_score": Cents(10000),
        "compile": {"status": "OK"},
        "subtasks": subtask_reports,
    }
    _write_outputs(out_dir, report, jobs, executed, trace_details)
    journal.close(remove=True)
    return report


def _rehydrate(test_id, cached):
    entry = {
        "id": test_id,
        "verdict": cached.get("verdict"),
        "reason": cached.get("reason"),
        "exit_code": cached.get("exit_code"),
        "signal": cached.get("signal"),
    }
    paths = cached.get("paths")
    if paths:
        entry["paths"] = list(paths)
    return entry


def _write_outputs(out_dir, report, jobs, executed, details=None):
    write_atomic(os.path.join(out_dir, "report.json"), canonical_bytes(report))
    trace = {
        "schema": "arbiter/trace/1",
        "jobs": int(jobs),
        "executed": sorted(executed, key=lambda s: s.encode("utf-8")),
    }
    write_atomic(os.path.join(out_dir, "trace.json"), canonical_bytes(trace))
