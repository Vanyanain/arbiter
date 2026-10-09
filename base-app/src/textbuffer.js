'use strict';

// An editable text buffer indexed by Unicode codepoint.
//
// The obvious representation -- one flat array of codepoints, spliced per
// event -- is O(n) per edit and therefore O(n^2) over a session. At 500k
// events that measured 17.6 s and 363 MB here, which is over budget on both.
//
// This is an implicit treap over runs of text. Each node holds a string and
// its codepoint length; the tree is ordered by position, never by key, and
// subtree sizes make split-at-index O(log n) expected. Insert and delete are
// split/merge pairs, so an edit costs O(log n) regardless of where it lands.
//
// Runs are kept as strings rather than arrays of codepoints: a run is only
// exploded into codepoints when a split lands inside it, which is rare, and
// that keeps a 500k-event session in tens of megabytes instead of hundreds.

/** Codepoint length of a string, without materialising the codepoints. */
function codepointLength(text) {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // A high surrogate followed by a low surrogate is one codepoint.
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    }
    count++;
  }
  return count;
}

/** Split a string at a codepoint offset, returning [before, after]. */
function splitAt(text, offset) {
  if (offset <= 0) return ['', text];
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (count === offset) return [text.slice(0, i), text.slice(i)];
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    }
    count++;
  }
  return [text, ''];
}

// Deterministic priorities: the same session must produce the same tree on
// every run and every machine, or nothing downstream is reproducible.
let seed = 0x2f6e2b1;
function priority() {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return seed;
}

function makeNode(text, length) {
  return { text, own: length, size: length, priority: priority(), left: null, right: null };
}

const sizeOf = (node) => (node === null ? 0 : node.size);

function refresh(node) {
  node.size = node.own + sizeOf(node.left) + sizeOf(node.right);
  return node;
}

function merge(left, right) {
  if (left === null) return right;
  if (right === null) return left;
  if (left.priority > right.priority) {
    left.right = merge(left.right, right);
    return refresh(left);
  }
  right.left = merge(left, right.left);
  return refresh(right);
}

/** [first `count` codepoints, the rest]. */
function split(node, count) {
  if (node === null) return [null, null];
  const leftSize = sizeOf(node.left);
  if (count <= leftSize) {
    const [a, b] = split(node.left, count);
    node.left = b;
    return [a, refresh(node)];
  }
  if (count >= leftSize + node.own) {
    const [a, b] = split(node.right, count - leftSize - node.own);
    node.right = a;
    return [refresh(node), b];
  }
  // The cut lands inside this run: break it, then merge each half back so the
  // heap order of the treap is preserved rather than patched around.
  const cut = count - leftSize;
  const [head, tail] = splitAt(node.text, cut);
  const left = merge(node.left, makeNode(head, cut));
  const right = merge(makeNode(tail, node.own - cut), node.right);
  return [left, right];
}

function collect(node, out) {
  // Explicit stack: a session can nest deeper than is comfortable for
  // recursion, and an in-order walk is the one place depth is unbounded.
  const stack = [];
  let current = node;
  while (current !== null || stack.length > 0) {
    while (current !== null) {
      stack.push(current);
      current = current.left;
    }
    current = stack.pop();
    out.push(current.text);
    current = current.right;
  }
}

class TextBuffer {
  constructor() {
    this.root = null;
  }

  get length() {
    return sizeOf(this.root);
  }

  insert(position, text) {
    if (text === '') return;
    const length = codepointLength(text);
    const [before, after] = split(this.root, position);
    this.root = merge(merge(before, makeNode(text, length)), after);
  }

  /** Remove `count` codepoints at `position` and return what was removed. */
  remove(position, count) {
    if (count === 0) return '';
    const [before, rest] = split(this.root, position);
    const [middle, after] = split(rest, count);
    const parts = [];
    collect(middle, parts);
    this.root = merge(before, after);
    return parts.join('');
  }

  toString() {
    const parts = [];
    collect(this.root, parts);
    return parts.join('');
  }
}

module.exports = { TextBuffer, codepointLength, splitAt };
