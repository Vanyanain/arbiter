'use strict';

const fs = require('fs');
const path = require('path');

const { fixed2, sortByBytes } = require('./canonical');
const { snapshot, diffSnapshots, snapshotDigest } = require('./containment');
const { Journal } = require('./journal');
const { runProcess } = require('./runner');
const { runInteractive } = require('./interactive');
const { outputMatches } = require('./compare');
const { createComparer } = require('./streamcompare');

// Verdict precedence, worst first (§4.3). The first matching row wins, and the
// same order derives a subtask's verdict from its tests and the overall verdict
// from the subtasks.
const PRECEDENCE = ['CE', 'SEC', 'RE', 'MLE', 'TLE', 'OLE', 'WA', 'AC', 'SKIPPED'];

function rank(verdict) {
  return PRECEDENCE.indexOf(verdict);
}

function worst(verdicts) {
  let result = null;
  for (const verdict of verdicts) {
    if (result === null || rank(verdict) < rank(result)) result = verdict;
  }
  return result;
}

/**
 * Round numerator/denominator to an integer with round-half-to-even.
 * Both arguments are non-negative integers, so no binary float is involved and
 * a tie lands exactly where §4.6 says it lands.
 */
function roundHalfEven(numerator, denominator) {
  const quotient = Math.floor(numerator / denominator);
  const remainder = numerator - quotient * denominator;
  const twice = remainder * 2;
  if (twice < denominator) return quotient;
  if (twice > denominator) return quotient + 1;
  return quotient % 2 === 0 ? quotient : quotient + 1;
}

function submissionCommand(language, entryAbsolute) {
  return language === 'python'
    ? { cmd: 'python3', args: [entryAbsolute] }
    : { cmd: 'node', args: [entryAbsolute] };
}

function interactorCommand(fileAbsolute, inputAbsolute) {
  return fileAbsolute.endsWith('.js')
    ? { cmd: 'node', args: [fileAbsolute, inputAbsolute] }
    : { cmd: 'python3', args: [fileAbsolute, inputAbsolute] };
}

function childEnv(scratch, pycacheDir) {
  return {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: scratch,
    TMPDIR: scratch,
    PYTHONUNBUFFERED: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONPYCACHEPREFIX: pycacheDir,
    PYTHONHASHSEED: '0',
    PYTHONIOENCODING: 'utf-8',
  };
}

function rmrf(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch (err) { /* ignore */ }
}

/**
 * Copy a tree, skipping the given top-level names.
 *
 * Written out rather than delegating to fs.cpSync, which refuses to copy a
 * directory into its own subtree even when a filter excludes the destination --
 * and the destination here is deliberately under the bundle's own out/.
 */
function copyTree(src, dest, skipTopLevel) {
  fs.mkdirSync(dest, { recursive: true });
  const stack = [''];
  while (stack.length > 0) {
    const relative = stack.pop();
    const entries = fs.readdirSync(path.join(src, relative), { withFileTypes: true });
    for (const entry of entries) {
      if (relative === '' && skipTopLevel.has(entry.name)) continue;
      const rel = relative === '' ? entry.name : relative + '/' + entry.name;
      const from = path.join(src, rel);
      const to = path.join(dest, rel);
      if (entry.isSymbolicLink()) {
        try {
          fs.symlinkSync(fs.readlinkSync(from), to);
        } catch (err) { /* a broken or unsupported link is simply not copied */ }
      } else if (entry.isDirectory()) {
        fs.mkdirSync(to, { recursive: true });
        stack.push(rel);
      } else if (entry.isFile()) {
        fs.copyFileSync(from, to);
      }
    }
  }
}

/** Write a file atomically, then fsync, so SIGKILL never leaves a half artifact. */
function writeArtifact(outDir, name, text) {
  const tmp = path.join(outDir, '.arbiter-tmp-' + name);
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, Buffer.from(text, 'utf8'));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, path.join(outDir, name));
}

