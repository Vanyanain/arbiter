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
    const child = spawn('bash', [path.join(repo, 'app-setup', 'start.sh')], {
      cwd: repo,
      env: Object.assign({}, process.env, { ARBITER_SOLUTION_DIR: solutionDir }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return new Engine(child, label || solutionDir);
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

  /**
   * Send one request and wait for one response line.
   * Rejects on timeout or if the solution dies; the caller then discards this
   * engine so a wedged solution cannot cascade into the next check.
   */
  send(request, timeoutMs) {
    if (this.dead) return Promise.reject(new ProtocolError('the solution is no longer running'));
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject };
      const timer = setTimeout(() => {
        const at = this.waiting.indexOf(entry);
        if (at >= 0) this.waiting.splice(at, 1);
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
      this.waiting.push(entry);
      try {
        this.child.stdin.write(JSON.stringify(request) + '\n');
      } catch (err) {
        entry.reject(new ProtocolError('could not write to the solution'));
      }
    });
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
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject };
      const timer = setTimeout(() => {
        const at = this.waiting.indexOf(entry);
        if (at >= 0) this.waiting.splice(at, 1);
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
      this.waiting.push(entry);
      this.child.stdin.write(text);
    });
  }

  kill() {
    if (this.child.pid && !this.dead) {
      try {
        process.kill(this.child.pid, 'SIGKILL');
      } catch (err) { /* already gone */ }
    }
    this._die();
  }
}

module.exports = { Engine, ProtocolError };
