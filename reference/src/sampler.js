'use strict';

const fs = require('fs');
const { spawn, execFileSync } = require('child_process');

// Resident-memory and CPU sampling, behind one interface with two backends.
//
// The memory limit is enforced by SAMPLING resident memory and killing, never
// by RLIMIT_AS: an address-space rlimit only makes the allocation fail, leaves
// peak RSS low, and produces nothing observable to assert on.
//
// One sampler serves every concurrently running test, so the cost of a sample
// is paid once per tick rather than once per test.

const IS_LINUX = process.platform === 'linux';
const INTERVAL_MS = IS_LINUX ? 12 : 20;

function getconf(name, fallback) {
  try {
    const value = parseInt(String(execFileSync('getconf', [name], { encoding: 'utf8' })).trim(), 10);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  } catch (err) {
    return fallback;
  }
}

const CLK_TCK = IS_LINUX ? getconf('CLK_TCK', 100) : 100;
const PAGE_KB = IS_LINUX ? Math.max(1, Math.round(getconf('PAGESIZE', 4096) / 1024)) : 4;

class Handle {
  constructor(pgid) {
    this.pgid = pgid;
    this.cpuMs = 0;
    this.rssKb = 0;
  }

  /** Peaks only ever rise, so a process that exits mid-tick cannot erase them. */
  observe(cpuMs, rssKb) {
    if (cpuMs > this.cpuMs) this.cpuMs = cpuMs;
    if (rssKb > this.rssKb) this.rssKb = rssKb;
  }
}

class Sampler {
  constructor() {
    this.handles = new Map(); // pgid -> Handle
    this.timer = null;
    this.busy = false;
    this.listeners = new Set();
  }

  register(pgid) {
    const handle = new Handle(pgid);
    this.handles.set(pgid, handle);
    this.start();
    return handle;
  }

  unregister(handle) {
    this.handles.delete(handle.pgid);
    if (this.handles.size === 0) this.stop();
  }

  /** Called after every tick, so a run can react in the same turn it is over. */
  onTick(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  start() {
    if (this.timer !== null) return;
    this.timer = setInterval(() => this.tick(), INTERVAL_MS);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  tick() {
    if (this.busy || this.handles.size === 0) return;
    this.busy = true;
    const done = (rows) => {
      this.busy = false;
      if (rows !== null) this.apply(rows);
      for (const fn of this.listeners) fn();
    };
    if (IS_LINUX) {
      done(sampleProc());
    } else {
      samplePs(done);
    }
  }

  apply(rows) {
    const totals = new Map();
    for (const row of rows) {
      const handle = this.handles.get(row.pgid);
      if (handle === undefined) continue;
      let total = totals.get(row.pgid);
      if (total === undefined) {
        total = { cpuMs: 0, rssKb: 0 };
        totals.set(row.pgid, total);
      }
      total.cpuMs += row.cpuMs;
      total.rssKb += row.rssKb;
    }
    for (const [pgid, total] of totals) {
      const handle = this.handles.get(pgid);
      if (handle !== undefined) handle.observe(total.cpuMs, total.rssKb);
    }
  }
}

/** Linux backend: walk /proc and pick out every process in a watched group. */
function sampleProc() {
  let names;
  try {
    names = fs.readdirSync('/proc');
  } catch (err) {
    return [];
  }
  const rows = [];
  for (const name of names) {
    const first = name.charCodeAt(0);
    if (first < 48 || first > 57) continue;
    let stat;
    try {
      stat = fs.readFileSync('/proc/' + name + '/stat', 'utf8');
    } catch (err) {
      continue; // the process went away between readdir and read
    }
    // The comm field is parenthesised and may itself contain spaces or parens.
    const close = stat.lastIndexOf(')');
    if (close < 0) continue;
    const fields = stat.slice(close + 2).split(' ');
    // fields[0] is field 3 (state), so field N lives at fields[N - 3].
    const pgid = Number(fields[2]);
    const utime = Number(fields[11]);
    const stime = Number(fields[12]);
    const rssPages = Number(fields[21]);
    if (!Number.isFinite(pgid)) continue;
    rows.push({
      pgid,
      cpuMs: Math.round(((utime + stime) * 1000) / CLK_TCK),
      rssKb: rssPages * PAGE_KB,
    });
  }
  return rows;
}

function parseCpuTime(text) {
  // macOS renders cputime as [[dd-]hh:]mm:ss.ss
  const dash = text.indexOf('-');
  let days = 0;
  let rest = text;
  if (dash >= 0) {
    days = Number(text.slice(0, dash));
    rest = text.slice(dash + 1);
  }
  let seconds = 0;
  for (const part of rest.split(':')) {
    const value = parseFloat(part);
    seconds = seconds * 60 + (Number.isFinite(value) ? value : 0);
  }
  return Math.round((seconds + days * 86400) * 1000);
}

/** Darwin backend: one `ps` per tick, shared by every running test. */
function samplePs(done) {
  let stdout = '';
  let child;
  try {
    child = spawn('ps', ['-xo', 'pid=,pgid=,rss=,time='], { stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (err) {
    done(null);
    return;
  }
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.on('error', () => done(null));
  child.on('close', () => {
    const rows = [];
    for (const line of stdout.split('\n')) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 4) continue;
      const pgid = Number(parts[1]);
      const rssKb = Number(parts[2]);
      if (!Number.isFinite(pgid) || !Number.isFinite(rssKb)) continue;
      rows.push({ pgid, cpuMs: parseCpuTime(parts[3]), rssKb });
    }
    done(rows);
  });
}

const sampler = new Sampler();

module.exports = { sampler, INTERVAL_MS, parseCpuTime };
