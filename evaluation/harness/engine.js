'use strict';

const path = require('path');
const { spawn } = require('child_process');

// A protocol client for a solution under test.
//
// The solution is launched only through app-setup/start.sh, with
// ARBITER_SOLUTION_DIR naming its directory, and is spoken to only over
// newline-delimited JSON. Nothing about its internals is read, imported or
// assumed.

class ProtocolError extends Error {}

// Why a timed-out engine is not reused. See _queue().
const DESYNC = 'a request timed out, so this engine still owes a response and ' +
  'every later answer would be shifted by one: start a new engine';


/**
 * Every process descended from `rootPid`, deepest last.
 *
 * An engine spawns submissions DETACHED, so each submission leads its own
 * process group and the engine's group kill does not reach it. Killing the
 * engine then orphans a submission that may be spinning on a processor for
 * ever -- and for a task about resource limits, engines that fail to enforce
 * them are killed constantly. The tree has to be collected BEFORE the engine
 * dies, because afterwards the orphans are reparented and the link is gone.
 */
function descendantsOf(rootPid) {
  const { execSync } = require('child_process');
  let listing = '';
  try {
    listing = execSync('ps -eo pid,ppid', { encoding: 'utf8' });
  } catch (err) {
    return [];
  }
  const children = new Map();
  for (const line of listing.split('\n').slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue;
    if (!children.has(ppid)) children.set(ppid, []);
    children.get(ppid).push(pid);
  }
  const found = [];
  const stack = [rootPid];
  while (stack.length > 0) {
    for (const child of children.get(stack.pop()) || []) {
      found.push(child);
      stack.push(child);
    }
  }
  return found;
}

class Engine {
  constructor(child, label) {
    this.child = child;
    this.label = label;
    this.waiting = [];
    this.buffer = '';
    this.stderr = '';
    this.dead = false;
    this.exitInfo = null;
    this.extraLines = [];
    this.desynced = false;

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this._consume(chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      // Diagnostics only; never parsed. Kept bounded for failure reports.
      if (this.stderr.length < 8192) this.stderr += chunk;
    });
    child.stdin.on('error', () => {});
    child.on('error', () => this._die());

    this.exited = new Promise((resolve) => {
      child.on('exit', (code, signal) => {
        this.exitInfo = { code, signal };
        this._die();
        resolve(this.exitInfo);
      });
    });
  }

  static start(repo, solutionDir, label) {
    // detached: the engine leads its own process group, so kill() can take down
    // the whole tree. Without it a launcher that starts its engine WITHOUT exec
    // leaves that engine running when we kill the launcher.
    const child = spawn('bash', [path.join(repo, 'app-setup', 'start.sh')], {
      cwd: repo,
      env: Object.assign({}, process.env, { ARBITER_SOLUTION_DIR: solutionDir }),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    const engine = new Engine(child, label || solutionDir);
    Engine.live.add(engine);
    return engine;
  }

  _consume(chunk) {
    this.buffer += chunk;
    for (;;) {
      const newline = this.buffer.indexOf('\n');
      if (newline < 0) break;
      const line = this.buffer.slice(0, newline).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newline + 1);
      const next = this.waiting.shift();
      if (next) next.resolve(line);
      else this.extraLines.push(line); // a response nobody asked for
    }
  }

  _die() {
    if (this.dead) return;
    this.dead = true;
    while (this.waiting.length > 0) {
      this.waiting.shift().reject(new ProtocolError('the solution exited before responding'));
    }
  }

  /** Queue one waiter for the next line, with its own timeout. */
  _queue(timeoutMs, owed) {
    const entry = {};
    const promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const at = this.waiting.indexOf(entry);
        if (at >= 0) this.waiting.splice(at, 1);
        // A request we WROTE and gave up on is still owed an answer. When that
        // answer finally arrives, _consume hands it to whichever request is
        // waiting then -- so every response after this one is shifted by one,
        // and the op guard in call() cannot see it when consecutive requests use
        // the same op. One timeout would silently corrupt the rest of the
        // session. The engine is unusable from here on, and says so.
        if (owed) this.desynced = true;
        reject(new ProtocolError('no response within ' + timeoutMs + ' ms'));
      }, timeoutMs === undefined ? 30000 : timeoutMs);
      entry.resolve = (line) => {
        clearTimeout(timer);
        resolve(line);
      };
      entry.reject = (err) => {
        clearTimeout(timer);
        reject(err);
      };
    });
    this.waiting.push(entry);
    return { promise, entry };
  }

  /** Drop a queued waiter and fail it, when the write it was waiting on failed. */
  _abandon(entry, message) {
    const at = this.waiting.indexOf(entry);
    if (at >= 0) this.waiting.splice(at, 1);
    entry.reject(new ProtocolError(message));
  }

  /**
   * Wait for one more line of output without sending anything.
   *
   * Used by the liveness gate, which has to be able to read past a startup
   * banner without writing a second request to do it.
   */
  readLine(timeoutMs) {
    if (this.dead) return Promise.reject(new ProtocolError('the solution is no longer running'));
    if (this.desynced) return Promise.reject(new ProtocolError(DESYNC));
    return this._queue(timeoutMs, false).promise;
  }

  /**
   * Send one request and wait for one response line.
   * Rejects on timeout or if the solution dies; the caller then discards this
   * engine so a wedged solution cannot cascade into the next check.
   */
  send(request, timeoutMs) {
    if (this.dead) return Promise.reject(new ProtocolError('the solution is no longer running'));
    if (this.desynced) return Promise.reject(new ProtocolError(DESYNC));
    const { promise, entry } = this._queue(timeoutMs, true);
    try {
      this.child.stdin.write(JSON.stringify(request) + '\n');
    } catch (err) {
      this._abandon(entry, 'could not write to the solution');
    }
    return promise;
  }

  /** Send a request and parse the response, insisting it names the same op. */
  async call(request, timeoutMs) {
    const line = await this.send(request, timeoutMs);
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      throw new ProtocolError('response was not JSON: ' + JSON.stringify(line.slice(0, 200)));
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ProtocolError('response was not a JSON object');
    }
    if (request.op !== undefined && parsed.op !== undefined && parsed.op !== request.op) {
      throw new ProtocolError('response out of order: asked ' + request.op + ', got ' + parsed.op);
    }
    return { line, body: parsed };
  }

  /** Write a raw line, for malformed-input checks. */
  sendRaw(text, timeoutMs) {
    if (this.dead) return Promise.reject(new ProtocolError('the solution is no longer running'));
    if (this.desynced) return Promise.reject(new ProtocolError(DESYNC));
    const { promise, entry } = this._queue(timeoutMs, true);
    try {
      this.child.stdin.write(text);
    } catch (err) {
      this._abandon(entry, 'could not write to the solution');
    }
    return promise;
  }

  /** Diagnostics for a gate report: never parsed, only shown. */
  stderrTail(lines) {
    const all = this.stderr.split('\n').filter((line) => line.trim() !== '');
    return all.slice(-(lines || 20));
  }

  kill() {
    if (this.child.pid && !this.dead) {
      // The GROUP, not the pid. An engine that is spinning inside a grade never
      // returns to read stdin, so it never sees the EOF that would otherwise
      // stop it -- one of these outlived its parent by nine hours at a third of
      // a core, and silently perturbed every timing-sensitive measurement taken
      // in that window. Killing the group is what makes that impossible.
      // Collected first: once the engine dies these are reparented and
      // unfindable.
      const orphans = descendantsOf(this.child.pid);
      try {
        process.kill(-this.child.pid, 'SIGKILL');
      } catch (err) {
        try {
          process.kill(this.child.pid, 'SIGKILL');
        } catch (err2) { /* already gone */ }
      }
      for (const pid of orphans) {
        try { process.kill(-pid, 'SIGKILL'); } catch (err) { /* not a leader */ }
        try { process.kill(pid, 'SIGKILL'); } catch (err) { /* already gone */ }
      }
    }
    Engine.live.delete(this);
    this._die();
  }
}

