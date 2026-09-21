"""The newline-delimited JSON server (instruction.md section 2)."""

import json
import os
import sys

from .canon import Cents, canonical
from .grading import grade_bundle, write_atomic
from .manifest import ManifestError, load_manifest
from .sessionlog import audit_document, replay_session, session_document
from .canon import canonical_bytes

_OPS = ("ping", "grade", "replay", "audit", "quit")


class RequestError(Exception):
    def __init__(self, code):
        Exception.__init__(self, code)
        self.code = code


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _bundle_of(request):
    bundle = request.get("bundle")
    if not isinstance(bundle, str) or bundle == "":
        raise RequestError("E_ARGS")
    path = bundle
    if not os.path.isdir(path):
        raise RequestError("E_BUNDLE")
    if not os.access(path, os.R_OK | os.X_OK):
        raise RequestError("E_BUNDLE")
    return os.path.abspath(path)


def _manifest_of(bundle):
    try:
        return load_manifest(bundle)
    except ManifestError:
        raise RequestError("E_MANIFEST")


def _out_dir(bundle):
    out = os.path.join(bundle, "out")
    try:
        os.makedirs(out, exist_ok=True)
    except OSError:
        raise RequestError("E_BUNDLE")
    return out


def handle(request):
    if not isinstance(request, dict):
        raise RequestError("E_OP")
    op = request.get("op")
    if not isinstance(op, str) or op not in _OPS:
        raise RequestError("E_OP")

    if op == "ping":
        return {"ok": True, "op": "ping", "schema": "arbiter/1"}, False

    if op == "quit":
        return {"ok": True, "op": "quit"}, True

    if op == "grade":
        jobs = request.get("jobs", 1)
        if jobs is None:
            jobs = 1
        if not _is_int(jobs) or jobs < 1 or jobs > 8:
            raise RequestError("E_ARGS")
        bundle = _bundle_of(request)
        manifest = _manifest_of(bundle)
        _out_dir(bundle)
        report = grade_bundle(bundle, manifest, jobs)
        return ({"ok": True, "op": "grade",
                 "verdict": report["verdict"],
                 "score": report["score"]}, False)

    bundle = _bundle_of(request)
    manifest = _manifest_of(bundle)
    out = _out_dir(bundle)
    entry_path = os.path.join(bundle, "submission", manifest["entry"])
    result = replay_session(bundle, entry_path)

    if op == "replay":
        document = session_document(result)
        write_atomic(os.path.join(out, "session.json"), canonical_bytes(document))
        return ({"ok": True, "op": "replay",
                 "status": document["status"],
                 "max_severity": document["max_severity"]}, False)

    document = audit_document(bundle, result)
    write_atomic(os.path.join(out, "audit.json"), canonical_bytes(document))
    return ({"ok": True, "op": "audit",
             "status": document["status"],
             "root": document["root"]}, False)


def serve(stdin, stdout):
    while True:
        line = stdin.readline()
        if line == "":
            return 0
        line = line.strip()
        if line == "":
            continue
        op_name = None
        try:
            request = json.loads(line)
        except Exception:
            request = None
        if isinstance(request, dict):
            candidate = request.get("op")
            if isinstance(candidate, str):
                op_name = candidate
        try:
            if request is None:
                raise RequestError("E_OP")
            response, finished = handle(request)
        except RequestError as exc:
            response = {"ok": False, "op": op_name,
                        "error": {"code": exc.code}}
            finished = False
        except Exception:
            response = {"ok": False, "op": op_name,
                        "error": {"code": "E_BUNDLE"}}
            finished = False
        stdout.write(canonical(response))
        stdout.write("\n")
        stdout.flush()
        if finished:
            return 0


def main(argv=None):
    try:
        stdin = sys.stdin
        stdout = sys.stdout
    except Exception:
        return 2
    try:
        return serve(stdin, stdout)
    except KeyboardInterrupt:
        return 0
    except BrokenPipeError:
        return 0
    except Exception:
        return 2
