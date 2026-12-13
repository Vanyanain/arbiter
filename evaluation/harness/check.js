'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { Engine } = require('./engine');

// The check harness.
//
// A CASE is a unit of work that produces several CHECKS. Every check id a case
// can produce is declared up front, so a case that hangs, crashes or dies
// halfway still contributes exactly the same number of checks to the total.
// That keeps the score stable no matter how a solution fails.
//
// Each case gets a fresh temporary copy of its fixture, and is capped by a
// wall-clock timeout. On timeout the engine is destroyed rather than reused,
// so a wedged solution scores zero for that case and nothing else.

const DEFAULT_CASE_TIMEOUT_MS = 90000;
const DEFAULT_REQUEST_TIMEOUT_MS = 45000;
// A solution gets this multiple of the oracle's time on the same request, never
// less than the floor (so a sub-second oracle does not produce a hair-trigger)
// and never more than the flat default.
const ORACLE_BUDGET_MULTIPLE = 5;
const ORACLE_BUDGET_FLOOR_MS = 5000;

let counter = 0;
function uniqueSuffix() {
  counter += 1;
  return String(counter);
}

class Workspace {
  constructor(root) {
    this.root = root;
    this.made = [];
  }

  static create() {
    return new Workspace(fs.mkdtempSync(path.join(os.tmpdir(), 'arbiter-verify-')));
  }

  /** A fresh, private copy of a fixture bundle. */
  copy(fixturePath, label) {
    const dir = path.join(this.root, label + '-' + uniqueSuffix());
    fs.cpSync(fixturePath, dir, { recursive: true });
    this.made.push(dir);
    return dir;
  }

  /** An empty scratch directory, for things like progress markers. */
  scratch(label) {
    const dir = path.join(this.root, label + '-scratch-' + uniqueSuffix());
    fs.mkdirSync(dir, { recursive: true });
    this.made.push(dir);
    return dir;
  }

  destroy() {
    fs.rmSync(this.root, { recursive: true, force: true });
  }
}

/**
 * One word for why a case died.
 *
 * The distinction that matters to a reviewer is between a solution that
 * answered and got a rule wrong, and a solution that never answered at all.
 * The second produces a great many failing checks from a single cause, and a
 * table that cannot tell them apart invites the reader to count one defect
 * many times.
 */
const PROTOCOL_PHRASES = [
  'no response within', 'exited before responding', 'no longer running',
  'was not JSON', 'not a JSON object', 'response out of order',
  'could not write to the solution',
];

function classifyError(err) {
  const message = (err && err.message) || String(err);
  if (PROTOCOL_PHRASES.some((phrase) => message.includes(phrase))) return 'protocol';
  if (/ENOENT|no such file|could not be read/.test(message)) return 'missing-artifact';
  if (/Unexpected token|JSON|Unexpected end of/.test(message)) return 'unparseable-artifact';
  return 'case-error';
}

/** Deep equality that does not care about key order. */
function stable(value) {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + stable(value[k])).join(',') + '}';
}

function brief(value, limit) {
  const text = typeof value === 'string' ? value : stable(value);
  const cap = limit || 160;
  return text.length > cap ? text.slice(0, cap) + '...' : text;
}

/** Find a test entry anywhere in a report. */
function testEntry(report, id) {
  for (const subtask of (report && report.subtasks) || []) {
    for (const entry of subtask.tests || []) {
      if (entry.id === id) return entry;
    }
  }
  return null;
}

function subtaskEntry(report, id) {
  for (const subtask of (report && report.subtasks) || []) {
    if (subtask.id === id) return subtask;
  }
  return null;
}

/** The literal two-decimal renderings, read straight out of the canonical bytes. */
function moneyLiterals(reportText) {
  const found = {};
  const subtask = /"id":"([^"]+)","max_points":([0-9.-]+),"points":([0-9.-]+)/g;
  let match;
  while ((match = subtask.exec(reportText)) !== null) found[match[1]] = match[3];
  const score = /"score":([0-9.-]+)/.exec(reportText);
  found.__score = score === null ? null : score[1];
  const maxScore = /"max_score":([0-9.-]+)/.exec(reportText);
  found.__max_score = maxScore === null ? null : maxScore[1];
  return found;
}

class Context {
  constructor(env, caseDef, results) {
    this.env = env;
    this.caseDef = caseDef;
    this.results = results;
    this.closed = false;
    this.ownedEngines = [];
    this.bundle = null;
  }

  // --- recording ----------------------------------------------------------

  _record(name, pass, note, cause) {
    if (this.closed) return pass;
    const id = this.caseDef.component + '.' + this.caseDef.id + '.' + name;
    if (!this.caseDef.checks.includes(name)) {
      throw new Error('undeclared check ' + id);
    }
    if (this.results.has(name)) return pass;
    this.results.set(name, {
      id,
      pass,
      note: pass ? '' : this.env.sanitise(note || ''),
      // Why it failed, in one word, so a reviewer can tell "this area was
      // never built" from "this area was built and gets one rule wrong". A
      // page of assertions reads as many bugs; a page of unreached checks
      // reads as one missing subsystem, and the two deserve different
      // conclusions.
      cause: pass ? null : (cause || 'assertion'),
    });
    return pass;
  }

