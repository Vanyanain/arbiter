'use strict';

const { spawn } = require('child_process');

const { sampler } = require('./sampler');
const { killGroup } = require('./runner');

// Interactive subtasks (§4.7).
//
//   submission stdout -> interactor stdin
//   interactor stdout -> submission stdin
//
// wall_ms is the INACTIVITY budget here: "when neither process writes a byte
// for wall_ms, the verdict is TLE with reason wall, attributed to the
// submission". A hard ceiling of IDLE_CEILING_FACTOR * wall_ms bounds a pair
// that chatters forever without ever going idle (DECISIONS.md D20).
const IDLE_CEILING_FACTOR = 10;

// How long to wait for the interactor to finish after the submission has gone.
const INTERACTOR_GRACE_MS = 1000;

function runInteractive(options) {
  const {
    submission, interactor, env, limits,
  } = options;
  const outputCapBytes = limits.output_kb * 1024;

  return new Promise((resolve) => {
    const started = process.hrtime.bigint();

    let sub;
    let ix;
    try {
      sub = spawn(submission.cmd, submission.args, {
        cwd: submission.cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
      });
      ix = spawn(interactor.cmd, interactor.args, {
        cwd: interactor.cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      if (sub) killGroup(sub.pid);
      resolve({
        killedFor: null, exitCode: null, signal: null, stdoutBytes: 0,
        cpuMs: 0, rssKb: 0, wallMs: 0, interactorFirst: false,
        interactorCode: null, interactorSignal: null, spawnError: String(err && err.message),
      });
      return;
    }

    const subPgid = sub.pid;
    const ixPgid = ix.pid;
    const handle = subPgid ? sampler.register(subPgid) : null;

    let settled = false;
    let killedFor = null;
    let subExited = false;
    let ixExited = false;
    let subCode = null;
    let subSignal = null;
    let ixCode = null;
    let ixSignal = null;
    let interactorFirst = false;
    let stdoutBytes = 0;

    let idleTimer = null;
    let ceilingTimer = null;
    let graceTimer = null;
    let unlisten = null;

    const stopSubmission = (reason) => {
      if (killedFor !== null || subExited) return;
      killedFor = reason;
      killGroup(subPgid);
    };

    const armIdle = () => {
      if (idleTimer !== null) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        // A deadlock is never charged to the interactor (§4.7).
        stopSubmission('wall');
        killGroup(ixPgid);
        finish();
      }, limits.wall_ms);
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      if (idleTimer !== null) clearTimeout(idleTimer);
      if (ceilingTimer !== null) clearTimeout(ceilingTimer);
      if (graceTimer !== null) clearTimeout(graceTimer);
      if (unlisten !== null) unlisten();
      if (handle !== null) sampler.unregister(handle);
      killGroup(subPgid);
      killGroup(ixPgid);
      resolve({
        killedFor,
        exitCode: killedFor !== null ? null : subCode,
        signal: killedFor !== null ? 'SIGKILL' : subSignal,
        stdoutBytes,
        cpuMs: handle ? handle.cpuMs : 0,
        rssKb: handle ? handle.rssKb : 0,
        wallMs: Number((process.hrtime.bigint() - started) / 1000000n),
        interactorFirst,
        interactorCode: ixCode,
        interactorSignal: ixSignal,
        spawnError: null,
      });
    };

    const pipe = (from, to) => {
      from.on('data', (chunk) => {
        armIdle();
        try {
          to.write(chunk);
        } catch (err) { /* the peer is gone */ }
      });
      from.on('error', () => {});
      to.on('error', () => {});
    };

    sub.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > outputCapBytes) {
        stopSubmission('stdout');
        killGroup(ixPgid);
      }
    });
    pipe(sub.stdout, ix.stdin);
    pipe(ix.stdout, sub.stdin);

    sub.stderr.on('data', () => {});
    ix.stderr.on('data', () => {});
    sub.stderr.on('error', () => {});
    ix.stderr.on('error', () => {});

    sub.on('error', () => {
      subExited = true;
      finish();
    });
    ix.on('error', () => {
      ixExited = true;
      finish();
    });

    // §4.2 limits still apply to the submission; the interactor is never limited.
    if (handle !== null) {
      unlisten = sampler.onTick(() => {
        if (subExited || killedFor !== null) return;
        if (handle.rssKb > limits.memory_kb) {
          stopSubmission('rss');
          killGroup(ixPgid);
        } else if (handle.cpuMs > limits.cpu_ms) {
          stopSubmission('cpu');
          killGroup(ixPgid);
        }
      });
    }

    armIdle();
    ceilingTimer = setTimeout(() => {
      stopSubmission('wall');
      killGroup(ixPgid);
      finish();
    }, limits.wall_ms * IDLE_CEILING_FACTOR);

    sub.on('exit', (code, signal) => {
      subExited = true;
      subCode = code;
      subSignal = signal;
      killGroup(subPgid);
      try {
        ix.stdin.end();
      } catch (err) { /* already closed */ }
      if (ixExited) {
        finish();
      } else {
        // Give the interactor a bounded chance to render its verdict.
        graceTimer = setTimeout(() => {
          killGroup(ixPgid);
          finish();
        }, INTERACTOR_GRACE_MS);
      }
    });

    ix.on('exit', (code, signal) => {
      ixExited = true;
      ixCode = code;
      ixSignal = signal;
      if (!subExited) {
        // "When the interactor exits first, the submission is killed and the
        // interactor's verdict stands." The submission is not charged a verdict
        // for that kill, so killedFor stays null.
        interactorFirst = true;
        killGroup(subPgid);
      }
      killGroup(ixPgid);
      finish();
    });
  });
}

module.exports = { runInteractive };
