'use strict';

const fs = require('fs');
const { spawn } = require('child_process');

const { sampler } = require('./sampler');

// Process execution with the §4.2 limits.
//
// The child is spawned detached, so it leads its own process group, and every
// termination targets the GROUP (kill(-pgid)). A submission that forks leaves
// no survivors, and a surviving grandchild cannot hold the grade open past
// wall_ms because the run never waits on the pipes alone.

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
 * Run one process under limits.
 *
 * @returns {Promise<{killedFor: string|null, exitCode: number|null,
 *   signal: string|null, stdout: Buffer, stdoutBytes: number, cpuMs: number,
 *   rssKb: number, wallMs: number, spawnError: string|null}>}
 */
function runProcess(options) {
  const { cmd, args, cwd, env, stdinPath, limits } = options;
  const comparer = options.comparer || null;
  const outputCapBytes = limits.output_kb * 1024;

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
    const handle = pgid ? sampler.register(pgid) : null;

    let exited = false;
    let settled = false;
    let killedFor = null;
    let exitCode = null;
    let exitSignal = null;
    let stdoutEnded = false;
    let stdoutBytes = 0;
    const chunks = [];
    let kept = 0;
    let spawnError = null;

    let wallTimer = null;
    let cpuFallbackTimer = null;
    let drainTimer = null;
    let unlisten = null;

    const stop = (reason) => {
      if (killedFor !== null || exited) return;
      killedFor = reason;
      killGroup(pgid);
    };

    const cleanup = () => {
      if (wallTimer !== null) clearTimeout(wallTimer);
      if (cpuFallbackTimer !== null) clearTimeout(cpuFallbackTimer);
      if (drainTimer !== null) clearTimeout(drainTimer);
      if (unlisten !== null) unlisten();
      if (handle !== null) sampler.unregister(handle);
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      killGroup(pgid); // reap anything the submission forked
      const wallMs = Number((process.hrtime.bigint() - started) / 1000000n);
      let stdout = Buffer.concat(chunks, kept);
      if (killedFor === 'stdout' && stdout.length > outputCapBytes) {
        // §4.3: captured stdout is truncated to exactly output_kb * 1024 bytes.
        stdout = stdout.subarray(0, outputCapBytes);
      }
      // With a streaming comparer the bytes were never retained; the match is
      // whatever the comparer concluded. Output that overflowed is not
      // compared at all (§4.3), so the comparer is simply abandoned.
      let streamMatched = null;
      if (comparer !== null) {
        if (killedFor === 'stdout') comparer.abandon();
        else streamMatched = comparer.finish();
      }
      resolve({
        streamMatched,
        killedFor,
        exitCode: killedFor !== null ? null : exitCode,
        signal: killedFor !== null ? 'SIGKILL' : exitSignal,
        stdout,
        stdoutBytes,
        cpuMs: handle ? handle.cpuMs : 0,
        rssKb: handle ? handle.rssKb : 0,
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
        // Streamed straight through the comparator: nothing is retained, so a
        // large output_kb costs a window rather than a copy of the output.
        if (stdoutBytes <= outputCapBytes) comparer.feed(chunk);
      } else if (kept <= outputCapBytes) {
        // Keep one byte past the cap so "exceeds" can be distinguished from
        // "exactly at the limit", then stop growing the buffer.
        chunks.push(chunk);
        kept += chunk.length;
      }
      if (stdoutBytes > outputCapBytes) stop('stdout');
    });
    child.stdout.on('error', () => {});
    child.stdout.on('end', () => {
      stdoutEnded = true;
      if (exited) finish();
    });

    // --- stderr (drained, never inspected for a verdict) -------------------
    child.stderr.on('data', () => {});
    child.stderr.on('error', () => {});

    // --- limits -----------------------------------------------------------
    wallTimer = setTimeout(() => stop('wall'), limits.wall_ms);

    // On Darwin a sandbox may deny process enumeration for a brief period
    // while the stdlib libproc sampler starts.  CPU budget is never allowed to
    // become unenforceable just because that first observation is delayed.
    // Once any observation succeeds, the normal CPU accounting below is the
    // authority; this deadline only covers the no-observation failure mode.
    if (process.platform === 'darwin') {
      cpuFallbackTimer = setTimeout(() => {
        if (!exited && killedFor === null && handle !== null && !handle.hasSample) stop('cpu');
      }, limits.cpu_ms);
    }

    if (handle !== null) {
      unlisten = sampler.onTick(() => {
        if (exited || killedFor !== null) return;
        // MLE outranks TLE (§4.3), so memory is checked first.
        if (handle.rssKb > limits.memory_kb) stop('rss');
        else if (handle.cpuMs > limits.cpu_ms) stop('cpu');
      });
    }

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
