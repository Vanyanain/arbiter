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
    // A growable Buffer, not an array of numbers: an array costs about eight
    // bytes an element, so a long token there is an order of magnitude worse
    // than the bytes it holds. Memory is O(longest token) either way -- float
    // has to see a whole token to parse it, and NaN has to be recognised even
    // when both sides are byte-identical -- but the constant matters.
    this.current = Buffer.allocUnsafe(256);
    this.length = 0;
    this.inToken = false;
  }

  _append(byte) {
    if (this.length === this.current.length) {
      const grown = Buffer.allocUnsafe(this.current.length * 2);
      this.current.copy(grown, 0, 0, this.length);
      this.current = grown;
    }
    this.current[this.length++] = byte;
  }

  /** Read the next whitespace-delimited token from the expected side. */
  expectedToken() {
    let byte = this.reader.next();
    while (byte !== -1 && isWs(byte)) byte = this.reader.next();
    if (byte === -1) return null;
    let held = Buffer.allocUnsafe(256);
    let length = 0;
    while (byte !== -1 && !isWs(byte)) {
      if (length === held.length) {
        const grown = Buffer.allocUnsafe(held.length * 2);
        held.copy(grown, 0, 0, length);
        held = grown;
      }
      held[length++] = byte;
      byte = this.reader.next();
    }
    return held.toString('utf8', 0, length);
  }

  settle() {
    if (!this.inToken) return;
    this.inToken = false;
    const actual = this.current.toString('utf8', 0, this.length);
    this.length = 0;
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
        this._append(byte);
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
 * Emits the `trim` normal form a byte at a time.
 *
 * Section 4.5 normalises CRLF to LF, strips trailing whitespace from each
 * line, then strips trailing blank lines. Only the last of those needs the end
 * of the input to be decidable, and it only ever holds newlines back, so the
 * filter defers exactly three things: a carriage return whose successor is not
 * yet known, the whitespace run on the current line, and the newlines that may
 * turn out to be trailing. All three are bounded by one line, not by the
 * output.
 */
class TrimFilter {
  constructor() {
    this.pendingCr = false;
    this.lineWs = [];      // whitespace on this line, dropped if the line ends
    this.newlines = 0;     // held back: they may be trailing blank lines
    // Ready output as a reused buffer with a read cursor, never a fresh array.
    // The caller drains one byte at a time, so handing back a new array each
    // time cost an allocation per byte of output: at a hundred megabytes that
    // is hundreds of millions of short-lived objects, and the resulting heap
    // growth reads exactly like holding the output even though nothing is held.
    this.out = Buffer.allocUnsafe(256);
    this.length = 0;
    this.at = 0;
  }

  _emit(byte) {
    if (this.at >= this.length) {
      this.at = 0;
      this.length = 0;
    }
    if (this.length === this.out.length) {
      if (this.at > 0) {
        this.out.copy(this.out, 0, this.at, this.length);
        this.length -= this.at;
        this.at = 0;
      } else {
        // Only a run of newlines or one line's whitespace can be waiting here,
        // so this grows to the longest such run and no further.
        const grown = Buffer.allocUnsafe(this.out.length * 2);
        this.out.copy(grown, 0, 0, this.length);
        this.out = grown;
      }
    }
    this.out[this.length++] = byte;
  }

  /** The next ready byte of the normal form, or -1 when none is ready. */
  take() {
    if (this.at >= this.length) {
      this.at = 0;
      this.length = 0;
      return -1;
    }
    const byte = this.out[this.at++];
    if (this.at >= this.length) {
      this.at = 0;
      this.length = 0;
    }
    return byte;
  }

  _plain(byte) {
    if (byte === 0x0a) {
      this.lineWs.length = 0; // trailing whitespace on the line just ended
      this.newlines += 1;
      return;
    }
    if (isWs(byte)) {
      this.lineWs.push(byte);
      return;
    }
    // Content: everything held back is now known to be interior.
    for (let i = 0; i < this.newlines; i++) this._emit(0x0a);
    this.newlines = 0;
    for (const ws of this.lineWs) this._emit(ws);
    this.lineWs.length = 0;
    this._emit(byte);
  }

  push(byte) {
    if (this.pendingCr) {
      this.pendingCr = false;
      // CRLF collapses to LF; a lone CR is just another whitespace byte, and
      // an interior one survives because trimming only touches line ends.
      if (byte === 0x0a) {
        this._plain(0x0a);
        return;
      }
      this._plain(0x0d);
    }
    if (byte === 0x0d) {
      this.pendingCr = true;
      return;
    }
    this._plain(byte);
  }

  /** Nothing still held back can survive: it is all trailing by definition. */
  end() {
    this.pendingCr = false;
    this.lineWs.length = 0;
    this.newlines = 0;
  }
}

/** Compares the trim normal form of the capture against that of the file. */
class TrimComparer {
  constructor(reader) {
    this.reader = reader;
    this.actual = new TrimFilter();
    this.expected = new TrimFilter();
    this.expectedDone = false;
    this.ok = true;
  }

  /** The next byte of the expected side's normal form, or -1 at its end. */
  nextExpected() {
    for (;;) {
      const ready = this.expected.take();
      if (ready !== -1) return ready;
      if (this.expectedDone) return -1;
      const byte = this.reader.next();
      if (byte === -1) {
        this.expected.end();
        this.expectedDone = true;
      } else {
        this.expected.push(byte);
      }
    }
  }

  feed(chunk) {
    if (!this.ok) return;
    for (let i = 0; i < chunk.length; i++) {
      this.actual.push(chunk[i]);
      for (;;) {
        const byte = this.actual.take();
        if (byte === -1) break;
        if (this.nextExpected() !== byte) {
          this.ok = false;
          return;
        }
      }
    }
  }

  finish() {
    this.actual.end();
    for (;;) {
      const byte = this.actual.take();
      if (byte === -1) break;
      if (this.nextExpected() !== byte) return false;
    }
    return this.ok && this.nextExpected() === -1;
  }
}

/** A streaming comparer for the mode, or null if the mode is unknown. */
function createComparer(expectedPath, compare) {
  const mode = compare.mode;
  if (!['exact', 'trim', 'tokens', 'float'].includes(mode)) return null;
  let reader;
  try {
    reader = new ExpectedReader(expectedPath);
  } catch (err) {
    return null;
  }
  let comparer;
  if (mode === 'exact') comparer = new ExactComparer(reader);
  else if (mode === 'trim') comparer = new TrimComparer(reader);
  else comparer = new TokenComparer(reader, mode, compare);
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

module.exports = { createComparer, TrimFilter };
