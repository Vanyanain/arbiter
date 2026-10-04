#!/usr/bin/env python3
"""Arbiter: a newline-delimited JSON service over stdin/stdout."""

import json
import os
import sys

sys.setrecursionlimit(100000)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

try:
    from arbiter import canon, grading, sessionlog  # noqa: E402
except Exception:  # pragma: no cover - a fatal start-up failure
    sys.stderr.write('arbiter: cannot load the engine\n')
    sys.exit(2)

OPS = ('ping', 'grade', 'replay', 'audit', 'quit')


def respond(obj):
    sys.stdout.write(_render(obj))
    sys.stdout.write('\n')
    sys.stdout.flush()


def _render(obj):
    parts = []
    for k, v in obj:
        parts.append('%s:%s' % (canon.esc(k), canon.dumps(v)))
    return '{' + ','.join(parts) + '}'


def fail(op, code):
    respond([('ok', False), ('op', op), ('error', {'code': code})])


def _bundle_of(req):
    b = req.get('bundle')
    if not isinstance(b, str) or not b:
        return None, 'E_ARGS'
    path = b if os.path.isabs(b) else os.path.abspath(b)
    if not os.path.isdir(path):
        return None, 'E_BUNDLE'
    if not os.access(path, os.R_OK):
        return None, 'E_BUNDLE'
    return path, None


def handle(req):
    op = req.get('op') if isinstance(req, dict) else None
    if not isinstance(op, str) or op not in OPS:
        fail(op if isinstance(op, str) else None, 'E_OP')
        return False

    if op == 'ping':
        respond([('ok', True), ('op', 'ping'), ('schema', 'arbiter/1')])
        return False

    if op == 'quit':
        respond([('ok', True), ('op', 'quit')])
        return True

    raw_bundle = req.get('bundle')
    if not isinstance(raw_bundle, str) or not raw_bundle:
        fail(op, 'E_ARGS')
        return False

    jobs = 1
    if op == 'grade':
        jobs = req.get('jobs', 1)
        if jobs is None:
            jobs = 1
        if not isinstance(jobs, int) or isinstance(jobs, bool) or \
                jobs < 1 or jobs > 8:
            fail(op, 'E_ARGS')
            return False

    bundle, err = _bundle_of(req)
    if err is not None:
        fail(op, err)
        return False

    if op == 'grade':
        try:
            verdict, score = grading.grade(bundle, jobs)
        except grading.ManifestError:
            fail(op, 'E_MANIFEST')
            return False
        respond([('ok', True), ('op', 'grade'), ('verdict', verdict),
                 ('score', score)])
        return False

    try:
        man = grading.load_manifest(bundle)
    except grading.ManifestError:
        fail(op, 'E_MANIFEST')
        return False

    out_dir = os.path.join(bundle, 'out')
    try:
        os.makedirs(out_dir, exist_ok=True)
    except OSError:
        fail(op, 'E_BUNDLE')
        return False

    if op == 'replay':
        a = sessionlog.analyse(bundle, man['entry'])
        grading._write(out_dir, 'session.json', sessionlog.session_report(a))
        respond([('ok', True), ('op', 'replay'), ('status', a.status),
                 ('max_severity', a.max_severity)])
        return False

    sig = sessionlog.read_sig(bundle)
    want = [s for s, _ in sessionlog.sig_checkpoints(sig)]
    a = sessionlog.analyse(bundle, None, want)
    rep = sessionlog.audit_report(bundle, a, sig)
    grading._write(out_dir, 'audit.json', rep)
    respond([('ok', True), ('op', 'audit'), ('status', rep['status']),
             ('root', rep['root'])])
    return False


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            fail(None, 'E_OP')
            continue
        try:
            if handle(req):
                return 0
        except Exception:
            op = req.get('op') if isinstance(req, dict) else None
            sys.stderr.write('arbiter: internal error\n')
            try:
                import traceback
                traceback.print_exc(file=sys.stderr)
            except Exception:
                pass
            fail(op if isinstance(op, str) else None, 'E_BUNDLE')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(2)
    except BrokenPipeError:
        sys.exit(2)
    except Exception:
        sys.stderr.write('arbiter: fatal error\n')
        sys.exit(2)
