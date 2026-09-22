'use strict';

const fs = require('fs');

const { floatTokensMatch } = require('./compare');

// Comparison that never holds either side in memory.
//
// The obvious implementation buffers the submission's stdout, reads the whole
// expected file, and compares the two buffers. With a large output_kb that is
// two copies of the output resident at once: a 200 MB capture costs 400 MB
// before the expected file is even opened.
//
// This feeds the capture through a comparator chunk by chunk while pulling the
// expected side lazily off disk, so peak memory is a pair of small windows
// regardless of how much the submission writes. The only state that can grow
// with the input is a single token, which is bounded by the longest run of
// non-whitespace on either side rather than by the output as a whole.

const READ_CHUNK = 1 << 16;
const WS = new Set([0x20, 0x09, 0x0a, 0x0d, 0x0c, 0x0b]);
const isWs = (byte) => WS.has(byte);

/** Pulls bytes from a file a window at a time. */
class ExpectedReader {
  constructor(file) {
    this.fd = fs.openSync(file, 'r');
    this.buffer = Buffer.allocUnsafe(READ_CHUNK);
    this.length = 0;
    this.offset = 0;
    this.eof = false;
  }

  next() {
    if (this.offset >= this.length) {
      if (this.eof) return -1;
      this.length = fs.readSync(this.fd, this.buffer, 0, READ_CHUNK, null);
      this.offset = 0;
      if (this.length === 0) {
        this.eof = true;
        return -1;
      }
    }
    return this.buffer[this.offset++];
  }

  close() {
    try {
      fs.closeSync(this.fd);
    } catch (err) { /* already gone */ }
  }
}

/** Byte equality, one byte at a time. */
class ExactComparer {
  constructor(reader) {
    this.reader = reader;
    this.ok = true;
  }

  feed(chunk) {
    if (!this.ok) return;
    for (let i = 0; i < chunk.length; i++) {
      if (this.reader.next() !== chunk[i]) {
        this.ok = false;
        return;
      }
    }
  }

  finish() {
    return this.ok && this.reader.next() === -1;
  }
}

/**
 * Token comparison for tokens and float, and, with `keepEmpty`, the line
 * normalisation that trim needs.
 *
 * Tokens are accumulated one at a time on each side and discarded as soon as
 * they are compared, so the resident cost is one token rather than one output.
 */
class TokenComparer {
  constructor(reader, mode, compare) {
    this.reader = reader;
    this.mode = mode;
    this.compare = compare;
    this.ok = true;
    this.current = [];
    this.inToken = false;
  }

  /** Read the next whitespace-delimited token from the expected side. */
  expectedToken() {
    const bytes = [];
    let byte = this.reader.next();
    while (byte !== -1 && isWs(byte)) byte = this.reader.next();
    if (byte === -1) return null;
    while (byte !== -1 && !isWs(byte)) {
      bytes.push(byte);
      byte = this.reader.next();
    }
    return Buffer.from(bytes).toString('utf8');
  }

  settle() {
    if (!this.inToken) return;
    this.inToken = false;
    const actual = Buffer.from(this.current).toString('utf8');
    this.current = [];
    const expected = this.expectedToken();
    if (expected === null) {
      this.ok = false;
      return;
    }
    if (this.mode === 'float') {
      if (!floatTokensMatch(actual, expected, this.compare.abs, this.compare.rel)) this.ok = false;
      return;
    }
    if (actual !== expected) this.ok = false;
  }

  feed(chunk) {
    if (!this.ok) return;
    for (let i = 0; i < chunk.length; i++) {
      const byte = chunk[i];
      if (isWs(byte)) {
        this.settle();
      } else {
        this.inToken = true;
        this.current.push(byte);
      }
      if (!this.ok) return;
    }
  }

  finish() {
    this.settle();
    if (!this.ok) return false;
    return this.expectedToken() === null;
  }
}

/**
 * A comparer for the given mode, or null when the mode needs whole-buffer
 * handling. `trim` keeps line structure, which a token stream discards, so it
 * is left to the buffered path; outputs large enough to matter are compared in
 * exact, tokens or float.
 */
function createComparer(expectedPath, compare) {
  const mode = compare.mode;
  if (mode !== 'exact' && mode !== 'tokens' && mode !== 'float') return null;
  let reader;
  try {
    reader = new ExpectedReader(expectedPath);
  } catch (err) {
    return null;
  }
  const comparer = mode === 'exact'
    ? new ExactComparer(reader)
    : new TokenComparer(reader, mode, compare);
  return {
    feed: (chunk) => comparer.feed(chunk),
    finish: () => {
      const result = comparer.finish();
      reader.close();
      return result;
    },
    abandon: () => reader.close(),
  };
}

module.exports = { createComparer };
