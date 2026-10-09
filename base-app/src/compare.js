'use strict';

// Output comparison (§4.5). Everything works on latin1 strings so that byte
// semantics are preserved: all the delimiters we care about are ASCII, and a
// latin1 round-trip is byte-exact for arbitrary binary output.

const WS_BYTES = new Set([0x20, 0x09, 0x0a, 0x0d, 0x0c, 0x0b]);

function isWsByte(code) {
  return WS_BYTES.has(code);
}

/** CRLF to LF, strip trailing whitespace per line, strip trailing blank lines. */
function normaliseTrim(buf) {
  const text = buf.toString('latin1').replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    let end = lines[i].length;
    while (end > 0 && isWsByte(lines[i].charCodeAt(end - 1))) end--;
    lines[i] = lines[i].slice(0, end);
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return Buffer.from(lines.join('\n'), 'latin1');
}

function tokenise(buf) {
  const text = buf.toString('latin1');
  const tokens = [];
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    if (isWsByte(text.charCodeAt(i))) {
      if (start >= 0) {
        tokens.push(text.slice(start, i));
        start = -1;
      }
    } else if (start < 0) {
      start = i;
    }
  }
  if (start >= 0) tokens.push(text.slice(start));
  return tokens;
}

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const NAN_TOKEN = /^[+-]?nan$/i;
const INF_TOKEN = /^[+-]?(?:inf|infinity)$/i;

/** A finite decimal number, or null for anything else (§4.5). */
function parseFinite(token) {
  if (!DECIMAL.test(token)) return null;
  const value = Number(token);
  return Number.isFinite(value) ? value : null;
}

function floatTokensMatch(a, b, abs, rel) {
  // NaN matches nothing, not even an identical NaN.
  if (NAN_TOKEN.test(a) || NAN_TOKEN.test(b)) return false;
  // Infinities are not finite decimal numbers: they match only themselves.
  if (INF_TOKEN.test(a) || INF_TOKEN.test(b)) return a === b;
  const na = parseFinite(a);
  const nb = parseFinite(b);
  if (na === null || nb === null) return a === b;
  const diff = Math.abs(na - nb);
  return diff <= abs || diff <= rel * Math.abs(nb);
}

/**
 * @param {Buffer} actual submission stdout
 * @param {Buffer} expected contents of tests/<id>.out
 * @param {{mode:string, abs:number, rel:number}} compare
 * @returns {boolean} true when the output matches
 */
function outputMatches(actual, expected, compare) {
  switch (compare.mode) {
    case 'exact':
      return actual.equals(expected);
    case 'trim':
      return normaliseTrim(actual).equals(normaliseTrim(expected));
    case 'tokens': {
      const a = tokenise(actual);
      const b = tokenise(expected);
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
      return true;
    }
    case 'float': {
      const a = tokenise(actual);
      const b = tokenise(expected);
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) {
        if (!floatTokensMatch(a[i], b[i], compare.abs, compare.rel)) return false;
      }
      return true;
    }
    default:
      return false;
  }
}

module.exports = { outputMatches, normaliseTrim, tokenise, parseFinite, floatTokensMatch };
