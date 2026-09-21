'use strict';

// Canonical JSON (instruction.md §7.1) plus the §9 two-decimal exception.
//
// Rules: keys sorted ascending by Unicode codepoint; no insignificant
// whitespace; integers plain; only the quote, the backslash and codepoints
// below U+0020 escaped (the latter as \u00xx with lowercase hex); non-ASCII
// emitted as raw UTF-8; the solidus is never escaped.

/**
 * A number that must render with exactly two decimal places. It carries
 * integer cents, so no binary float ever participates in the arithmetic that
 * produces it (§4.6 round-half-to-even).
 */
class Fixed2 {
  constructor(cents) {
    this.cents = cents;
  }
}

function fixed2(cents) {
  return new Fixed2(cents);
}

function renderCents(cents) {
  const negative = cents < 0;
  const magnitude = Math.abs(cents);
  const whole = Math.floor(magnitude / 100);
  const frac = magnitude % 100;
  return (negative ? '-' : '') + String(whole) + '.' + String(frac).padStart(2, '0');
}

/** Byte-order comparison: UTF-8 byte order is exactly Unicode codepoint order. */
function compareByBytes(a, b) {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function sortByBytes(values) {
  return values.slice().sort(compareByBytes);
}

function encodeString(value) {
  let out = '"';
  for (const ch of value) {
    if (ch === '"') {
      out += '\\"';
    } else if (ch === '\\') {
      out += '\\\\';
    } else {
      const code = ch.codePointAt(0);
      if (code < 0x20) {
        out += '\\u' + code.toString(16).padStart(4, '0');
      } else {
        out += ch;
      }
    }
  }
  return out + '"';
}

function encodeNumber(value) {
  if (Number.isInteger(value)) return String(value);
  // Unreachable for every field this engine emits; kept so that an unknown
  // extra field carried by a session event still canonicalises deterministically.
  if (!Number.isFinite(value)) return 'null';
  return JSON.stringify(value);
}

function encode(value, sortKeys) {
  if (value instanceof Fixed2) return renderCents(value.cents);
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return encodeNumber(value);
  if (typeof value === 'string') return encodeString(value);
  if (Array.isArray(value)) {
    return '[' + value.map((item) => encode(item, sortKeys)).join(',') + ']';
  }
  if (typeof value === 'object') {
    let keys = Object.keys(value).filter((k) => value[k] !== undefined);
    if (sortKeys) keys = keys.sort(compareByBytes);
    return '{' + keys.map((k) => encodeString(k) + ':' + encode(value[k], sortKeys)).join(',') + '}';
  }
  return 'null';
}

/** Canonical form for artifacts and for the audit chain: keys sorted. */
function canonical(value) {
  return encode(value, true);
}

/** Protocol responses: same escaping, but the spec's field order is preserved. */
function responseLine(value) {
  return encode(value, false);
}

module.exports = { Fixed2, fixed2, canonical, responseLine, compareByBytes, sortByBytes, renderCents };
