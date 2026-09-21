"""Canonical JSON emission (instruction.md section 7.1 / section 9)."""

from fractions import Fraction

__all__ = ["Cents", "canonical", "canonical_bytes", "cents_from_fraction",
           "round_half_even_cents", "escape_string"]


class Cents:
    """A fixed-point quantity rendered with exactly two decimal places."""

    __slots__ = ("cents",)

    def __init__(self, cents):
        self.cents = int(cents)

    def text(self):
        neg = self.cents < 0
        v = -self.cents if neg else self.cents
        return "%s%d.%02d" % ("-" if neg else "", v // 100, v % 100)

    def __eq__(self, other):
        return isinstance(other, Cents) and other.cents == self.cents

    def __hash__(self):
        return hash(("Cents", self.cents))

    def __repr__(self):
        return "Cents(%s)" % self.text()


def round_half_even_cents(fr):
    """Round a Fraction number of points to an integer count of cents,
    using round-half-to-even."""
    scaled = Fraction(fr) * 100
    n, d = scaled.numerator, scaled.denominator
    q, r = divmod(n, d)          # Python floor division: 0 <= r < d
    twice = 2 * r
    if twice > d or (twice == d and (q % 2) == 1):
        q += 1
    return q


def cents_from_fraction(fr):
    return Cents(round_half_even_cents(fr))


_ESCAPES = {}
for _i in range(0x20):
    _ESCAPES[chr(_i)] = "\\u%04x" % _i
_ESCAPES['"'] = '\\"'
_ESCAPES['\\'] = '\\\\'


def escape_string(s):
    out = ['"']
    for ch in s:
        esc = _ESCAPES.get(ch)
        out.append(esc if esc is not None else ch)
    out.append('"')
    return "".join(out)


def canonical(obj):
    """Render obj as canonical JSON text."""
    out = []
    _emit(obj, out)
    return "".join(out)


def canonical_bytes(obj):
    return canonical(obj).encode("utf-8")


def _emit(obj, out):
    if obj is None:
        out.append("null")
    elif obj is True:
        out.append("true")
    elif obj is False:
        out.append("false")
    elif isinstance(obj, Cents):
        out.append(obj.text())
    elif isinstance(obj, int):
        out.append(str(obj))
    elif isinstance(obj, str):
        out.append(escape_string(obj))
    elif isinstance(obj, (list, tuple)):
        out.append("[")
        first = True
        for item in obj:
            if not first:
                out.append(",")
            first = False
            _emit(item, out)
        out.append("]")
    elif isinstance(obj, dict):
        out.append("{")
        first = True
        for key in sorted(obj.keys()):
            if not first:
                out.append(",")
            first = False
            out.append(escape_string(key))
            out.append(":")
            _emit(obj[key], out)
        out.append("}")
    elif isinstance(obj, float):
        # Floats are never canonical here; integral values degrade to ints.
        if obj == int(obj):
            out.append(str(int(obj)))
        else:
            raise TypeError("non-integral float in canonical JSON")
    else:
        raise TypeError("uncanonicalisable value: %r" % (obj,))
