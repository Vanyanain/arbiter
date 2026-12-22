'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { mutants } = require('../mutants');

// Mutation check.
//
//   node evaluation/runner/check-mutants.js [--only <id>] [--keep]
//
// Applies each mutant as a patch to a scratch copy of the reference, runs the
// full verifier against it, and asserts that the score fell below the
// threshold the mutant declares AND that every check the mutant names as a
// killer actually flipped. Per-mutant output is archived under
// evaluation/proof-of-work/mutants/.
//
// A surviving mutant is a verifier defect, not a mutant defect: the fixture or
// the check that should have caught it is missing, and that is what gets
// fixed.

const REPO = path.resolve(__dirname, '..', '..');
const ARCHIVE = path.join(REPO, 'evaluation', 'proof-of-work', 'mutants');
const RUN_TIMEOUT_MS = 900000;

function parseArgs(argv) {
  const options = { only: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--only') options.only = argv[++i];
    else if (argv[i] === '--keep') options.keep = true;
    else throw new Error('unknown argument: ' + argv[i]);
  }
  return options;
}

/** Apply one patch, insisting the anchor matches exactly once. */
function applyPatch(root, patch, mutantId) {
  const file = path.join(root, patch.file);
  const before = fs.readFileSync(file, 'utf8');
  const occurrences = before.split(patch.find).length - 1;
  if (occurrences !== 1) {
    throw new Error(mutantId + ': anchor in ' + patch.file + ' matched ' + occurrences +
      ' times, expected exactly 1 -- the reference changed and this mutant is disarmed');
  }
  fs.writeFileSync(file, before.replace(patch.find, patch.replace));
}

/** Run the full verifier against a solution directory. */
function score(solutionDir, jsonPath) {
  const result = spawnSync('node', [
    path.join(REPO, 'evaluation', 'runner', 'score.js'),
    '--solution', solutionDir,
    '--json', jsonPath,
  ], { cwd: REPO, encoding: 'utf8', timeout: RUN_TIMEOUT_MS });

  let report = null;
  try {
    report = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  } catch (err) {
    report = null;
  }
  return { stdout: result.stdout || '', stderr: result.stderr || '', status: result.status, report };
}

function pad(text, width) {
  return String(text).padEnd(width);
}

