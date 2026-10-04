"""Grading: the manifest, the DAG, limits, containment and the report."""

import hashlib
import json
import os
import shutil
import subprocess
import tempfile

from . import canon, runner
from .canon import Fixed2

# Worst verdict first. SEC outranks everything except CE; SKIPPED is last
# because a subtask nobody ran cannot be the worst thing in a report.
VERDICT_RANK = ('CE', 'SEC', 'MLE', 'OLE', 'TLE', 'RE', 'WA', 'AC', 'SKIPPED')
_RANK = dict((v, i) for i, v in enumerate(VERDICT_RANK))

LIMIT_KEYS = ('cpu_ms', 'wall_ms', 'memory_kb', 'output_kb')
DEFAULT_LIMITS = {'cpu_ms': 1000, 'wall_ms': 3000, 'memory_kb': 262144,
                  'output_kb': 64}


class ManifestError(Exception):
    pass


def worst(verdicts):
    best = None
    for v in verdicts:
        if best is None or _RANK.get(v, 99) < _RANK.get(best, 99):
            best = v
    return best


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def load_manifest(bundle):
    path = os.path.join(bundle, 'manifest.json')
    try:
        with open(path, 'rb') as fh:
            man = json.loads(fh.read().decode('utf-8'))
    except Exception:
        raise ManifestError()
    if not isinstance(man, dict):
        raise ManifestError()
    if man.get('version') != 1:
        raise ManifestError()
    lang = man.get('language')
    if lang not in ('python', 'node'):
        raise ManifestError()
    entry = man.get('entry')
    if not isinstance(entry, str) or not entry:
        raise ManifestError()
    cmp_spec = man.get('compare')
    if not isinstance(cmp_spec, dict):
        raise ManifestError()
    mode = cmp_spec.get('mode')
    if mode not in ('exact', 'trim', 'tokens', 'float'):
        raise ManifestError()
    limits = dict(DEFAULT_LIMITS)
    raw_limits = man.get('limits')
    if isinstance(raw_limits, dict):
        for k in LIMIT_KEYS:
            if k in raw_limits:
                if not _is_int(raw_limits[k]) or raw_limits[k] < 0:
                    raise ManifestError()
                limits[k] = raw_limits[k]
    subtasks = man.get('subtasks')
    if not isinstance(subtasks, list) or not subtasks:
        raise ManifestError()

    interactor = man.get('interactor')
    if interactor is not None and not isinstance(interactor, str):
        raise ManifestError()

    seen = set()
    total = 0
    parsed = []
    for st in subtasks:
        if not isinstance(st, dict):
            raise ManifestError()
        sid = st.get('id')
        if not isinstance(sid, str) or sid in seen:
            raise ManifestError()
        weight = st.get('weight')
        if not _is_int(weight):
            raise ManifestError()
        total += weight
        requires = st.get('requires', [])
        if not isinstance(requires, list):
            raise ManifestError()
        for r in requires:
            if not isinstance(r, str) or r not in seen:
                raise ManifestError()
        tests = st.get('tests')
        if not isinstance(tests, list):
            raise ManifestError()
        for t in tests:
            if not isinstance(t, str):
                raise ManifestError()
        st_limits = dict(limits)
        raw = st.get('limits')
        if raw is not None:
            if not isinstance(raw, dict):
                raise ManifestError()
            for k in LIMIT_KEYS:
                if k in raw:
                    if not _is_int(raw[k]) or raw[k] < 0:
                        raise ManifestError()
                    st_limits[k] = raw[k]
        seen.add(sid)
        parsed.append({'id': sid, 'weight': weight, 'requires': list(requires),
                       'tests': list(tests), 'limits': st_limits})
    if total != 100:
        raise ManifestError()

    for st in parsed:
        for t in st['tests']:
            if not os.path.isfile(os.path.join(bundle, 'tests', t + '.in')):
                raise ManifestError()
            if interactor is None and not os.path.isfile(
                    os.path.join(bundle, 'tests', t + '.out')):
                raise ManifestError()

    return {
        'language': lang,
        'entry': entry,
        'mode': mode,
        'abs': cmp_spec.get('abs'),
        'rel': cmp_spec.get('rel'),
        'limits': limits,
        'interactor': interactor,
        'subtasks': parsed,
    }


# ---------------------------------------------------------------- containment

def snapshot(bundle):
    """Metadata of every file under the bundle, excluding out/.

    Metadata rather than content, so the cost of the check depends on how
    many files a bundle has and not on how large they are.
    """
    state = {}
    root = os.path.abspath(bundle)
    skip = os.path.join(root, 'out')
    for dirpath, dirnames, filenames in os.walk(root):
        if dirpath == skip or dirpath.startswith(skip + os.sep):
            dirnames[:] = []
            continue
        dirnames[:] = [d for d in dirnames
                       if os.path.join(dirpath, d) != skip]
        for name in filenames:
            full = os.path.join(dirpath, name)
            rel = os.path.relpath(full, root).replace(os.sep, '/')
            try:
                st = os.lstat(full)
            except OSError:
                continue
            state[rel] = (st.st_mode, st.st_size, st.st_mtime_ns)
    return state