// Every engine this process started and has not killed. A runner that dies on a
// signal still takes its engines with it; a runner that is SIGKILLed cannot, so
// the group kill above is the backstop rather than the first line of defence.
Engine.live = new Set();

let reaperInstalled = false;
Engine.installReaper = function installReaper() {
  if (reaperInstalled) return;
  reaperInstalled = true;
  const reap = (signal) => () => {
    for (const engine of Array.from(Engine.live)) {
      try { engine.kill(); } catch (err) { /* nothing left to do */ }
    }
    process.exit(signal === 'exit' ? process.exitCode || 0 : 130);
  };
  process.on('SIGINT', reap('SIGINT'));
  process.on('SIGTERM', reap('SIGTERM'));
  process.on('SIGHUP', reap('SIGHUP'));
  process.on('exit', () => {
    for (const engine of Array.from(Engine.live)) {
      try { engine.kill(); } catch (err) { /* nothing left to do */ }
    }
  });
};

/**
 * Refuse to measure on a dirty machine.
 *
 * A leaked engine steals CPU, and CPU is what the resource-limit verdicts are
 * measured against: under load a bundle can report a limit verdict it would not
 * report idle. That turns into false differences between two engines, which is
 * how a rule the corpus does not teach can look taught. Cheap to check, so it
 * is checked rather than assumed.
 */
Engine.strayProcesses = function strayProcesses() {
  const { execSync } = require('child_process');
  let listing = '';
  try {
    listing = execSync('ps -eo pid,etime,pcpu,command', { encoding: 'utf8' });
  } catch (err) {
    return [];
  }
  const mine = String(process.pid);
  // Deliberately narrow: an engine launched from one of our scratch trees. A
  // pattern loose enough to catch a shell whose command line merely MENTIONS
  // these names would block legitimate runs, which is worse than missing one.
  const engineLike = /\/arbiter-(?:deriv|strict|check)[A-Za-z0-9_-]*\/.*(?:src\/main\.(?:js|py)|start\.sh)/;
  return listing.split('\n').filter((line) => {
    if (!engineLike.test(line)) return false;
    return line.trim().split(/\s+/)[0] !== mine;
  }).map((line) => line.trim());
};

module.exports = { Engine, ProtocolError };