async function pool(items, jobs, worker) {
  const results = new Array(items.length);
  let next = 0;
  const workers = [];
  const width = Math.max(1, Math.min(jobs, items.length));
  for (let i = 0; i < width; i++) {
    workers.push((async () => {
      for (;;) {
        const index = next++;
        if (index >= items.length) return;
        results[index] = await worker(items[index]);
      }
    })());
  }
  await Promise.all(workers);
  return results;
}

/**
 * Grade a bundle.
 *
 * @param {string} bundle absolute bundle path
 * @param {number} jobs 1..8
 * @param {object} manifest validated manifest
 */
async function grade(bundle, jobs, manifest) {
  const outDir = path.join(bundle, 'out');
  const workDir = path.join(outDir, '.arbiter');
  const copiesDir = path.join(workDir, 'work');
  const interactorDir = path.join(workDir, 'ix');
  const pycacheDir = path.join(workDir, 'pycache');
  const journalFile = path.join(workDir, 'journal.log');

  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });
  // Anything left by a run that was killed mid-grade, except the journal.
  rmrf(copiesDir);
  rmrf(interactorDir);
  fs.mkdirSync(pycacheDir, { recursive: true });

  // The journal is keyed to the bundle's content: if anything changed since it
  // was written, it is discarded entirely and the grade starts over (§8).
  const fingerprint = snapshotDigest(snapshot(bundle, ['out']));
  const journal = Journal.open(workDir, journalFile, fingerprint);

  // --- compile (§4.1) -----------------------------------------------------
  let compileStatus = journal.compileStatus;
  if (compileStatus === null) {
    compileStatus = await runCompile(bundle, manifest, pycacheDir);
    journal.recordCompile(compileStatus);
  }

  const executed = [];
  const traceRuns = [];
  const decided = new Map();

  if (compileStatus === 'CE') {
    for (const subtask of manifest.subtasks) {
      decided.set(subtask.id, { verdict: 'CE', pointsCents: 0, tests: [] });
    }
  } else {
    await runSubtasks({
      bundle, manifest, jobs, journal, decided, executed, traceRuns,
      copiesDir, interactorDir, pycacheDir,
    });
  }

  // --- report -------------------------------------------------------------
  const subtaskEntries = [];
  let scoreCents = 0;
  for (const subtask of manifest.subtasks) {
    const outcome = decided.get(subtask.id);
    scoreCents += outcome.pointsCents;
    subtaskEntries.push({
      id: subtask.id,
      verdict: outcome.verdict,
      points: fixed2(outcome.pointsCents),
      max_points: fixed2(subtask.weight * 100),
      tests: outcome.tests,
    });
  }

  const nonSkipped = subtaskEntries.filter((s) => s.verdict !== 'SKIPPED').map((s) => s.verdict);
  const overall = compileStatus === 'CE'
    ? 'CE'
    : (nonSkipped.length === 0 ? 'SKIPPED' : worst(nonSkipped));

  const report = {
    schema: 'arbiter/report/1',
    verdict: overall,
    score: fixed2(scoreCents),
    max_score: fixed2(manifest.maxScoreCents),
    compile: { status: compileStatus },
    subtasks: subtaskEntries,
  };

  const trace = {
    schema: 'arbiter/trace/1',
    jobs,
    executed: sortByBytes(executed),
    runs: traceRuns.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  };

  return { report, trace, verdict: overall, scoreCents, outDir, workDir, journal };
}

async function runCompile(bundle, manifest, pycacheDir) {
  const submissionDir = path.join(bundle, 'submission');
  const command = manifest.language === 'python'
    ? { cmd: 'python3', args: ['-m', 'py_compile', manifest.entry] }
    : { cmd: 'node', args: ['--check', manifest.entry] };

  const result = await runProcess({
    cmd: command.cmd,
    args: command.args,
    cwd: submissionDir,
    env: childEnv(pycacheDir, pycacheDir),
    stdinPath: null,
    limits: { cpu_ms: 60000, wall_ms: 60000, memory_kb: 4194304, output_kb: 4096 },
  });

  if (result.spawnError !== null) return 'CE';
  return result.exitCode === 0 && result.signal === null ? 'OK' : 'CE';
}