def diff(before, after):
    changed = set()
    for k, v in after.items():
        if before.get(k) != v:
            changed.add(k)
    for k in before:
        if k not in after:
            changed.add(k)
    return sorted(changed, key=lambda s: s.encode('utf-8'))


def fingerprint(state):
    h = hashlib.sha256()
    for k in sorted(state):
        mode, size, mtime = state[k]
        h.update(('%s\0%d\0%d\0%d\n' % (k, mode, size, mtime)).encode('utf-8'))
    return h.hexdigest()


# -------------------------------------------------------------------- journal

class Journal(object):
    def __init__(self, path, fp):
        self.path = path
        self.fp = fp
        self.results = {}
        self.fh = None

    def load(self):
        try:
            with open(self.path, 'rb') as fh:
                lines = fh.read().decode('utf-8').splitlines()
        except OSError:
            return
        if not lines:
            return
        try:
            header = json.loads(lines[0])
        except Exception:
            return
        if not isinstance(header, dict) or header.get('fp') != self.fp:
            return
        for line in lines[1:]:
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except Exception:
                continue
            if isinstance(rec, dict) and isinstance(rec.get('t'), str) and \
                    isinstance(rec.get('r'), dict):
                self.results[rec['t']] = rec['r']

    def begin(self):
        d = os.path.dirname(self.path)
        if d and not os.path.isdir(d):
            os.makedirs(d, exist_ok=True)
        existing = self.results
        tmp = self.path + '.new'
        self.fh = open(tmp, 'wb')
        self._emit({'fp': self.fp})
        for tid, rec in existing.items():
            self._emit({'t': tid, 'r': rec})
        os.replace(tmp, self.path)

    def _emit(self, obj):
        self.fh.write((json.dumps(obj, sort_keys=True) + '\n').encode('utf-8'))
        self.fh.flush()
        os.fsync(self.fh.fileno())

    def record(self, tid, rec):
        self.results[tid] = rec
        if self.fh is not None:
            self._emit({'t': tid, 'r': rec})

    def finish(self):
        if self.fh is not None:
            try:
                self.fh.close()
            except Exception:
                pass
            self.fh = None
        for path in (self.path, self.path + '.new'):
            try:
                os.remove(path)
            except OSError:
                pass


# -------------------------------------------------------------------- scoring

def points_cents(weight, passed, ntests):
    if ntests <= 0:
        return 0
    num = weight * passed * 100
    q, r = divmod(num, ntests)
    twice = 2 * r
    if twice > ntests:
        q += 1
    elif twice == ntests and q % 2 == 1:
        q += 1
    return q


# --------------------------------------------------------------------- grade

def _compile_check(bundle, man, tmpdir):
    sub = os.path.join(bundle, 'submission')
    entry = man['entry']
    if man['language'] == 'python':
        cmd = ['python3', '-m', 'py_compile', entry]
    else:
        cmd = ['node', '--check', entry]
    env = dict(os.environ)
    env['PYTHONPYCACHEPREFIX'] = tmpdir
    try:
        rc = subprocess.run(cmd, cwd=sub, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, env=env).returncode
    except Exception:
        return False
    return rc == 0


