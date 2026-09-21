'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Fixture construction primitives.
//
// Everything here is deterministic: no clocks, no randomness, no ambient
// state. Running the generator twice writes byte-identical trees.
//
// The canonical form and the hash chain are re-implemented here rather than
// imported from reference/src, so a fixture's session.sig is produced by a
// different piece of code than the one that verifies it. If the two ever
// disagree, every audit fixture turns BROKEN and says so.

// --- canonical JSON (7.1) --------------------------------------------------

function canon(value) {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') {
    let out = '"';
    for (const ch of value) {
      const code = ch.codePointAt(0);
      if (ch === '"') out += '\\"';
      else if (ch === '\\') out += '\\\\';
      else if (code < 0x20) out += '\\u' + code.toString(16).padStart(4, '0');
      else out += ch;
    }
    return out + '"';
  }
  if (Array.isArray(value)) return '[' + value.map(canon).join(',') + ']';
  const keys = Object.keys(value)
    .sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
  return '{' + keys.map((k) => canon(k) + ':' + canon(value[k])).join(',') + '}';
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const NUL = String.fromCharCode(0);

// --- the hash chain (7.2) --------------------------------------------------

function chainOf(events) {
  let h = sha256(Buffer.from('arbiter-v1', 'utf8'));
  const bySeq = new Map();
  const ordered = events.slice().sort((a, b) => a.seq - b.seq);
  for (const ev of ordered) {
    h = sha256(Buffer.concat([Buffer.from(h, 'ascii'), Buffer.from(canon(ev), 'utf8')]));
    bySeq.set(ev.seq, h);
  }
  return {
    root: ordered.length > 0 ? h : null,
    bySeq,
    last: ordered.length > 0 ? ordered[ordered.length - 1].seq : null,
  };
}

function signatureFor(events, interval) {
  const { root, bySeq } = chainOf(events);
  const checkpoints = [];
  for (const seq of Array.from(bySeq.keys()).sort((a, b) => a - b)) {
    if (seq % interval === 0) checkpoints.push({ seq, h: bySeq.get(seq) });
  }
  return { schema: 'arbiter/sig/1', interval, checkpoints, root };
}

// --- session log builder ---------------------------------------------------

// A fixed epoch, so regenerating produces the same timestamps.
const T0 = 1757980000000;

/**
 * Builds an event log while simulating the buffer, so a fixture's snapshot
 * digests and its final text are always consistent with its own events --
 * except where a fixture deliberately breaks that, via rawEvent().
 */
class Log {
  constructor() {
    this.events = [];
    this.buffer = [];
  }

  _push(type, fields) {
    const seq = this.events.length + 1;
    const event = Object.assign({ id: 'e' + seq, seq, t: T0 + seq * 1000, type }, fields);
    this.events.push(event);
    return event;
  }

  insert(pos, text) {
    this.buffer.splice(pos, 0, ...Array.from(text));
    return this._push('insert', { pos, text });
  }

  paste(pos, text, origin) {
    this.buffer.splice(pos, 0, ...Array.from(text));
    return this._push('paste', { pos, text, origin });
  }

  del(pos, len) {
    this.buffer.splice(pos, len);
    return this._push('delete', { pos, len });
  }

  focus(state) {
    return this._push('focus', { state });
  }

  run() {
    return this._push('run', {});
  }

  snapshot() {
    return this._push('snapshot', { sha256: sha256(Buffer.from(this.text(), 'utf8')) });
  }

  /** A snapshot that deliberately disagrees with the buffer. */
  badSnapshot(digest) {
    return this._push('snapshot', { sha256: digest });
  }

  /** Append an event WITHOUT applying it: for deliberately broken logs. */
  rawEvent(type, fields) {
    return this._push(type, fields);
  }

  text() {
    return this.buffer.join('');
  }

  get length() {
    return this.buffer.length;
  }

  lines() {
    return this.events.map((e) => JSON.stringify(e));
  }
}

// --- submission sources ----------------------------------------------------

