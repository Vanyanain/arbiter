'use strict';

const fs = require('fs');
const path = require('path');

const { canonicalJson, sha256Hex, GENESIS } = require('./canonical');

// Bundles for the scale component (section 11).
//
// These are built on demand rather than committed as fixtures: a million-event
// log and a 200 MB expected output are workloads, not test data, and a
// repository is the wrong place to keep them. Every builder here is
// deterministic -- the same arguments produce the same bytes -- so a
// measurement can be repeated exactly, and nothing about the machine leaks into
// what the engine is given.
//
// The session.sig is computed with the verifier's OWN canonical form and hash
// chain, folded event by event as the log is written, so no builder ever holds
// the log it is generating.

const FLUSH_BYTES = 4 << 20;

/** Buffered line writer: the generator never holds more than one flush. */
class LineWriter {
  constructor(file) {
    this.fd = fs.openSync(file, 'w');
    this.parts = [];
    this.pending = 0;
    this.bytes = 0;
  }

  write(text) {
    this.parts.push(text);
    this.pending += text.length;
    if (this.pending >= FLUSH_BYTES) this.flush();
  }

  flush() {
    if (this.parts.length === 0) return;
    const chunk = Buffer.from(this.parts.join(''), 'utf8');
    fs.writeSync(this.fd, chunk);
    this.bytes += chunk.length;
    this.parts = [];
    this.pending = 0;
  }

  close() {
    this.flush();
    fs.closeSync(this.fd);
    return this.bytes;
  }
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

function manifest(options) {
  return Object.assign({
    version: 1,
    language: 'python',
    entry: 'main.py',
    compare: { mode: 'exact' },
    limits: { cpu_ms: 2000, wall_ms: 10000, memory_kb: 262144, output_kb: 64 },
    interactor: null,
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1'] }],
  }, options || {});
}

/**
 * A session log of `events` inserts, each of `textBytes` ASCII characters at
 * position 0.
 *
 * Position 0 is deliberate. Appending at the end is the one edit pattern a
 * flat representation survives, because a runtime may keep the concatenation
 * lazy; inserting at the front forces every edit to be a real splice, which is
 * what the cost of an edit is supposed to be measured on.
 *
 * `copies` writes each line that many times. Duplicate lines carry the same id
 * and seq, so section 5.1 de-duplicates them and the answer is unchanged: the
 * log grows, the output does not. That is the only way to separate an engine
 * that indexes the log from one that holds it, because the buffer and the
 * deleted fragments an engine must report are output, and output it is entitled
 * to hold.
 */
function buildEventLog(dir, options) {
  const events = options.events;
  const textBytes = options.textBytes === undefined ? 8 : options.textBytes;
  const copies = options.copies === undefined ? 1 : options.copies;
  const withSig = options.sig === true;
  const interval = options.interval === undefined ? 50000 : options.interval;

  fs.mkdirSync(path.join(dir, 'submission'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });

  const text = 'a'.repeat(textBytes);
  const log = new LineWriter(path.join(dir, 'session.jsonl'));
  const checkpoints = [];
  let h = GENESIS;

  for (let seq = 1; seq <= events; seq++) {
    const event = { id: 'e' + seq, seq, t: 1700000000000 + seq, type: 'insert', pos: 0, text };
    const line = JSON.stringify(event) + '\n';
    for (let copy = 0; copy < copies; copy++) log.write(line);
    if (withSig) {
      h = sha256Hex(Buffer.concat([Buffer.from(h, 'ascii'), Buffer.from(canonicalJson(event), 'utf8')]));
      if (seq % interval === 0) checkpoints.push({ seq, h });
    }
  }
  const logBytes = log.close();

  // The final buffer: every insert lands at position 0, so it is the text
  // repeated, and submission/main.py must hold exactly that or section 5.3
  // calls the session DIVERGENT.
  const entry = new LineWriter(path.join(dir, 'submission', 'main.py'));
  for (let i = 0; i < events; i++) entry.write(text);
  entry.close();

  if (withSig) {
    fs.writeFileSync(path.join(dir, 'session.sig'), JSON.stringify({
      schema: 'arbiter/sig/1', interval, checkpoints, root: events > 0 ? h : null,
    }));
  }

  fs.writeFileSync(path.join(dir, 'tests', 't1.in'), 'x\n');
  fs.writeFileSync(path.join(dir, 'tests', 't1.out'), 'x\n');
  writeJson(path.join(dir, 'manifest.json'), manifest());

  return { logBytes, events, root: withSig ? h : null, bufferCodepoints: events * textBytes };
}

const GRADE_SUBMISSION = 'import sys\nsys.stdin.buffer.read()\nsys.stdout.write("ok\\n")\n';

/**
 * `tests` tests that all pass, each carrying `inBytes` of input the submission
 * reads and ignores.
 *
 * Two bundles built this way with the same `tests` and different `inBytes`
 * differ only in how much test data the bundle holds. Every verdict, every
 * point and therefore report.json itself are identical, so the only thing a
 * difference in grading time can be measuring is per-test cost that scales with
 * the bundle rather than with the test.
 */
function buildGradeWorkload(dir, options) {
  const tests = options.tests;
  const inBytes = options.inBytes === undefined ? 64 : options.inBytes;

  fs.mkdirSync(path.join(dir, 'submission'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'submission', 'main.py'), GRADE_SUBMISSION);

  const filler = 'x'.repeat(Math.min(inBytes, 1 << 20));
  const ids = [];
  for (let i = 1; i <= tests; i++) {
    const id = 't' + String(i).padStart(4, '0');
    ids.push(id);
    const input = new LineWriter(path.join(dir, 'tests', id + '.in'));
    let written = 0;
    while (written < inBytes) {
      const take = Math.min(filler.length, inBytes - written);
      input.write(take === filler.length ? filler : filler.slice(0, take));
      written += take;
    }
    input.write('\n');
    input.close();
    fs.writeFileSync(path.join(dir, 'tests', id + '.out'), 'ok\n');
  }

  // A log whose final buffer is exactly the submission, so the bundle is
  // internally consistent even though these cases only ever call grade.
  fs.writeFileSync(path.join(dir, 'session.jsonl'), JSON.stringify({
    id: 'e1', seq: 1, t: 1700000000000, type: 'insert', pos: 0, text: GRADE_SUBMISSION,
  }) + '\n');

  writeJson(path.join(dir, 'manifest.json'), manifest({
    limits: { cpu_ms: 4000, wall_ms: 20000, memory_kb: 262144, output_kb: 64 },
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ids }],
  }));

  return { tests, inBytes };
}


