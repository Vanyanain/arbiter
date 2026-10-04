"""An editable text buffer indexed by Unicode codepoint.

A treap of text chunks: insert and delete at an arbitrary position cost
O(log n) tree work plus the length of the chunk that has to be split, so a
log of N events replays in close to N log N rather than N**2.
"""

import random


class _Node(object):
    __slots__ = ('text', 'prio', 'left', 'right', 'size')

    def __init__(self, text, prio):
        self.text = text
        self.prio = prio
        self.left = None
        self.right = None
        self.size = len(text)


def _size(n):
    return n.size if n is not None else 0


def _upd(n):
    n.size = len(n.text) + _size(n.left) + _size(n.right)
    return n


def _merge(a, b):
    if a is None:
        return b
    if b is None:
        return a
    if a.prio > b.prio:
        a.right = _merge(a.right, b)
        return _upd(a)
    b.left = _merge(a, b.left)
    return _upd(b)


def _split(n, k):
    """Split so the left tree holds exactly k codepoints."""
    if n is None:
        return None, None
    ls = _size(n.left)
    if k <= ls:
        a, b = _split(n.left, k)
        n.left = b
        return a, _upd(n)
    k -= ls
    tl = len(n.text)
    if k >= tl:
        a, b = _split(n.right, k - tl)
        n.right = a
        return _upd(n), b
    # split inside this chunk
    left = _Node(n.text[:k], random.getrandbits(30))
    left.left = n.left
    n.left = None
    n.text = n.text[k:]
    _upd(left)
    return _upd(left), _upd(n)


class TextBuffer(object):
    MAX_CHUNK = 4096

    def __init__(self):
        self.root = None
        self._rand = random.Random(0x5eed)

    def __len__(self):
        return _size(self.root)

    def insert(self, pos, text):
        if not text:
            return
        n = _size(self.root)
        if pos == n:
            # Appending is the common case: extend the rightmost chunk while
            # it stays small, which keeps the node count down for typing.
            node = self.root
            while node is not None and node.right is not None:
                node = node.right
            if node is not None and len(node.text) + len(text) <= self.MAX_CHUNK:
                node.text += text
                self._refresh_path(pos)
                return
        a, b = _split(self.root, pos)
        mid = _Node(text, self._rand.getrandbits(30))
        self.root = _merge(_merge(a, mid), b)

    def _refresh_path(self, pos):
        # Recompute sizes along the rightmost spine after an in-place append.
        stack = []
        node = self.root
        while node is not None:
            stack.append(node)
            node = node.right
        for node in reversed(stack):
            _upd(node)

    def delete(self, pos, length):
        """Remove `length` codepoints at `pos` and return the removed text."""
        if length <= 0:
            return ''
        a, rest = _split(self.root, pos)
        mid, b = _split(rest, length)
        self.root = _merge(a, b)
        return _collect(mid)

    def slice_text(self, pos, length):
        a, rest = _split(self.root, pos)
        mid, b = _split(rest, length)
        out = _collect(mid)
        self.root = _merge(_merge(a, mid), b)
        return out

    def chunks(self):
        """Yield the buffer's text in order without materialising it."""
        stack = []
        node = self.root
        while stack or node is not None:
            while node is not None:
                stack.append(node)
                node = node.left
            node = stack.pop()
            yield node.text
            node = node.right

    def text(self):
        return ''.join(self.chunks())


def _collect(n):
    out = []
    stack = []
    node = n
    while stack or node is not None:
        while node is not None:
            stack.append(node)
            node = node.left
        node = stack.pop()
        out.append(node.text)
        node = node.right
    return ''.join(out)