function padLeft(text, width) {
  return String(text).padStart(width);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const selected = options.only === null ? mutants : mutants.filter((m) => m.id === options.only);
  if (selected.length === 0) throw new Error('no mutant matched ' + options.only);

  // A mutant missing a field would otherwise fail deep inside the run, after
  // minutes of work, with a stack trace instead of a sentence.
  const ids = new Set();
  for (const mutant of mutants) {
    for (const field of ['id', 'title', 'rationale', 'fixture', 'maxScore', 'kills', 'patches']) {
      if (mutant[field] === undefined) {
        throw new Error('mutant ' + (mutant.id || '<unnamed>') + ' is missing ' + field);
      }
    }
    if (ids.has(mutant.id)) throw new Error('duplicate mutant id ' + mutant.id);
    ids.add(mutant.id);
    if (mutant.kills.length === 0) throw new Error(mutant.id + ' declares no killing checks');
    if (mutant.patches.length === 0) throw new Error(mutant.id + ' declares no patches');
  }

  // Only a FULL sweep may clear the archive. Under --only this used to wipe
  // every other mutant's run file, so re-checking one mutant destroyed the
  // evidence for the other fifteen -- and left a summary table asserting
  // sixteen results with one file behind it.
  if (options.only === null) {
    fs.rmSync(ARCHIVE, { recursive: true, force: true });
  }
  fs.mkdirSync(ARCHIVE, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'arbiter-mutants-'));

  // --- baseline -----------------------------------------------------------
  process.stderr.write('baseline: grading the unmutated reference\n');
  const baseline = score(path.join(REPO, 'reference'), path.join(ARCHIVE, 'baseline.json'));
  fs.writeFileSync(path.join(ARCHIVE, 'baseline.txt'), baseline.stdout);
  if (baseline.report === null) throw new Error('the baseline run produced no report');
  const before = baseline.report.score;
  const baselineClean = before === '100.00';
  if (!baselineClean) {
    process.stderr.write('baseline scored ' + before + ', not 100.00\n');
  }

  // --- mutants ------------------------------------------------------------
  const rows = [];
  for (const mutant of selected) {
    process.stderr.write('mutant: ' + mutant.id + '\n');
    const root = path.join(work, mutant.id);
    fs.cpSync(path.join(REPO, 'reference'), root, { recursive: true });
    for (const patch of mutant.patches) applyPatch(root, patch, mutant.id);

    const jsonPath = path.join(ARCHIVE, mutant.id + '.json');
    const run = score(root, jsonPath);

    const failed = new Set((run.report ? run.report.failures : []).map((f) => f.id));
    const after = run.report === null ? null : run.report.score;
    const missed = mutant.kills.filter((id) => !failed.has(id));
    const belowThreshold = after !== null && Number(after) < mutant.maxScore;
    const killed = belowThreshold && missed.length === 0;

    fs.writeFileSync(path.join(ARCHIVE, mutant.id + '.txt'), [
      '# ' + mutant.id,
      '# ' + mutant.title,
      '#',
      '# why a competent engineer writes it: ' + mutant.rationale,
      '# fixture that distinguishes it:      ' + mutant.fixture,
      ...(mutant.revised ? ['#', '# revised after first run: ' + mutant.revised] : []),
      '#',
      '# patch:',
      ...mutant.patches.flatMap((p) => [
        '#   ' + p.file,
        '#   - ' + p.find.split('\n').join('\n#     '),
        '#   + ' + p.replace.split('\n').join('\n#     '),
      ]),
      '#',
      '# score before: ' + before,
      '# score after:  ' + String(after),
      '# threshold:    below ' + mutant.maxScore.toFixed(2),
      '# killed:       ' + (killed ? 'yes' : 'NO -- THE MUTANT SURVIVED'),
      '',
      run.stdout,
    ].join('\n'));

    rows.push({
      mutant, after, killed, belowThreshold, missed,
      flipped: mutant.kills.filter((id) => failed.has(id)),
      totalFlipped: failed.size,
    });
  }

  if (!options.keep) fs.rmSync(work, { recursive: true, force: true });

  // --- report --------------------------------------------------------------
  const width = Math.max(...rows.map((r) => r.mutant.id.length));
  const lines = ['', '  ' + pad('mutant', width) + padLeft('before', 9) + padLeft('after', 8) +
    padLeft('threshold', 12) + padLeft('flipped', 9) + '  killed'];
  lines.push('  ' + '-'.repeat(width + 46));
  for (const row of rows) {
    lines.push('  ' + pad(row.mutant.id, width) + padLeft(before, 9) +
      padLeft(row.after === null ? 'error' : row.after, 8) +
      padLeft('< ' + row.mutant.maxScore.toFixed(2), 12) +
      padLeft(row.totalFlipped, 9) + '  ' + (row.killed ? 'yes' : 'NO'));
  }
  lines.push('');

  const survivors = rows.filter((r) => !r.killed);
  for (const row of survivors) {
    lines.push('SURVIVED: ' + row.mutant.id);
    if (!row.belowThreshold) {
      lines.push('  score ' + row.after + ' did not fall below ' + row.mutant.maxScore.toFixed(2));
    }
    for (const id of row.missed) lines.push('  declared killer did not flip: ' + id);
    lines.push('  a surviving mutant is a verifier defect: the fixture or check that should');
    lines.push('  have caught it is missing.');
    lines.push('');
  }

  lines.push(survivors.length === 0 && baselineClean
    ? 'all ' + rows.length + ' mutants killed; the reference scores ' + before
    : survivors.length + ' of ' + rows.length + ' mutants survived');
  process.stdout.write(lines.join('\n') + '\n');
  process.stderr.write('archived to evaluation/proof-of-work/mutants/\n');

  return survivors.length === 0 && baselineClean ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (err) {
  process.stderr.write('check-mutants: ' + (err && err.stack ? err.stack : String(err)) + '\n');
  process.exitCode = 2;
}
