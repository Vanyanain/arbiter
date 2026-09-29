'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { mutants } = require('../mutants');

// Mutation check under strict instance scoring.
//
//   node evaluation/runner/check-mutants-strict.js [--count 40] [--seed N]
//
// Each mutant is materialised as a patched copy of the oracle and scored against
// one shared instance baseline, so sixteen mutants cost sixteen sweeps rather
// than forty-eight. Under strict scoring a mutant does not lose a fraction of one
// area's weight: it fails every dense instance that touches the rule it broke,
// which is most of them. A mutant that still scores highly here is a verifier
// defect, not a mutant defect.

const REPO = path.resolve(__dirname, '..', '..');

function parseArgs(argv) {
  const options = { count: 40, seed: 20260929 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--count') options.count = Number(argv[++i]);
    else if (argv[i] === '--seed') options.seed = Number(argv[++i]);
    else throw new Error('unknown argument: ' + argv[i]);
  }
  return options;
}

function applyPatch(root, patch, id) {
  const file = path.join(root, patch.file);
  const before = fs.readFileSync(file, 'utf8');
  const count = before.split(patch.find).length - 1;
  if (count !== 1) {
    throw new Error(id + ': anchor in ' + patch.file + ' matched ' + count +
      ', expected exactly 1 -- the oracle changed and this mutant is disarmed');
  }
  fs.writeFileSync(file, before.replace(patch.find, patch.replace));
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'arbiter-mutants-strict-'));
  const archive = path.join(REPO, 'evaluation', 'proof-of-work', 'mutants');
  fs.mkdirSync(archive, { recursive: true });

  const args = ['evaluation/runner/strict.js', '--count', String(options.count),
    '--seed', String(options.seed), '--json', path.join(archive, 'strict.json')];
  for (const mutant of mutants) {
    const root = path.join(work, mutant.id);
    fs.cpSync(path.join(REPO, 'reference'), root, { recursive: true });
    for (const patch of mutant.patches) applyPatch(root, patch, mutant.id);
    args.push('--solution', root);
  }
  process.stderr.write('materialised ' + mutants.length + ' mutants; sweeping ' +
    options.count + ' instances each\n');

  const run = spawnSync('node', args, { cwd: REPO, encoding: 'utf8', timeout: 7200000 });
  process.stdout.write(run.stdout || '');
  if (run.stderr) process.stderr.write(run.stderr);

  let report = null;
  try {
    report = JSON.parse(fs.readFileSync(path.join(archive, 'strict.json'), 'utf8'));
  } catch (err) {
    throw new Error('the strict runner produced no result');
  }

  const byPath = new Map(report.results.map((r) => [path.basename(r.solution), r]));
  const rows = mutants.map((mutant) => {
    const result = byPath.get(mutant.id);
    return {
      id: mutant.id,
      score: result === undefined ? null : Number(result.score),
      failed: result === undefined ? null : result.scored - result.passed,
      scored: result === undefined ? null : result.scored,
    };
  });

  const width = Math.max(...rows.map((r) => r.id.length));
  const lines = ['', '  mutants under strict instance scoring', '',
    '  ' + 'mutant'.padEnd(width) + '   strict score   instances failed   killed'];
  lines.push('  ' + '-'.repeat(width + 44));
  let survivors = 0;
  for (const row of rows) {
    // A mutant is killed when it fails at least one instance: strict scoring has
    // no partial credit, so a single failed instance is a real difference in the
    // bytes the engine produces.
    const killed = row.failed !== null && row.failed > 0;
    if (!killed) survivors += 1;
    lines.push('  ' + row.id.padEnd(width) +
      String(row.score === null ? 'error' : row.score.toFixed(2) + '%').padStart(15) +
      String(row.failed === null ? '-' : row.failed + ' / ' + row.scored).padStart(19) +
      '   ' + (killed ? 'yes' : 'NO'));
  }
  lines.push('');
  const worst = rows.filter((r) => r.score !== null).sort((a, b) => b.score - a.score)[0];
  if (worst) lines.push('  highest-scoring mutant: ' + worst.id + ' at ' + worst.score.toFixed(2) + '%');
  lines.push(survivors === 0
    ? '  all ' + rows.length + ' mutants killed under strict scoring'
    : '  ' + survivors + ' of ' + rows.length + ' mutants survived');
  process.stdout.write(lines.join('\n') + '\n');

  fs.writeFileSync(path.join(archive, 'strict-summary.txt'), lines.join('\n') + '\n');
  fs.rmSync(work, { recursive: true, force: true });
  return survivors === 0 ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (err) {
  process.stderr.write('check-mutants-strict: ' + ((err && err.stack) || String(err)) + '\n');
  process.exitCode = 2;
}
