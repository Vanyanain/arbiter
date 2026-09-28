"""The newline-delimited JSON protocol front end."""

import json
import os
import sys

from .grade import ManifestError, grade_bundle, load_manifest
from .jsonw import encode_string
from .session import audit_bundle, replay_bundle


def _write(line):
    sys.stdout.write(line + "\n")
    sys.stdout.flush()


def _ok(op, extra=""):
    _write('{"ok":true,"op":' + encode_string(op) + extra + "}")


def _err(op, code):
    _write('{"ok":false,"op":' + encode_string(op or "")
           + ',"error":{"code":' + encode_string(code) + "}}")


def _bundle_arg(req):
    bundle = req.get("bundle")
    if not isinstance(bundle, str) or not bundle:
        return None, "E_ARGS"
    if not os.path.isdir(bundle):
        return None, "E_BUNDLE"
    return bundle, None


def handle(req):
    """Returns True when the engine should exit."""
    if not isinstance(req, dict):
        _err("", "E_OP")
        return False
    op = req.get("op")
    if not isinstance(op, str) or op not in ("ping", "grade", "replay",
                                             "audit", "quit"):
        _err(op if isinstance(op, str) else "", "E_OP")
        return False

    if op == "ping":
        _ok("ping", ',"schema":"arbiter/1"')
        return False
    if op == "quit":
        _ok("quit")
        return True

    bundle, code = _bundle_arg(req)
    if code:
        _err(op, code)
        return False

    if op == "grade":
        jobs = req.get("jobs", 1)
        if jobs is None:
            jobs = 1
        if not isinstance(jobs, int) or isinstance(jobs, bool) \
                or jobs < 1 or jobs > 8:
            _err(op, "E_ARGS")
            return False
        try:
            _report, verdict, score = grade_bundle(bundle, jobs)
        except ManifestError:
            _err(op, "E_MANIFEST")
            return False
        except OSError:
            _err(op, "E_BUNDLE")
            return False
        _ok("grade", ',"verdict":' + encode_string(verdict)
            + ',"score":' + str(score))
        return False

    log = os.path.join(bundle, "session.jsonl")
    try:
        man = load_manifest(bundle)
    except ManifestError:
        _err(op, "E_MANIFEST")
        return False
    if not os.path.isfile(log):
        _err(op, "E_BUNDLE")
        return False
    out_dir = os.path.join(bundle, "out")
    try:
        os.makedirs(out_dir, exist_ok=True)
    except OSError:
        _err(op, "E_BUNDLE")
        return False

    from .grade import _write as write_artifact
    from .jsonw import encode

    if op == "replay":
        doc = replay_bundle(log, os.path.join(bundle, "submission", man["entry"]))
        write_artifact(out_dir, "session.json", encode(doc))
        _ok("replay", ',"status":' + encode_string(doc["status"])
            + ',"max_severity":'
            + (encode_string(doc["max_severity"])
               if doc["max_severity"] is not None else "null"))
        return False

    doc = audit_bundle(log, os.path.join(bundle, "session.sig"))
    write_artifact(out_dir, "audit.json", encode(doc))
    _ok("audit", ',"status":' + encode_string(doc["status"])
        + ',"root":' + encode_string(doc["root"]))
    return False


def main():
    stdin = sys.stdin
    try:
        while True:
            raw = stdin.readline()
            if not raw:
                break
            raw = raw.strip()
            if not raw:
                continue
            try:
                req = json.loads(raw)
            except Exception:
                _err("", "E_OP")
                continue
            try:
                if handle(req):
                    return 0
            except Exception as exc:  # never let one request kill the engine
                sys.stderr.write("arbiter: %r\n" % (exc,))
                op = req.get("op") if isinstance(req, dict) else ""
                _err(op if isinstance(op, str) else "", "E_BUNDLE")
    except KeyboardInterrupt:
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
