"""Manifest loading and validation (instruction.md section 3.1)."""

import json
import os

__all__ = ["ManifestError", "load_manifest", "effective_limits"]

_LIMIT_KEYS = ("cpu_ms", "wall_ms", "memory_kb", "output_kb")
_MODES = ("exact", "trim", "tokens", "float")


class ManifestError(Exception):
    pass


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def load_manifest(bundle):
    path = os.path.join(bundle, "manifest.json")
    try:
        with open(path, "rb") as fh:
            raw = fh.read()
    except (IOError, OSError):
        raise ManifestError("absent")
    try:
        data = json.loads(raw.decode("utf-8"))
    except Exception:
        raise ManifestError("unparseable")
    if not isinstance(data, dict):
        raise ManifestError("unparseable")

    if data.get("version") != 1 or not _is_int(data.get("version")):
        raise ManifestError("version")

    language = data.get("language")
    if language not in ("python", "node"):
        raise ManifestError("language")

    entry = data.get("entry")
    if not isinstance(entry, str) or entry == "":
        raise ManifestError("entry")

    compare = data.get("compare")
    if not isinstance(compare, dict) or compare.get("mode") not in _MODES:
        raise ManifestError("compare")

    limits = data.get("limits")
    if not isinstance(limits, dict):
        raise ManifestError("limits")
    for key in _LIMIT_KEYS:
        if not _is_int(limits.get(key)) or limits[key] <= 0:
            raise ManifestError("limits." + key)

    interactor = data.get("interactor", None)
    if interactor is not None and not isinstance(interactor, str):
        raise ManifestError("interactor")
    if interactor is not None:
        if not os.path.isfile(os.path.join(bundle, interactor)):
            raise ManifestError("interactor-missing")

    subtasks = data.get("subtasks")
    if not isinstance(subtasks, list) or not subtasks:
        raise ManifestError("subtasks")

    seen_subtasks = []
    seen_tests = set()
    total_weight = 0
    for entry_st in subtasks:
        if not isinstance(entry_st, dict):
            raise ManifestError("subtask")
        sid = entry_st.get("id")
        if not isinstance(sid, str) or sid == "":
            raise ManifestError("subtask.id")
        if sid in seen_subtasks:
            raise ManifestError("duplicate-subtask")
        weight = entry_st.get("weight")
        if not _is_int(weight) or weight < 0:
            raise ManifestError("subtask.weight")
        total_weight += weight

        requires = entry_st.get("requires")
        if not isinstance(requires, list):
            raise ManifestError("subtask.requires")
        for need in requires:
            if not isinstance(need, str) or need not in seen_subtasks:
                raise ManifestError("requires")

        tests = entry_st.get("tests")
        if not isinstance(tests, list):
            raise ManifestError("subtask.tests")
        for tid in tests:
            if not isinstance(tid, str) or tid == "":
                raise ManifestError("test.id")
            if tid in seen_tests:
                raise ManifestError("duplicate-test")
            seen_tests.add(tid)
            in_path = os.path.join(bundle, "tests", tid + ".in")
            if not os.path.isfile(in_path):
                raise ManifestError("test-input")
            out_path = os.path.join(bundle, "tests", tid + ".out")
            if not os.path.isfile(out_path) and interactor is None:
                raise ManifestError("test-output")

        sub_limits = entry_st.get("limits")
        if sub_limits is not None:
            if not isinstance(sub_limits, dict):
                raise ManifestError("subtask.limits")
            for key, value in sub_limits.items():
                if key not in _LIMIT_KEYS:
                    raise ManifestError("subtask.limits." + str(key))
                if not _is_int(value) or value <= 0:
                    raise ManifestError("subtask.limits." + key)

        seen_subtasks.append(sid)

    if total_weight != 100:
        raise ManifestError("weights")

    return data


def effective_limits(manifest, subtask):
    limits = dict(manifest["limits"])
    override = subtask.get("limits")
    if isinstance(override, dict):
        for key in _LIMIT_KEYS:
            if key in override:
                limits[key] = override[key]
    return limits
