"""Output comparison (instruction.md section 4.5)."""

import re

__all__ = ["outputs_match"]

_DECIMAL = re.compile(r"^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$")
_NAN = re.compile(r"^[+-]?nan$", re.IGNORECASE)

_WHITESPACE = b" \t\n\r\v\f"


def _decode(data):
    return data.decode("utf-8", "surrogateescape")


def _tokens(data):
    return _decode(data).split()


def _trim(data):
    text = data.replace(b"\r\n", b"\n")
    lines = text.split(b"\n")
    lines = [ln.rstrip(_WHITESPACE) for ln in lines]
    while lines and lines[-1] == b"":
        lines.pop()
    return b"\n".join(lines)


def _numbers_match(actual, expected, abs_tol, rel_tol):
    if _NAN.match(actual) or _NAN.match(expected):
        return False
    if _DECIMAL.match(actual) and _DECIMAL.match(expected):
        try:
            a = float(actual)
            b = float(expected)
        except (ValueError, OverflowError):
            return actual == expected
        if a != a or b != b:
            return False
        if a in (float("inf"), float("-inf")) or b in (float("inf"), float("-inf")):
            return actual == expected
        delta = abs(a - b)
        if delta <= abs_tol:
            return True
        if delta <= rel_tol * abs(b):
            return True
        return False
    return actual == expected


def outputs_match(actual, expected, compare):
    """actual and expected are bytes; compare is the manifest's compare object."""
    mode = compare.get("mode")
    if mode == "exact":
        return actual == expected
    if mode == "trim":
        return _trim(actual) == _trim(expected)
    if mode == "tokens":
        return _tokens(actual) == _tokens(expected)
    if mode == "float":
        abs_tol = compare.get("abs", 0.0)
        rel_tol = compare.get("rel", 0.0)
        try:
            abs_tol = float(abs_tol)
        except (TypeError, ValueError):
            abs_tol = 0.0
        try:
            rel_tol = float(rel_tol)
        except (TypeError, ValueError):
            rel_tol = 0.0
        left = _tokens(actual)
        right = _tokens(expected)
        if len(left) != len(right):
            return False
        for a, b in zip(left, right):
            if not _numbers_match(a, b, abs_tol, rel_tol):
                return False
        return True
    return actual == expected