  ok(name, condition, note) {
    return this._record(name, condition === true, note);
  }

  eq(name, actual, expected) {
    const pass = stable(actual) === stable(expected);
    return this._record(name, pass, 'got ' + brief(actual) + ', expected ' + brief(expected));
  }

  bytes(name, actual, expected, label) {
    const pass = actual === expected;
    return this._record(name, pass, (label || 'bytes differ') +
      ': got ' + brief(actual, 240) + ' / expected ' + brief(expected, 240));
  }

  fail(name, note) {
    return this._record(name, false, note);
  }

  /**
   * A check this case deliberately did not attempt, because something it
   * depends on already failed. Recorded as a failure -- the requirement is
   * still unmet -- but never as an independent defect.
   */
  skip(name, why) {
    return this._record(name, false, 'not attempted: ' + why, 'not-attempted');
  }

  // --- talking to the solution --------------------------------------------

  engine() {
    return this.env.sharedEngine();
  }

  newEngine(label) {
    const engine = this.env.startEngine(label);
    this.ownedEngines.push(engine);
    return engine;
  }

  async call(request, engine) {
    const target = engine || this.engine();
    const { body, line } = await target.call(request, this.env.budgetFor(request));
    return { body, line };
  }

  grade(options, engine) {
    const request = Object.assign({ op: 'grade', bundle: (options && options.bundle) || this.bundle }, options || {});
    delete request.engine;
    return this.call(request, engine);
  }

  replay(bundle, engine) {
    return this.call({ op: 'replay', bundle: bundle || this.bundle }, engine);
  }

  audit(bundle, engine) {
    return this.call({ op: 'audit', bundle: bundle || this.bundle }, engine);
  }

  // --- reading what the solution wrote ------------------------------------

  text(name, bundle) {
    return fs.readFileSync(path.join(bundle || this.bundle, 'out', name), 'utf8');
  }

  textOrNull(name, bundle) {
    try {
      return this.text(name, bundle);
    } catch (err) {
      return null;
    }
  }

  json(name, bundle) {
    return JSON.parse(this.text(name, bundle));
  }

  outNames(bundle) {
    try {
      return fs.readdirSync(path.join(bundle || this.bundle, 'out')).sort();
    } catch (err) {
      return [];
    }
  }

  /** Every path under out/, so a stray journal directory cannot hide. */
  outEntries(bundle) {
    const root = path.join(bundle || this.bundle, 'out');
    const found = [];
    const walk = (relative) => {
      let entries;
      try {
        entries = fs.readdirSync(path.join(root, relative), { withFileTypes: true });
      } catch (err) {
        return;
      }
      for (const entry of entries) {
        const rel = relative === '' ? entry.name : relative + '/' + entry.name;
        found.push(rel);
        if (entry.isDirectory()) walk(rel);
      }
    };
    walk('');
    return found.sort();
  }

  bundleFile(relative, bundle) {
    return fs.readFileSync(path.join(bundle || this.bundle, relative), 'utf8');
  }

  bundleHas(relative, bundle) {
    return fs.existsSync(path.join(bundle || this.bundle, relative));
  }

  /**
   * The oracle's artifacts for a bundle, for checks that would otherwise compare
   * a solution against itself.
   *
   * `report_byte_identical` used to compare a resumed report against the same
   * engine's uninterrupted report, which tests determinism and not correctness:
   * an engine whose every artifact is wrong but internally consistent passed it.
   * Anchoring costs a correct engine nothing -- its bytes already match -- and
   * removes a false pass.
   */
  oracle(bundle, ops, options) {
    return this.env.oracleArtifacts(bundle || this.bundle, ops, options);
  }

  copyFixture(label) {
    return this.env.workspace.copy(this.env.fixturePath(this.caseDef.set, this.caseDef.fixture), label || this.caseDef.fixture);
  }

  /**
   * An engine running the ORACLE, for cases that must measure a correct
   * implementation on this machine rather than compare against a number
   * measured on someone else's.
   */
  newOracleEngine(label) {
    return this.env.startOracleEngine(label || 'oracle');
  }

  /** A fresh copy of some OTHER fixture, for cases that span several bundles. */
  copyNamed(set, name, label) {
    return this.env.workspace.copy(this.env.fixturePath(set, name), label || name);
  }

  scratch(label) {
    return this.env.workspace.scratch(label || this.caseDef.id);
  }
}

/**
 * Run one case and return a result for every check it declared.
 * A case that throws or exceeds its budget fails all of its unreported checks.
 */
