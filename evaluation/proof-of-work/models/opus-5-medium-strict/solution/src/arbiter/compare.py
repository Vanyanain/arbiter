"""Streaming output comparison.

Every mode consumes the submission's stdout and the expected file as streams,
so peak memory stays proportional to the longest single line or token rather
than to the size of the output.
"""

CHUNK = 1 << 16
WS = b' \t\n\r\x0b\x0c'
TRAIL = b' \t\r\x0b\x0c'


class OutputTooLong(Exception):
    pass


class LimitedReader(object):
    """Counts bytes and raises once the output budget is exceeded."""

    def __init__(self, fh, limit):
        self.fh = fh
        self.limit = limit
        self.total = 0
        self.over = False

    def read(self, n=CHUNK):
        data = self.fh.read(n)
        if not data:
            return b''
        self.total += len(data)
        if self.limit is not None and self.total > self.limit:
            self.over = True
            raise OutputTooLong()
        return data

    def drain(self):
        while True:
            if not self.read(CHUNK):
                return


def _lines(reader):
    buf = b''
    while True:
        chunk = reader.read(CHUNK)
        if not chunk:
            if buf:
                yield buf
            return
        buf += chunk
        start = 0
        while True:
            i = buf.find(b'\n', start)
            if i < 0:
                break
            yield buf[start:i]
            start = i + 1
        if start:
            buf = buf[start:]


def _trimmed_lines(reader):
    pending = 0
    for line in _lines(reader):
        line = line.rstrip(TRAIL)
        if line:
            for _ in range(pending):
                yield b''
            pending = 0
            yield line
        else:
            pending += 1


def _tokens(reader):
    buf = b''
    while True:
        chunk = reader.read(CHUNK)
        if not chunk:
            for t in buf.split():
                yield t
            return
        buf += chunk
        if buf[-1:] in (b' ', b'\t', b'\n', b'\r', b'\x0b', b'\x0c'):
            for t in buf.split():
                yield t
            buf = b''
        else:
            parts = buf.split()
            if len(parts) > 1:
                for t in parts[:-1]:
                    yield t
            buf = parts[-1] if parts else b''


def _seq_equal(ia, ib):
    sentinel = object()
    while True:
        a = next(ia, sentinel)
        b = next(ib, sentinel)
        if a is sentinel or b is sentinel:
            return a is sentinel and b is sentinel
        if a != b:
            return False


def _exact(ra, rb):
    abuf = b''
    bbuf = b''
    while True:
        if not abuf:
            abuf = ra.read(CHUNK)
        if not bbuf:
            bbuf = rb.read(CHUNK)
        if not abuf and not bbuf:
            return True
        if not abuf or not bbuf:
            return False
        n = len(abuf) if len(abuf) < len(bbuf) else len(bbuf)
        if abuf[:n] != bbuf[:n]:
            return False
        abuf = abuf[n:]
        bbuf = bbuf[n:]


def _parse_float(tok):
    try:
        return float(tok)
    except Exception:
        return None


def _float_equal(ta, tb, abs_tol, rel_tol):
    fa = _parse_float(ta)
    if fa is None:
        return ta == tb
    fb = _parse_float(tb)
    if fb is None:
        return ta == tb
    if fa == fb:
        return True
    d = abs(fa - fb)
    if d != d:
        return False
    if abs_tol is not None and d <= abs_tol:
        return True
    if rel_tol is not None:
        m = abs(fa) if abs(fa) > abs(fb) else abs(fb)
        if m == m and m != float('inf') and d <= rel_tol * m:
            return True
    return False


def _floats(ra, rb, abs_tol, rel_tol):
    ia = _tokens(ra)
    ib = _tokens(rb)
    sentinel = object()
    while True:
        a = next(ia, sentinel)
        b = next(ib, sentinel)
        if a is sentinel or b is sentinel:
            return a is sentinel and b is sentinel
        if not _float_equal(a, b, abs_tol, rel_tol):
            return False


class _NullReader(object):
    def read(self, n=CHUNK):
        return b''


def compare(mode, reader, expected_path, abs_tol=None, rel_tol=None):
    """Return True when the streamed output matches the expected file."""
    try:
        eh = open(expected_path, 'rb')
    except OSError:
        eh = None
    try:
        exp = _NullReader() if eh is None else eh
        if mode == 'exact':
            return _exact(reader, exp)
        if mode == 'trim':
            return _seq_equal(_trimmed_lines(reader), _trimmed_lines(exp))
        if mode == 'tokens':
            return _seq_equal(_tokens(reader), _tokens(exp))
        if mode == 'float':
            return _floats(reader, exp, abs_tol, rel_tol)
        return _exact(reader, exp)
    finally:
        if eh is not None:
            eh.close()
