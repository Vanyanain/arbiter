'use strict';

const { execSync } = require('child_process');

// Measurement for the scale component (section 11).
//
// Section 11 is written as RATIOS between two runs on the same machine, never
// as a number of seconds, so nothing here compares against an absolute budget
// except the runaway guard. A machine twice as fast changes both sides of every
// ratio and changes no verdict.
//
// Two quantities are measured:
//
//   TIME    wall clock around one protocol request, taken as the median of
//           three, with the workload sized so that every measured run lasts
//           over a second. Noise then cannot decide a ratio.
//
//   MEMORY  peak resident memory of the engine's whole process subtree, polled
//           while the request is in flight. The engine is launched through
//           start.sh, so the subtree is at least a shell and an interpreter,
//           and a solution that forks is measured including what it forked.
//
// Peak memory is a sampled maximum, so it can only ever understate. That
// direction is the safe one: a solution accused of holding the log has been
// caught by a sample it could not hide from, never by one that invented a peak.

const SAMPLE_INTERVAL_MS = 40;

/** pid -> {ppid, rssKb} for every process on the machine, in one call. */
function processTable() {
  let text;
  try {
    text = execSync('ps -eo pid=,ppid=,rss=', { encoding: 'utf8', maxBuffer: 1 << 24 });
  } catch (err) {
    return null;
  }
  const table = new Map();
  for (const line of text.split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    const rss = Number(parts[2]);
    if (!Number.isFinite(pid) || !Number.isFinite(ppid) || !Number.isFinite(rss)) continue;
    table.set(pid, { ppid, rssKb: rss });
  }
  return table;
}

/** Total resident memory of `rootPid` and everything descended from it. */
function subtreeRssKb(table, rootPid) {
  if (table === null || !table.has(rootPid)) return 0;
  const children = new Map();
  for (const [pid, info] of table) {
    if (!children.has(info.ppid)) children.set(info.ppid, []);
    children.get(info.ppid).push(pid);
  }
  let total = 0;
  const stack = [rootPid];
  const seen = new Set();
  while (stack.length > 0) {
    const pid = stack.pop();
    if (seen.has(pid)) continue;
    seen.add(pid);
    const info = table.get(pid);
    if (info === undefined) continue;
    total += info.rssKb;
    for (const child of children.get(pid) || []) stack.push(child);
  }
  return total;
}

class RssSampler {
  constructor(rootPid) {
    this.rootPid = rootPid;
    this.peakKb = 0;
    this.samples = 0;
    this.timer = null;
  }

  start() {
    this.tick();
    this.timer = setInterval(() => this.tick(), SAMPLE_INTERVAL_MS);
    if (this.timer.unref) this.timer.unref();
    return this;
  }

  tick() {
    const kb = subtreeRssKb(processTable(), this.rootPid);
    this.samples += 1;
    if (kb > this.peakKb) this.peakKb = kb;
  }

  stop() {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    return this.peakKb;
  }
}

/**
 * Time one request, and optionally sample the engine's memory while it runs.
 *
 * @returns {Promise<{ms:number, peakKb:number, samples:number, body:object}>}
 */
async function timeRequest(engine, request, timeoutMs, options) {
  const opts = options || {};
  const sampler = opts.memory === true ? new RssSampler(engine.child.pid).start() : null;
  const started = process.hrtime.bigint();
  let body = null;
  let error = null;
  try {
    const answer = await engine.call(request, timeoutMs);
    body = answer.body;
  } catch (err) {
    error = err;
  }
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  const peakKb = sampler === null ? 0 : sampler.stop();
  if (error !== null) {
    const failure = new Error(error.message);
    failure.ms = ms;
    failure.peakKb = peakKb;
    throw failure;
  }
  return { ms, peakKb, samples: sampler === null ? 0 : sampler.samples, body };
}

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** One decimal place, so a note is readable without pretending to precision. */
function ratio(high, low) {
  if (!(low > 0)) return Infinity;
  return high / low;
}

function showRatio(value) {
  if (!Number.isFinite(value)) return 'unbounded';
  return value.toFixed(1) + 'x';
}

function showMb(kb) {
  return (kb / 1024).toFixed(0) + ' MB';
}

function showSeconds(ms) {
  return (ms / 1000).toFixed(2) + ' s';
}

module.exports = {
  RssSampler, timeRequest, median, ratio, showRatio, showMb, showSeconds,
  processTable, subtreeRssKb, SAMPLE_INTERVAL_MS,
};