/** A submission that waits, so wall time dominates and CPU does not. */
const SLEEP_SUBMISSION =
  'import sys, time\nsys.stdin.buffer.read()\ntime.sleep(SLEEP_SECONDS)\nsys.stdout.write("ok\\n")\n';

/**
 * `tests` tests that each wait `sleepMs` and then pass.
 *
 * Built to answer one question: did the engine run them at the same time?
 * Waiting costs wall time and almost no processor time, so a sequential engine
 * spends tests x sleepMs however many workers it was asked for, while an engine
 * that honours `jobs` spends roughly that divided by the worker count. The
 * ratio between the two is the measurement; neither figure means anything on
 * its own, and a slower machine moves both.
 */
function buildSleepWorkload(dir, options) {
  const tests = options.tests;
  const sleepMs = options.sleepMs === undefined ? 400 : options.sleepMs;
  const body = SLEEP_SUBMISSION.replace('SLEEP_SECONDS', String(sleepMs / 1000));

  fs.mkdirSync(path.join(dir, 'submission'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'submission', 'main.py'), body);

  const ids = [];
  for (let i = 1; i <= tests; i++) {
    const id = 't' + String(i).padStart(4, '0');
    ids.push(id);
    fs.writeFileSync(path.join(dir, 'tests', id + '.in'), '\n');
    fs.writeFileSync(path.join(dir, 'tests', id + '.out'), 'ok\n');
  }

  fs.writeFileSync(path.join(dir, 'session.jsonl'), JSON.stringify({
    id: 'e1', seq: 1, t: 1700000000000, type: 'insert', pos: 0, text: body,
  }) + '\n');

  // wall_ms is per TEST, so it bounds one wait rather than the whole queue: a
  // sequential engine must not be failed by a limit for being sequential.
  writeJson(path.join(dir, 'manifest.json'), manifest({
    limits: { cpu_ms: 4000, wall_ms: Math.max(10000, sleepMs * 10), memory_kb: 262144, output_kb: 64 },
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ids }],
  }));

  return { tests, sleepMs };
}

/** One line of the output payload: tokens that parse as floats in every mode. */
const OUTPUT_LINE = '1.25 2.50 3.75 4.00 5.25 6.50 7.75 8.00 9.25 10.50\n';

/**
 * One test whose submission writes `megabytes` of output that matches the
 * expected file exactly.
 *
 * The verdict is AC in every comparison mode, so the comparison runs to the
 * last byte: nothing here can be decided early by a mismatch. Two bundles that
 * differ only in `megabytes` therefore isolate how much of the output an engine
 * keeps.
 */
function buildOutputWorkload(dir, options) {
  const megabytes = options.megabytes;
  const mode = options.mode || 'exact';

  fs.mkdirSync(path.join(dir, 'submission'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });

  const perChunk = Math.floor((1 << 20) / OUTPUT_LINE.length);
  const chunk = OUTPUT_LINE.repeat(perChunk);
  const chunkBytes = Buffer.byteLength(chunk);
  const chunks = Math.max(1, Math.round((megabytes * (1 << 20)) / chunkBytes));

  const expected = fs.openSync(path.join(dir, 'tests', 't1.out'), 'w');
  const chunkBuffer = Buffer.from(chunk, 'utf8');
  for (let i = 0; i < chunks; i++) fs.writeSync(expected, chunkBuffer);
  fs.closeSync(expected);

  fs.writeFileSync(path.join(dir, 'submission', 'main.py'),
    'import sys\n' +
    'sys.stdin.buffer.read()\n' +
    'chunk = (' + JSON.stringify(OUTPUT_LINE) + ' * ' + perChunk + ').encode()\n' +
    'out = sys.stdout.buffer\n' +
    'for _ in range(' + chunks + '):\n' +
    '    out.write(chunk)\n' +
    'out.flush()\n');

  fs.writeFileSync(path.join(dir, 'tests', 't1.in'), 'x\n');
  fs.writeFileSync(path.join(dir, 'session.jsonl'), JSON.stringify({
    id: 'e1', seq: 1, t: 1700000000000, type: 'insert', pos: 0, text: 'x',
  }) + '\n');

  writeJson(path.join(dir, 'manifest.json'), manifest({
    compare: mode === 'float' ? { mode: 'float', abs: 0.000001, rel: 0.000000001 } : { mode },
    limits: { cpu_ms: 120000, wall_ms: 300000, memory_kb: 1048576, output_kb: 1048576 },
  }));

  return { megabytes, mode, bytes: chunks * chunkBytes };
}

module.exports = {
  buildEventLog, buildGradeWorkload, buildOutputWorkload, buildSleepWorkload, OUTPUT_LINE,
};