def grade(bundle, jobs):
    man = load_manifest(bundle)
    out_dir = os.path.join(bundle, 'out')
    os.makedirs(out_dir, exist_ok=True)
    journal_path = os.path.join(out_dir, 'journal.jsonl')

    tmpdir = tempfile.mkdtemp(prefix='arbiter-')
    try:
        return _grade_inner(bundle, man, jobs, out_dir, journal_path, tmpdir)
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def _grade_inner(bundle, man, jobs, out_dir, journal_path, tmpdir):
    subtasks = man['subtasks']
    max_cents = sum(st['weight'] for st in subtasks) * 100

    compiled = _compile_check(bundle, man, tmpdir)
    if not compiled:
        report = {
            'schema': 'arbiter/report/1',
            'compile': {'status': 'CE'},
            'verdict': 'CE',
            'score': Fixed2(0),
            'max_score': Fixed2(max_cents),
            'subtasks': [{
                'id': st['id'],
                'verdict': 'CE',
                'points': Fixed2(0),
                'max_points': Fixed2(st['weight'] * 100),
                'tests': [],
            } for st in subtasks],
        }
        _write(out_dir, 'report.json', report)
        _write_trace(out_dir, jobs, [])
        try:
            os.remove(journal_path)
        except OSError:
            pass
        return 'CE', Fixed2(0)

    state = snapshot(bundle)
    fp = fingerprint(state)
    journal = Journal(journal_path, fp)
    journal.load()
    journal.begin()

    executed = []
    sub_entry = os.path.abspath(os.path.join(bundle, 'submission', man['entry']))
    if man['language'] == 'python':
        cmd = ['python3', sub_entry]
    else:
        cmd = ['node', sub_entry]
    icmd_base = None
    if man['interactor']:
        ipath = os.path.abspath(os.path.join(bundle, man['interactor']))
        icmd_base = ['python3', ipath]

    results = {}
    out_subtasks = []
    total_cents = 0
    scratch_root = os.path.join(tmpdir, 'scratch')
    os.makedirs(scratch_root, exist_ok=True)
    n = 0

    for st in subtasks:
        blocked = False
        for dep in st['requires']:
            if results.get(dep, {}).get('verdict') != 'AC':
                blocked = True
                break
        if blocked:
            out_subtasks.append({
                'id': st['id'],
                'verdict': 'SKIPPED',
                'points': Fixed2(0),
                'max_points': Fixed2(st['weight'] * 100),
                'tests': [],
            })
            results[st['id']] = {'verdict': 'SKIPPED'}
            continue

        entries = []
        verdicts = []
        passed = 0
        for tid in st['tests']:
            rec = journal.results.get(tid)
            if rec is None:
                n += 1
                scratch = os.path.join(scratch_root, '%d' % n)
                os.makedirs(scratch, exist_ok=True)
                rec = _run_one(bundle, man, cmd, icmd_base, tid, st['limits'],
                               scratch)
                shutil.rmtree(scratch, ignore_errors=True)
                after = snapshot(bundle)
                changed = diff(state, after)
                state = after
                if changed:
                    rec['verdict'] = 'SEC'
                    rec['reason'] = 'bundle_modified'
                    rec['signal'] = None
                    rec['paths'] = changed
                journal.record(tid, rec)
                executed.append(tid)
            entry = {
                'id': tid,
                'verdict': rec['verdict'],
                'exit_code': rec.get('exit_code'),
                'signal': rec.get('signal'),
                'reason': rec.get('reason'),
            }
            if rec.get('paths'):
                entry['paths'] = rec['paths']
            entries.append(entry)
            verdicts.append(rec['verdict'])
            if rec['verdict'] == 'AC':
                passed += 1

        cents = points_cents(st['weight'], passed, len(st['tests']))
        total_cents += cents
        sv = worst(verdicts) if verdicts else 'AC'
        out_subtasks.append({
            'id': st['id'],
            'verdict': sv,
            'points': Fixed2(cents),
            'max_points': Fixed2(st['weight'] * 100),
            'tests': entries,
        })
        results[st['id']] = {'verdict': sv}

    overall = worst([s['verdict'] for s in out_subtasks]) or 'AC'
    report = {
        'schema': 'arbiter/report/1',
        'compile': {'status': 'OK'},
        'verdict': overall,
        'score': Fixed2(total_cents),
        'max_score': Fixed2(max_cents),
        'subtasks': out_subtasks,
    }
    _write(out_dir, 'report.json', report)
    _write_trace(out_dir, jobs, executed)
    journal.finish()
    return overall, Fixed2(total_cents)


def _run_one(bundle, man, cmd, icmd_base, tid, limits, scratch):
    in_path = os.path.join(bundle, 'tests', tid + '.in')
    out_path = os.path.join(bundle, 'tests', tid + '.out')
    if icmd_base is not None and not os.path.isfile(out_path):
        icmd = icmd_base + [os.path.abspath(in_path)]
        oc = runner.run_interactive(cmd, icmd, scratch, limits)
    else:
        oc = runner.run_plain(cmd, scratch, in_path, limits, man['mode'],
                              out_path, man['abs'], man['rel'])
    rec = {'verdict': oc.verdict, 'exit_code': oc.exit_code,
           'signal': oc.signal, 'reason': oc.reason}
    return rec


def _write(out_dir, name, obj):
    path = os.path.join(out_dir, name)
    data = canon.dumpb(obj)
    tmp = path + '.tmp'
    with open(tmp, 'wb') as fh:
        fh.write(data)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)


def _write_trace(out_dir, jobs, executed):
    text = '{"schema":"arbiter/trace/1","jobs":%d,"executed":[%s]}' % (
        jobs, ','.join(canon.esc(t) for t in
                       sorted(executed, key=lambda s: s.encode('utf-8'))))
    path = os.path.join(out_dir, 'trace.json')
    with open(path, 'wb') as fh:
        fh.write(text.encode('utf-8'))
