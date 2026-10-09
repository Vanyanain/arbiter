'use strict';

const { spawn } = require('child_process');

const { killGroup } = require('./runner');

// Interactive subtasks.
//
//   submission stdout -> interactor stdin
//   interactor stdout -> submission stdin
//
// A deadlocked pair would otherwise hold a grade open for ever, so there is a
// fixed guard: if neither process writes a byte for DEADLOCK_GUARD_MS, or the
// pair chatters for CHATTER_GUARD_MS without finishing, both are killed and the
// submission is judged on whatever it produced. The guard is a safety net, not
// a budget -- it is the same for every test, it is not declared anywhere, and
// breaching it is not reported as anything in particular.
const DEADLOCK_GUARD_MS = 10000;
const CHATTER_GUARD_MS = 100000;

// How long to wait for the interactor to finish after the submission has gone.
const INTERACTOR_GRACE_MS = 1000;

function runInteractive(options) {
  const {
    submission, interactor, env,
  } = options;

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

    let settled = false;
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

    const stopSubmission = () => {
      if (subExited) return;
      killGroup(subPgid);
    };

    const armIdle = () => {
      if (idleTimer !== null) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        stopSubmission();
        killGroup(ixPgid);
        finish();
      }, DEADLOCK_GUARD_MS);
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      if (idleTimer !== null) clearTimeout(idleTimer);
      if (ceilingTimer !== null) clearTimeout(ceilingTimer);
      if (graceTimer !== null) clearTimeout(graceTimer);
      killGroup(subPgid);
      killGroup(ixPgid);
      resolve({
        killedFor: null,
        exitCode: subCode,
        signal: subSignal,
        stdoutBytes,
        cpuMs: 0,
        rssKb: 0,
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

    armIdle();
    ceilingTimer = setTimeout(() => {
      stopSubmission();
      killGroup(ixPgid);
      finish();
    }, CHATTER_GUARD_MS);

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
        // When the interactor exits first, the submission is killed and the
        // interactor's verdict stands.
        interactorFirst = true;
        killGroup(subPgid);
      }
      killGroup(ixPgid);
      finish();
    });
  });
}

module.exports = { runInteractive };
