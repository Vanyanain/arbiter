'use strict';

const fs = require('fs');
const { spawn } = require('child_process');

// Process execution.
//
// The child is spawned detached, so it leads its own process group, and the
// group is reaped once the child exits. A submission that forks therefore
// leaves no survivors holding stdout open.
//
// Nothing here bounds what a submission may consume: it runs until it exits,
// writes as much as it likes, and the bytes are kept. The manifest carries a
// `limits` block and this runner does not read it.

// Upper bound on how long we wait for stdout to reach EOF after the child has
// exited. Reached only when something outside the process group still holds the
// write end; a well-behaved run hits EOF in well under a millisecond.
const DRAIN_CAP_MS = 250;

function killGroup(pgid) {
  if (!pgid) return;
  try {
    process.kill(-pgid, 'SIGKILL');
  } catch (err) {
    // ESRCH: the group is already gone.
  }
}

/**
 * Run one process to completion.
 *
 * @returns {Promise<{killedFor: null, exitCode: number|null,
 *   signal: string|null, stdout: Buffer, stdoutBytes: number, cpuMs: number,
 *   rssKb: number, wallMs: number, spawnError: string|null}>}
 */
function runProcess(options) {
  const { cmd, args, cwd, env, stdinPath } = options;
  const comparer = options.comparer || null;

  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    let child;
    try {
      child = spawn(cmd, args, { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      resolve(failure(String(err && err.message)));
      return;
    }

    const pgid = child.pid;

    let exited = false;
    let settled = false;
    let exitCode = null;
    let exitSignal = null;
    let stdoutEnded = false;
    let stdoutBytes = 0;
    const chunks = [];
    let kept = 0;
    let spawnError = null;

    let drainTimer = null;

    const cleanup = () => {
      if (drainTimer !== null) clearTimeout(drainTimer);
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      killGroup(pgid); // reap anything the submission forked
      const wallMs = Number((process.hrtime.bigint() - started) / 1000000n);
      const stdout = Buffer.concat(chunks, kept);
      const streamMatched = comparer !== null ? comparer.finish() : null;
      resolve({
        streamMatched,
        killedFor: null,
        exitCode,
        signal: exitSignal,
        stdout,
        stdoutBytes,
        cpuMs: 0,
        rssKb: 0,
        wallMs,
        spawnError,
      });
    };

    function failure(message) {
      return {
        killedFor: null,
        exitCode: null,
        signal: null,
        stdout: Buffer.alloc(0),
        stdoutBytes: 0,
        cpuMs: 0,
        rssKb: 0,
        wallMs: 0,
        spawnError: message,
      };
    }

    child.on('error', (err) => {
      spawnError = String(err && err.message);
      exited = true;
      finish();
    });

    // --- stdin ------------------------------------------------------------
    if (stdinPath !== null && stdinPath !== undefined) {
      const input = fs.createReadStream(stdinPath);
      input.on('error', () => child.stdin.end());
      child.stdin.on('error', () => input.destroy());
      input.pipe(child.stdin);
    } else {
      child.stdin.end();
    }

    // --- stdout -----------------------------------------------------------
    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length;
      if (comparer !== null) {
        // Streamed straight through the comparator: nothing is retained.
        comparer.feed(chunk);
      } else {
        chunks.push(chunk);
        kept += chunk.length;
      }
    });
    child.stdout.on('error', () => {});
    child.stdout.on('end', () => {
      stdoutEnded = true;
      if (exited) finish();
    });

    // --- stderr (drained, never inspected for a verdict) -------------------
    child.stderr.on('data', () => {});
    child.stderr.on('error', () => {});

    child.on('exit', (code, signal) => {
      exited = true;
      exitCode = code;
      exitSignal = signal;
      // Kill the group now: survivors would otherwise hold stdout open.
      killGroup(pgid);
      if (stdoutEnded) {
        finish();
      } else {
        drainTimer = setTimeout(finish, DRAIN_CAP_MS);
      }
    });
  });
}

module.exports = { runProcess, killGroup };
