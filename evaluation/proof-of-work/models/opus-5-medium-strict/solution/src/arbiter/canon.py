"""Canonical JSON rendering used for every artifact and for the audit chain.

Compact (no spaces), object keys sorted, strings escaped with only \\" and \\\\
as short escapes -- every other control character is written as \\u00xx with
lowercase hex -- and non-ASCII written literally as UTF-8.
"""

_TABLE = {0x22: '\\"', 0x5c: '\\\\'}
for _i in range(0x20):
    _TABLE[_i] = '\\u%04x' % _i


class Fixed2(object):
    """A number rendered with exactly two decimal places."""

    __slots__ = ('cents',)

    def __init__(self, cents):
        self.cents = int(cents)

    def render(self):
        c = self.cents
        sign = '-' if c < 0 else ''
        c = abs(c)
        return '%s%d.%02d' % (sign, c // 100, c % 100)

    def __eq__(self, other):
        return isinstance(other, Fixed2) and other.cents == self.cents

    def __repr__(self):
        return self.render()


def esc(s):
    return '"' + s.translate(_TABLE) + '"'


_KEYCACHE = {}


def _key(k):
    try:
        return _KEYCACHE[k]
    except KeyError:
        v = '"' + k.translate(_TABLE) + '":'
        if len(_KEYCACHE) < 4096:
            _KEYCACHE[k] = v
        return v


def dumps_flat(d):
    """Render a flat object of strings and integers; the event hot path."""
    parts = []
    for k in sorted(d):
        v = d[k]
        tv = type(v)
        if tv is str:
            parts.append(_key(k) + '"' + v.translate(_TABLE) + '"')
        elif tv is int:
            parts.append(_key(k) + str(v))
        else:
            return dumps(d)
    return '{' + ','.join(parts) + '}'


def _write(o, out):
    if o is None:
        out.append('null')
    elif o is True:
        out.append('true')
    elif o is False:
        out.append('false')
    elif isinstance(o, Fixed2):
        out.append(o.render())
    elif isinstance(o, str):
        out.append(esc(o))
    elif isinstance(o, int):
        out.append(str(o))
    elif isinstance(o, float):
        if o != o or o in (float('inf'), float('-inf')):
            out.append('null')
        elif o == int(o):
            out.append(str(int(o)))
        else:
            out.append(repr(o))
    elif isinstance(o, dict):
        out.append('{')
        first = True
        for k in sorted(o):
            if not first:
                out.append(',')
            first = False
            out.append(esc(k))
            out.append(':')
            _write(o[k], out)
        out.append('}')
    elif isinstance(o, (list, tuple)):
        out.append('[')
        first = True
        for v in o:
            if not first:
                out.append(',')
            first = False
            _write(v, out)
        out.append(']')
    else:
        raise TypeError('cannot render %r' % (o,))


def dumps(o):
    out = []
    _write(o, out)
    return ''.join(out)


def dumpb(o):
    return dumps(o).encode('utf-8')