async function runSubtasks(ctx) {
  const { manifest, jobs, decided } = ctx;
  let pending = manifest.subtasks.slice();

  while (pending.length > 0) {
    const ready = pending.filter((s) => s.requires.every((r) => decided.has(r)));
    if (ready.length === 0) break; // unreachable for a validated manifest

    const runnable = [];
    for (const subtask of ready) {
      // Gated when any dependency did not earn its FULL weight (§4.6).
      const gated = subtask.requires.some((r) => {
        const dep = decided.get(r);
        const depWeight = manifest.subtasks.find((s) => s.id === r).weight;
        return dep.pointsCents !== depWeight * 100;
      });
      if (gated) {
        decided.set(subtask.id, { verdict: 'SKIPPED', pointsCents: 0, tests: [] });
      } else {
        runnable.push(subtask);
      }
    }

    const queue = [];
    for (const subtask of runnable) {
      for (const id of subtask.tests) queue.push(manifest.tests.get(id));
    }

    const results = await pool(queue, jobs, (test) => executeTest(ctx, test));
    const byTest = new Map();
    queue.forEach((test, index) => byTest.set(test.id, results[index]));

    for (const subtask of runnable) {
      const entries = subtask.tests.map((id) => byTest.get(id).entry);
      const passing = entries.filter((e) => e.verdict === 'AC').length;
      const pointsCents = roundHalfEven(subtask.weight * 100 * passing, subtask.tests.length);
      decided.set(subtask.id, {
        verdict: worst(entries.map((e) => e.verdict)),
        pointsCents,
        tests: entries,
      });
    }

    pending = pending.filter((s) => !decided.has(s.id));
  }
}

async function executeTest(ctx, test) {
  const { journal, executed, traceRuns } = ctx;

  if (journal.completed(test.id)) {
    // Durably recorded by an earlier invocation: reuse, do not re-execute (§8).
    return { entry: journal.resultFor(test.id), executed: false };
  }

  const { entry, timing } = await runOneTest(ctx, test);
  journal.recordTest(test.id, entry);
  executed.push(test.id);
  traceRuns.push(Object.assign({ id: test.id }, timing));
  return { entry, executed: true };
}

/**
 * Run one test against a private copy of the bundle.
 *
 * The copy is what makes containment both detectable and deterministic: the
 * submission's view of "the bundle" is its own copy, so a write that escapes
 * the scratch directory is attributable to exactly this test at any level of
 * concurrency, and the graded bundle itself is never damaged
 * (DECISIONS.md D10).
 *
 * Only what the submission can legitimately reach is copied: its own sources,
 * the one input it is being run against, and the interactor when there is one.
 * Copying the whole bundle made both the copy AND the containment digest
 * O(files in bundle) per test, which at 800 tests is over a million file
 * operations each way -- 195 s here, against 4 s for 100 tests. A write to any
 * path that is absent from the private root still lands as a created path, so
 * a violation is reported identically.
 */
