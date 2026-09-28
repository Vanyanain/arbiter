"""Streaming output comparison.

Every mode consumes the submission's stdout in chunks and pulls from the
expected file lazily, so peak memory is bounded by the longest line or token
rather than by the size of either side.  A mismatch short-circuits: nothing
more is read from the expected file once the answer is known.
"""

import math
import re

_WS = b" \t\r\n\v\f"


class _Exact:
    def __init__(self, expected_path):
        self.fh = open(expected_path, "rb")
        self.failed = False

    def feed(self, chunk):
        if self.failed or not chunk:
            return
        want = self.fh.read(len(chunk))
        if want != chunk:
            self.fail()

    def fail(self):
        self.failed = True
        self._close()

    def finish(self):
        if self.failed:
            return False
        rest = self.fh.read(1)
        self._close()
        return rest == b""

    def _close(self):
        try:
            self.fh.close()
        except Exception:
            pass


class _LineStream:
    """Lazily yields rstripped lines, holding blanks back until a non-blank
    line proves they were not trailing."""

    def __init__(self, path):
        self.fh = open(path, "rb")
        self.blanks = 0
        self.pending = None

    def next_line(self):
        if self.blanks:
            self.blanks -= 1
            return b""
        if self.pending is not None:
            line = self.pending
            self.pending = None
            return line
        while True:
            raw = self.fh.readline()
            if not raw:
                return None
            line = raw.rstrip(_WS)
            if line == b"":
                self.blanks += 1
                continue
            if self.blanks:
                self.blanks -= 1
                self.pending = line
                return b""
            return line

    def close(self):
        try:
            self.fh.close()
        except Exception:
            pass


class _Trim:
    """Lines compared after stripping trailing whitespace; trailing blank
    lines on either side are ignored."""

    def __init__(self, expected_path):
        self.exp = _LineStream(expected_path)
        self.buf = bytearray()
        self.failed = False
        self.blanks = 0

    def feed(self, chunk):
        if self.failed or not chunk:
            return
        self.buf.extend(chunk)
        while True:
            i = self.buf.find(b"\n")
            if i < 0:
                break
            line = bytes(self.buf[:i]).rstrip(_WS)
            del self.buf[:i + 1]
            self._line(line)
            if self.failed:
                return

    def _line(self, line):
        if line == b"":
            self.blanks += 1
            return
        while self.blanks:
            self.blanks -= 1
            if self.exp.next_line() != b"":
                self.fail()
                return
        if self.exp.next_line() != line:
            self.fail()

    def fail(self):
        self.failed = True
        self.exp.close()

    def finish(self):
        if not self.failed and self.buf:
            self._line(bytes(self.buf).rstrip(_WS))
            self.buf = bytearray()
        if self.failed:
            return False
        rest = self.exp.next_line()
        self.exp.close()
        return rest is None


class _TokenStream:
    """Lazily yields whitespace-separated tokens, a block at a time."""

    def __init__(self, path):
        self.fh = open(path, "rb")
        self.tokens = []
        self.pos = 0
        self.tail = b""
        self.eof = False

    def _fill(self):
        while self.pos >= len(self.tokens):
            if self.eof:
                return False
            data = self.fh.read(1 << 18)
            if not data:
                self.eof = True
                self.tokens = self.tail.split()
                self.tail = b""
            else:
                data = self.tail + data
                parts = data.split()
                if parts and data[-1] not in _WS:
                    self.tail = parts.pop()
                else:
                    self.tail = b""
                self.tokens = parts
            self.pos = 0
        return True

    def take(self, n):
        """Return up to n tokens."""
        out = []
        while n > 0:
            if not self._fill():
                break
            chunk = self.tokens[self.pos:self.pos + n]
            self.pos += len(chunk)
            if out:
                out.extend(chunk)
            else:
                out = chunk
            n -= len(chunk)
        return out

    def next_token(self):
        got = self.take(1)
        return got[0] if got else None

    def close(self):
        try:
            self.fh.close()
        except Exception:
            pass


class _Tokens:
    """Token-sequence comparison.  Batches are compared with one list
    equality test, so the common case never enters a Python loop."""

    def __init__(self, expected_path, matcher=None, fast_guard=None):
        self.exp = _TokenStream(expected_path)
        self.matcher = matcher
        self.fast_guard = fast_guard
        self.buf = bytearray()
        self.failed = False

    def feed(self, chunk):
        if self.failed or not chunk:
            return
        buf = self.buf
        buf.extend(chunk)
        last = -1
        for c in _WS:
            i = buf.rfind(c)
            if i > last:
                last = i
        if last < 0:
            return
        head = bytes(buf[:last])
        del buf[:last + 1]
        toks = head.split()
        if toks:
            self._compare(toks, head)

    def _compare(self, toks, raw):
        want = self.exp.take(len(toks))
        if len(want) != len(toks):
            self.fail()
            return
        if toks == want and (self.fast_guard is None or self.fast_guard(raw)):
            return
        if self.matcher is None:
            self.fail()
            return
        for got, expected in zip(toks, want):
            if not self.matcher(got, expected):
                self.fail()
                return

    def fail(self):
        self.failed = True
        self.exp.close()

    def finish(self):
        if not self.failed:
            raw = bytes(self.buf)
            self.buf = bytearray()
            toks = raw.split()
            if toks:
                self._compare(toks, raw)
        self.buf = bytearray()
        if self.failed:
            return False
        rest = self.exp.next_token()
        self.exp.close()
        return rest is None


def _exact_token(got, want):
    return want is not None and got == want


def _parse_number(tok):
    try:
        return float(tok.decode("ascii"))
    except (ValueError, OverflowError, UnicodeDecodeError):
        return None


_NAN_RE = re.compile(rb"[nN][aA][nN]")


def _no_nan(raw):
    """A batch free of NaN spellings can be settled by byte equality."""
    return _NAN_RE.search(raw) is None


def _float_matcher(abs_tol, rel_tol):
    def match(got, want):
        if want is None:
            return False
        a = _parse_number(got)
        b = _parse_number(want)
        if a is None or b is None:
            # Neither side is a number: compare the tokens as written.
            return got == want
        if math.isnan(a) or math.isnan(b):
            return False
        if math.isinf(a) or math.isinf(b):
            return a == b
        diff = abs(a - b)
        if diff <= abs_tol:
            return True
        return diff <= rel_tol * abs(b)
    return match


class Skip:
    """Used for interactive tests, where there is nothing to compare."""

    def feed(self, chunk):
        pass

    def fail(self):
        pass

    def finish(self):
        return True


def make_comparator(compare, expected_path):
    if expected_path is None:
        return Skip()
    mode = compare.get("mode")
    if mode == "exact":
        return _Exact(expected_path)
    if mode == "trim":
        return _Trim(expected_path)
    if mode == "tokens":
        return _Tokens(expected_path)
    if mode == "float":
        abs_tol = compare.get("abs", 0.0) or 0.0
        rel_tol = compare.get("rel", 0.0) or 0.0
        return _Tokens(expected_path,
                       _float_matcher(float(abs_tol), float(rel_tol)),
                       _no_nan)
    return _Exact(expected_path)
