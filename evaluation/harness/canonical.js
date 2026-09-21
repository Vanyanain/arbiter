'use strict';

const crypto = require('crypto');

// An implementation of the canonical form (instruction.md section 7.1) and the
// hash chain (7.2), written from the specification for use INSIDE the checks.
//
// This is deliberately a third implementation. The reference engine has one,
// the fixture generator has another that signs the logs, and this one decides
// what the checks expect. A check that asserted only "the root is 64 hex
// characters" would verify nothing; these functions let a check recompute the
// root from the bundle's own session.jsonl and compare it to the root the
// solution wrote.
//
// Nothing here imports, reads or executes any solution code.

const sha256Hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// --- 7.1 canonical form ----------------------------------------------------
//
//   keys sorted ascending by Unicode codepoint
//   no whitespace anywhere outside string values
//   integers: no sign for positives, no leading zeros, no point, no exponent
//   true / false / null lowercase
//   strings: escape ONLY the quote, the backslash, and every codepoint below
//     U+0020 as \u00xx with lowercase hex. The solidus is not escaped and
//     non-ASCII is emitted as raw UTF-8.

function byCodepoint(a, b) {
  // UTF-8 byte order is exactly Unicode codepoint order.
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function canonicalString(text) {
  const parts = ['"'];
  for (const character of text) {
    const code = character.codePointAt(0);
    if (character === '"') {
      parts.push('\\"');
    } else if (character === '\\') {
      parts.push('\\\\');
    } else if (code < 0x20) {
      // Note: NOT the short escapes that JSON normally uses. A newline
      // canonicalises as a backslash-u escape, and so does a tab.
      parts.push('\\u' + code.toString(16).padStart(4, '0'));
    } else {
      parts.push(character);
    }
  }
  parts.push('"');
  return parts.join('');
}

function canonicalNumber(value, twoDecimals) {
  if (twoDecimals) {
    const negative = value < 0;
    const cents = Math.round(Math.abs(value) * 100);
    const rendered = Math.floor(cents / 100) + '.' + String(cents % 100).padStart(2, '0');
    return (negative ? '-' : '') + rendered;
  }
  if (Number.isInteger(value)) return String(value);
  return JSON.stringify(value);
}

/**
 * @param {*} value
 * @param {Set<string>} [twoDecimalKeys] keys whose numeric value must render
 *   with exactly two decimal places (section 9)
 */
function canonicalJson(value, twoDecimalKeys) {
  const keys = twoDecimalKeys || new Set();
  const encode = (node, twoDecimals) => {
    if (node === null || node === undefined) return 'null';
    if (typeof node === 'boolean') return node ? 'true' : 'false';
    if (typeof node === 'number') return canonicalNumber(node, twoDecimals);
    if (typeof node === 'string') return canonicalString(node);
    if (Array.isArray(node)) return '[' + node.map((item) => encode(item, false)).join(',') + ']';
    const names = Object.keys(node).sort(byCodepoint);
    return '{' + names.map((name) => canonicalString(name) + ':' + encode(node[name], keys.has(name))).join(',') + '}';
  };
  return encode(value, false);
}

/**
 * Re-encode a document the solution wrote and hand back the canonical bytes.
 * Comparing those to the raw file checks sorted keys, absence of insignificant
 * whitespace, the escaping rules and the two-decimal rendering all at once.
 */
function recanonicalise(text, twoDecimalKeys) {
  return canonicalJson(JSON.parse(text), twoDecimalKeys);
}

const MONEY_KEYS = new Set(['score', 'max_score', 'points', 'max_points']);

// --- session.jsonl: which events get chained -------------------------------

const EVENT_TYPES = new Set(['insert', 'delete', 'paste', 'focus', 'run', 'snapshot']);

function isInteger(value) {
  return Number.isInteger(value);
}

/** Structural validity, per the field list in sections 5 and 5.3. */
function isWellFormed(event) {
  if (event === null || typeof event !== 'object' || Array.isArray(event)) return false;
  if (typeof event.id !== 'string' || event.id.length === 0) return false;
  if (!isInteger(event.seq) || event.seq < 1) return false;
  if (!isInteger(event.t)) return false;
  if (typeof event.type !== 'string' || !EVENT_TYPES.has(event.type)) return false;
  if (event.type === 'insert') return isInteger(event.pos) && event.pos >= 0 && typeof event.text === 'string';
  if (event.type === 'paste') {
    return isInteger(event.pos) && event.pos >= 0 && typeof event.text === 'string' &&
      (event.origin === 'external' || event.origin === 'internal');
  }
  if (event.type === 'delete') {
    return isInteger(event.pos) && event.pos >= 0 && isInteger(event.len) && event.len >= 0;
  }
  if (event.type === 'focus') return event.state === 'lost' || event.state === 'gained';
  if (event.type === 'run') return true;
  if (event.type === 'snapshot') return typeof event.sha256 === 'string';
  return false;
}

/**
 * Read session.jsonl and return the events the chain runs over: de-duplicated
 * by id, ascending seq, contiguous from 1, stopping before the first gap
 * (sections 5.1 and 7.2).
 *
 * `malformed` reports whether the log is structurally broken, in which case a
 * check should assert only the status: the spec does not pin how much of a
 * broken log remains chainable.
 */
function chainableEvents(logText) {
  const wellFormed = [];
  let malformed = false;

  logText.split('\n').forEach((line, index) => {
    if (line.trim() === '') return;
    let event;
    try {
      event = JSON.parse(line);
    } catch (err) {
      malformed = true;
      return;
    }
    if (!isWellFormed(event)) {
      malformed = true;
      return;
    }
    wellFormed.push({ event, index });
  });

  // "Two lines with the same id are the same event; keep the first in seq
  // order and ignore the rest."
  const byId = new Map();
  for (const item of wellFormed) {
    const seen = byId.get(item.event.id);
    if (seen === undefined || item.event.seq < seen.event.seq) byId.set(item.event.id, item);
  }

  // "Two lines with the same seq but different id are a malformed log."
  const bySeq = new Map();
  const ordered = Array.from(byId.values())
    .sort((a, b) => a.event.seq - b.event.seq || a.index - b.index);
  for (const item of ordered) {
    const seen = bySeq.get(item.event.seq);
    if (seen === undefined) bySeq.set(item.event.seq, item.event);
    else if (seen.id !== item.event.id) malformed = true;
  }

  // "seq must run 1, 2, 3, ... with no holes. At the first missing value,
  // replay stops."
  const chain = [];
  let gapAt = null;
  const highest = ordered.length > 0 ? ordered[ordered.length - 1].event.seq : 0;
  for (let seq = 1; seq <= highest; seq++) {
    const event = bySeq.get(seq);
    if (event === undefined) {
      gapAt = seq;
      break;
    }
    chain.push(event);
  }

  return { chain, gapAt, malformed };
}

// --- 7.2 the chain ---------------------------------------------------------
//
//   h[0] = sha256("arbiter-v1")
//   h[i] = sha256( ascii(h[i-1]) || utf8(canonical(event[i])) )
//
// h is lowercase hex, and it is that 64-character STRING, not the raw digest
// bytes, that is concatenated into the next step.

const GENESIS = sha256Hex(Buffer.from('arbiter-v1', 'utf8'));

function chainRoot(events) {
  let h = GENESIS;
  const bySeq = new Map();
  for (const event of events) {
    h = sha256Hex(Buffer.concat([
      Buffer.from(h, 'ascii'),
      Buffer.from(canonicalJson(event), 'utf8'),
    ]));
    bySeq.set(event.seq, h);
  }
  return { root: events.length > 0 ? h : null, count: events.length, bySeq };
}

/** Everything a check needs about a bundle's log, computed from the log itself. */
function expectedChain(logText) {
  const { chain, gapAt, malformed } = chainableEvents(logText);
  return Object.assign({ gapAt, malformed }, chainRoot(chain));
}

module.exports = {
  sha256Hex, canonicalJson, canonicalString, recanonicalise, MONEY_KEYS,
  chainableEvents, chainRoot, expectedChain, GENESIS, byCodepoint,
};