async function runCase(env, caseDef) {
  const results = new Map();
  const ctx = new Context(env, caseDef, results);
  const budget = caseDef.timeoutMs || DEFAULT_CASE_TIMEOUT_MS;

  let timer = null;
  let failureNote = null;
  let failureCause = null;

  const capped = new Promise((resolve) => {
    timer = setTimeout(() => {
      failureNote = 'the case exceeded its ' + budget + ' ms budget';
      failureCause = 'timeout';
      env.discardEngine();
      resolve();
    }, budget);
  });

  const body = (async () => {
    try {
      // A case with no fixture builds its own input. The scale cases do: a
      // million-event log is a workload, not test data, and a repository is
      // the wrong place to keep one.
      ctx.bundle = caseDef.fixture === null ? null : ctx.copyFixture();
      await caseDef.run(ctx);
    } catch (err) {
      failureNote = env.sanitise(err && err.message ? err.message : String(err));
      failureCause = classifyError(err);
      env.discardEngine();
    }
  })();

  await Promise.race([body, capped]);
  clearTimeout(timer);
  ctx.closed = true;
  for (const engine of ctx.ownedEngines) engine.kill();

  return caseDef.checks.map((name) => {
    const found = results.get(name);
    if (found) return found;
    return {
      id: caseDef.component + '.' + caseDef.id + '.' + name,
      pass: false,
      note: failureNote || 'the case ended without reporting this check',
      cause: failureCause || 'not-reached',
    };
  });
}

/** Shared state for a whole verification run. */
class Environment {
  constructor(repo, solutionDir) {
    this.repo = repo;
    this.solutionDir = solutionDir;
    this.workspace = Workspace.create();
    this.shared = null;
    this.engines = [];
    this.oracleCache = new Map();
    this.oracleMs = new Map();
  }

  /** Run the oracle over a pristine copy of a bundle and keep what it wrote. */
  async oracleArtifacts(bundlePath, ops, options) {
    // fresh: run the oracle again rather than answering from the cache. Used to
    // tell a solution that disagrees with the oracle from an oracle that
    // disagrees with itself -- the second is a defect in this verifier, and it
    // has to be loud rather than charged to the solution.
    const fresh = options !== undefined && options !== null && options.fresh === true;
    const key = bundlePath + '|' + ops.join(',');
    if (!fresh && this.oracleCache.has(key)) return this.oracleCache.get(key);
    const copy = this.workspace.copy(bundlePath, 'oracle');
    fs.rmSync(path.join(copy, 'out'), { recursive: true, force: true });
    const engine = Engine.start(this.repo, 'reference', 'oracle');
    try {
      for (const op of ops) {
        const began = Date.now();
        await engine.call({ op, bundle: copy, jobs: 1 }, 180000);
        // How long a CORRECT engine needed for this exact request. That is the
        // only defensible yardstick for how long to wait for any other engine:
        // a flat timeout is either too tight for the heaviest legitimate
        // workload or too loose to stop one that never finishes.
        this.oracleMs.set(bundlePath + '|' + op,
          Math.max(this.oracleMs.get(bundlePath + '|' + op) || 0, Date.now() - began));
      }
    } finally {
      engine.kill();
    }
    const written = {};
    for (const name of ['report.json', 'session.json', 'audit.json']) {
      const file = path.join(copy, 'out', name);
      written[name] = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    }
    if (!fresh) this.oracleCache.set(key, written);
    return written;
  }

  /**
   * How long to wait for one request.
   *
   * When the oracle has answered this exact request we allow a multiple of what
   * it needed; otherwise the flat default stands. The point is that an engine
   * which never finishes is cut off in seconds rather than in minutes, while an
   * engine that is merely slow on a heavy workload still gets room — the two
   * cannot be told apart by a single number, only by comparison with a correct
   * engine on the same work.
   */
  budgetFor(request) {
    const known = this.oracleMs.get((request.bundle || '') + '|' + request.op);
    if (known === undefined) return DEFAULT_REQUEST_TIMEOUT_MS;
    return Math.min(DEFAULT_REQUEST_TIMEOUT_MS,
      Math.max(ORACLE_BUDGET_FLOOR_MS, known * ORACLE_BUDGET_MULTIPLE));
  }

  fixturePath(set, name) {
    const base = set === 'public'
      ? path.join(this.repo, 'task', 'public', 'fixtures')
      : path.join(this.repo, 'evaluation', 'fixtures');
    return path.join(base, name);
  }

  startEngine(label) {
    const engine = Engine.start(this.repo, this.solutionDir, label);
    this.engines.push(engine);
    return engine;
  }

  startOracleEngine(label) {
    const engine = Engine.start(this.repo, 'reference', label);
    this.engines.push(engine);
    return engine;
  }

  sharedEngine() {
    if (this.shared === null || this.shared.dead) this.shared = this.startEngine('shared');
    return this.shared;
  }

  discardEngine() {
    if (this.shared !== null) {
      this.shared.kill();
      this.shared = null;
    }
  }

  /** Keep temporary paths out of failure text, so output is run-to-run stable. */
  sanitise(text) {
    return String(text).split(this.workspace.root).join('<work>').split(this.repo).join('<repo>');
  }

  destroy() {
    for (const engine of this.engines) engine.kill();
    this.workspace.destroy();
  }
}

module.exports = {
  Environment, runCase, testEntry, subtaskEntry, moneyLiterals, stable,
  classifyError, DEFAULT_CASE_TIMEOUT_MS,
};
