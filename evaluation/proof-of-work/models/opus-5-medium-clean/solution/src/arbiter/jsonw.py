"""Canonical JSON rendering used for every artifact and for the audit chain.

Rules recovered from the corpus:
  * object keys are emitted in ascending codepoint order
  * no whitespace between tokens
  * strings escape only '"', '\\' and characters below U+0020 (as \\u00xx,
    lowercase hex); everything else, including non-ASCII, is literal UTF-8
  * point-like numbers always carry exactly two decimals
"""

import re
from decimal import Decimal, ROUND_HALF_EVEN

_CENT = Decimal("0.01")


class Fixed2:
    """A number rendered with exactly two decimal places."""

    __slots__ = ("value",)

    def __init__(self, value):
        if not isinstance(value, Decimal):
            value = Decimal(str(value))
        self.value = value.quantize(_CENT, rounding=ROUND_HALF_EVEN)

    def __str__(self):
        return format(self.value, "f")

    def __float__(self):
        return float(self.value)


def round_cents(value):
    """Round an exact Decimal to cents, half-to-even (as the oracle does)."""
    return value.quantize(_CENT, rounding=ROUND_HALF_EVEN)


_SIMPLE = {'"': '\\"', "\\": "\\\\"}
_NEEDS_ESCAPE = re.compile(r'["\\\x00-\x1f]')


def encode_string(s):
    if _NEEDS_ESCAPE.search(s) is None:
        return '"' + s + '"'
    return _encode_string_slow(s)


def _encode_string_slow(s):
    out = ['"']
    for ch in s:
        esc = _SIMPLE.get(ch)
        if esc is not None:
            out.append(esc)
        elif ch < " ":
            out.append("\\u%04x" % ord(ch))
        else:
            out.append(ch)
    out.append('"')
    return "".join(out)


def encode(value):
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, Fixed2):
        return str(value)
    if isinstance(value, str):
        return encode_string(value)
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if value == int(value):
            return str(int(value))
        return repr(value)
    if isinstance(value, Decimal):
        return format(value, "f")
    if isinstance(value, (list, tuple)):
        return "[" + ",".join(encode(v) for v in value) + "]"
    if isinstance(value, dict):
        parts = []
        add = parts.append
        for k in sorted(value):
            v = value[k]
            add(encode_string(k))
            add(":")
            if type(v) is str:
                add(encode_string(v))
            elif type(v) is int:
                add(str(v))
            else:
                add(encode(v))
            add(",")
        if parts:
            parts.pop()
        return "{" + "".join(parts) + "}"
    raise TypeError("cannot encode %r" % (value,))