const ECHO = 'import sys\nsys.stdout.write(sys.stdin.read())\n';

/** An echo program of exactly `total` codepoints, padded with a comment. */
function paddedEcho(total) {
  const pad = total - ECHO.length;
  if (pad < 2) throw new Error('paddedEcho needs at least ' + (ECHO.length + 2) + ' codepoints');
  return ECHO + '#' + 'p'.repeat(pad - 2) + '\n';
}

const DEFAULT_LIMITS = { cpu_ms: 1000, wall_ms: 3000, memory_kb: 262144, output_kb: 64 };

function limits(over) {
  return Object.assign({}, DEFAULT_LIMITS, over || {});
}

// --- bundle writer ---------------------------------------------------------

function writeFile(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

/**
 * Write one bundle and return its expectation record.
 *
 * spec = {
 *   purpose, language, entry, source, compare, limits, interactor, interactorSource,
 *   subtasks: [{id, weight, requires, tests, limits?}],
 *   tests: {id: {in, out?}},
 *   log: Log | null,          // defaults to a clean single-insert log
 *   lines: string[],          // overrides the lines written to session.jsonl
 *   sig: object | null,       // defaults to signing log.events; null writes no file
 *   sigInterval, extraFiles, manifestOverride, expect
 * }
 */
function writeBundle(root, name, spec) {
  const dir = path.join(root, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });

  const entry = spec.entry || 'main.py';
  const manifest = Object.assign({
    version: 1,
    language: spec.language || 'python',
    entry,
    compare: spec.compare || { mode: 'exact' },
    limits: spec.limits || limits(),
    interactor: spec.interactor || null,
    subtasks: spec.subtasks,
  }, spec.manifestOverride || {});

  writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  writeFile(path.join(dir, 'submission', entry), spec.source);

  for (const [id, io] of Object.entries(spec.tests || {})) {
    if (io.in !== undefined) writeFile(path.join(dir, 'tests', id + '.in'), io.in);
    if (io.out !== undefined) writeFile(path.join(dir, 'tests', id + '.out'), io.out);
  }

  if (spec.interactor) writeFile(path.join(dir, spec.interactor), spec.interactorSource);

  for (const [rel, contents] of Object.entries(spec.extraFiles || {})) {
    writeFile(path.join(dir, rel), contents);
  }

  let log = spec.log;
  if (log === undefined) {
    log = new Log();
    log.insert(0, spec.source);
    log.run();
    log.snapshot();
  }
  if (log !== null) {
    const lines = spec.lines !== undefined ? spec.lines : log.lines();
    writeFile(path.join(dir, 'session.jsonl'), lines.join('\n') + '\n');
    const sig = spec.sig !== undefined ? spec.sig : signatureFor(log.events, spec.sigInterval || 5);
    if (sig !== null) writeFile(path.join(dir, 'session.sig'), JSON.stringify(sig));
  }

  return Object.assign({ name, purpose: spec.purpose }, spec.expect);
}

/** A stable digest over a whole generated tree, for proving reproducibility. */
function treeDigest(root) {
  const hash = crypto.createHash('sha256');
  const walk = (relative) => {
    const entries = fs.readdirSync(path.join(root, relative), { withFileTypes: true })
      .sort((a, b) => Buffer.compare(Buffer.from(a.name, 'utf8'), Buffer.from(b.name, 'utf8')));
    for (const entry of entries) {
      const rel = relative === '' ? entry.name : relative + '/' + entry.name;
      hash.update(Buffer.from(rel + NUL, 'utf8'));
      if (entry.isDirectory()) walk(rel);
      else hash.update(Buffer.from(sha256(fs.readFileSync(path.join(root, rel))) + NUL, 'utf8'));
    }
  };
  walk('');
  return hash.digest('hex');
}

module.exports = {
  canon, sha256, chainOf, signatureFor, Log, T0,
  ECHO, paddedEcho, DEFAULT_LIMITS, limits,
  writeBundle, writeFile, treeDigest,
};