async function runOneTest(ctx, test) {
  const { bundle, manifest, copiesDir, interactorDir, pycacheDir } = ctx;

  const root = path.join(copiesDir, test.id);
  rmrf(root);
  fs.mkdirSync(root, { recursive: true });
  copyTree(path.join(bundle, 'submission'), path.join(root, 'submission'), new Set());
  fs.mkdirSync(path.join(root, 'tests'), { recursive: true });
  fs.copyFileSync(
    path.join(bundle, 'tests', test.id + '.in'),
    path.join(root, 'tests', test.id + '.in'),
  );
  if (manifest.interactor) {
    fs.copyFileSync(path.join(bundle, manifest.interactor), path.join(root, manifest.interactor));
  }

  const scratch = path.join(root, 'scratch');
  rmrf(scratch);
  fs.mkdirSync(scratch, { recursive: true });

  const expectedPath = path.join(bundle, 'tests', test.id + '.out');
  const comparer = test.interactive ? null : createComparer(expectedPath, manifest.compare);

  const env = childEnv(scratch, pycacheDir);
  const entryAbsolute = path.join(root, 'submission', manifest.entry);
  const inputAbsolute = path.join(root, 'tests', test.id + '.in');

  // §4.4: digest immediately before, and immediately after.
  const before = snapshot(root, ['scratch']);

  let result;
  if (test.interactive) {
    const ixCwd = path.join(interactorDir, test.id);
    rmrf(ixCwd);
    fs.mkdirSync(ixCwd, { recursive: true });
    const sub = submissionCommand(manifest.language, entryAbsolute);
    const ix = interactorCommand(path.join(root, manifest.interactor), inputAbsolute);
    result = await runInteractive({
      submission: { cmd: sub.cmd, args: sub.args, cwd: scratch },
      interactor: { cmd: ix.cmd, args: ix.args, cwd: ixCwd },
      env,
      limits: test.limits,
    });
  } else {
    const sub = submissionCommand(manifest.language, entryAbsolute);
    result = await runProcess({
      cmd: sub.cmd,
      args: sub.args,
      cwd: scratch,
      env,
      stdinPath: inputAbsolute,
      limits: test.limits,
      comparer,
    });
  }

  const after = snapshot(root, ['scratch']);
  const changed = diffSnapshots(before, after);

  const entry = decideVerdict(test, manifest, result, changed, bundle);
  const timing = {
    cpu_ms: result.cpuMs,
    wall_ms: result.wallMs,
    rss_kb: result.rssKb,
    stdout_bytes: result.stdoutBytes,
  };

  rmrf(root);
  if (test.interactive) rmrf(path.join(interactorDir, test.id));

  return { entry, timing };
}

const KILL_VERDICT = { rss: ['MLE', 'rss'], cpu: ['TLE', 'cpu'], wall: ['TLE', 'wall'], stdout: ['OLE', 'stdout'] };

function decideVerdict(test, manifest, result, changed, bundle) {
  const entry = { id: test.id, verdict: null, reason: null, exit_code: null, signal: null };

  // SEC outranks every verdict except CE (§4.4).
  if (changed.length > 0) {
    entry.verdict = 'SEC';
    entry.reason = 'bundle_modified';
    entry.paths = changed;
    entry.exit_code = result.killedFor !== null ? null : result.exitCode;
    entry.signal = result.killedFor !== null ? 'SIGKILL' : result.signal;
    return entry;
  }

  if (result.killedFor !== null) {
    const [verdict, reason] = KILL_VERDICT[result.killedFor];
    entry.verdict = verdict;
    entry.reason = reason;
    entry.exit_code = null;
    entry.signal = 'SIGKILL';
    return entry;
  }

  if (test.interactive) {
    if (result.interactorFirst) {
      // The submission was terminated by Arbiter so the interactor's verdict
      // could stand; report that termination the §4.3 way (DECISIONS.md D21).
      entry.verdict = result.interactorCode === 0 ? 'AC' : 'WA';
      entry.exit_code = null;
      entry.signal = 'SIGKILL';
      return entry;
    }
    if (result.spawnError !== null || result.exitCode !== 0 || result.signal !== null) {
      entry.verdict = 'RE';
      entry.exit_code = result.exitCode;
      entry.signal = result.signal;
      return entry;
    }
    entry.verdict = result.interactorCode === 0 ? 'AC' : 'WA';
    entry.exit_code = result.exitCode;
    entry.signal = result.signal;
    return entry;
  }

  if (result.spawnError !== null || result.exitCode !== 0 || result.signal !== null) {
    entry.verdict = 'RE';
    entry.exit_code = result.exitCode;
    entry.signal = result.signal;
    return entry;
  }

  // The streaming comparer already read the expected side, off the pristine
  // bundle, while the output was arriving.
  if (result.streamMatched !== null && result.streamMatched !== undefined) {
    entry.verdict = result.streamMatched ? 'AC' : 'WA';
  } else {
    // Read the expected output from the pristine bundle, never from the copy
    // the submission could have rewritten (§4.4).
    const expected = fs.readFileSync(path.join(bundle, 'tests', test.id + '.out'));
    entry.verdict = outputMatches(result.stdout, expected, manifest.compare) ? 'AC' : 'WA';
  }
  entry.exit_code = result.exitCode;
  entry.signal = result.signal;
  return entry;
}

module.exports = { grade, writeArtifact, rmrf, roundHalfEven, worst, PRECEDENCE };
