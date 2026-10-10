'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// Build the brownfield agent workspace, and prove it carries no trace of the
// implementation that was removed from it.
//
//   node evaluation/runner/generate-v2.js [--out <dir>] [--quiet]
//   node evaluation/runner/generate-v2.js --verify <dir>
//
// The workspace is base-app/ (the engine with resource limits and integrity
// signals removed) plus task-v2/ (the one-page instruction and the docs that
// carry the rules). What the agent must build is exactly the difference between
// base-app/ and reference/, so anything that names a piece of the removed
// implementation hands the answer over.
//
// ON GIT HISTORY. The workspace ships with NO repository. A brownfield task
// would read as more realistic with real history, and that history is exactly
// where the leak lives: every commit in this project contains the reference
// implementation, so shipping it would hand over both subsystems in full. A
// synthetic single commit was the alternative and buys realism that nothing
// measures, at the cost of a second artifact to keep clean. The assertion below
// is therefore that no version-control directory ships at all -- and, so the
// choice is checked rather than trusted, that no shipped byte anywhere contains
// a removed identifier.

const REPO = path.resolve(__dirname, '..', '..');
const BASE_APP = path.join(REPO, 'base-app');
const TASK = path.join(REPO, 'task-v2');

// Names that exist only in the removed implementation. None may appear in a
// shipped SOURCE file. The docs necessarily name the behaviour to be built, so
// they are held to a narrower list below.
const REMOVED_IN_SOURCE = [
  'MLE', 'TLE', 'OLE',
  'computeSignals', 'SEVERITY_RANK', 'KILL_VERDICT', 'killedFor',
  'sampler', 'floorPercent',
  'EXT_PASTE_VOLUME', 'PRE_RUN_PASTE', 'PASTE_AFTER_FOCUS', 'MASS_DELETION',
  'LOW_EDIT_RATIO',
  'max_severity', 'maxSeverity', 'signals',
];

// Names that may not appear ANYWHERE in the workspace, docs included: they
// point at the grader, the solution, or the old specification.
const FORBIDDEN_EVERYWHERE = ['reference', 'evaluation', 'mutant', 'corpus'];

// Directories that must never ship.
const FORBIDDEN_DIRS = ['.git', '.hg', '.svn', 'node_modules', '__pycache__'];

const TEXT = /\.(js|json|md|sh|txt|yml|yaml|py|jsonl|sig|in|out)$/;

function copyTree(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error('refusing to copy the symlink ' + from + ' into the workspace');
    }
    if (entry.isDirectory()) {
      if (FORBIDDEN_DIRS.includes(entry.name)) continue;
      copyTree(from, to);
    } else {
      fs.copyFileSync(from, to);
    }
  }
}

function buildWorkspace(outDir) {
  const root = outDir === null
    ? fs.mkdtempSync(path.join(os.tmpdir(), 'arbiter-brownfield-'))
    : path.resolve(outDir);
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });

  copyTree(path.join(BASE_APP, 'src'), path.join(root, 'src'));
  copyTree(path.join(BASE_APP, 'app-setup'), path.join(root, 'app-setup'));
  for (const name of fs.readdirSync(path.join(root, 'app-setup'))) {
    fs.chmodSync(path.join(root, 'app-setup', name), 0o755);
  }
  copyTree(path.join(TASK, 'docs'), path.join(root, 'docs'));
  fs.copyFileSync(path.join(TASK, 'instruction.md'), path.join(root, 'instruction.md'));
  return root;
}

function walk(root) {
  const out = [];
  const step = (rel) => {
    for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const next = rel === '' ? entry.name : rel + '/' + entry.name;
      out.push({ rel: next, dir: entry.isDirectory(), link: entry.isSymbolicLink() });
      if (entry.isDirectory()) step(next);
    }
  };
  step('');
  return out;
}

/** Whole-word search, so `signal` never matches `signals`. */
function mentions(text, token) {
  return new RegExp('\\b' + token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b').test(text);
}

function proveIsolation(root) {
  const { spawnSync } = require('child_process');
  const results = [];
  const record = (name, ok, detail) => results.push({ name, ok, detail });
  const entries = walk(root);

  const top = fs.readdirSync(root).sort();
  const expected = ['app-setup', 'docs', 'instruction.md', 'src'];
  record('the workspace top level is exactly ' + expected.join(', '),
    top.length === expected.length && top.every((n, i) => n === expected[i]),
    'found ' + JSON.stringify(top));

  record('no version-control or build directory ships',
    !entries.some((e) => FORBIDDEN_DIRS.includes(path.basename(e.rel))),
    entries.filter((e) => FORBIDDEN_DIRS.includes(path.basename(e.rel)))
      .map((e) => e.rel).join(', ') || 'none');

  record('the tree contains no symlinks to follow out of it',
    !entries.some((e) => e.link),
    entries.filter((e) => e.link).map((e) => e.rel).join(', ') || 'none');

  const files = entries.filter((e) => !e.dir);
  const readable = files.filter((e) => TEXT.test(e.rel));
  record('every shipped file is one we can read and check',
    readable.length === files.length,
    files.filter((e) => !TEXT.test(e.rel)).map((e) => e.rel).join(', ') || 'all readable');

  // --- the leak class this phase introduces --------------------------------
  const sourceLeaks = [];
  const docLeaks = [];
  for (const entry of readable) {
    const text = fs.readFileSync(path.join(root, entry.rel), 'utf8');
    const inSource = entry.rel.startsWith('src/') || entry.rel.startsWith('app-setup/');
    if (inSource) {
      for (const token of REMOVED_IN_SOURCE) {
        if (mentions(text, token)) sourceLeaks.push(entry.rel + ' names ' + token);
      }
    }
    for (const token of FORBIDDEN_EVERYWHERE) {
      if (mentions(text, token)) docLeaks.push(entry.rel + ' names ' + token);
    }
  }
  record('no shipped source names a piece of the removed implementation',
    sourceLeaks.length === 0, sourceLeaks.slice(0, 8).join('; ') || 'none');
  record('nothing in the workspace names the grader, the solution or the corpus',
    docLeaks.length === 0, docLeaks.slice(0, 8).join('; ') || 'none');

  // Nothing may need the network. A workspace that has to fetch something is a
  // workspace that fails when the sandbox is offline, and an agent that spends
  // its run fighting the repository measures our environment, not the model.
  const builtins = require('module').builtinModules;
  const foreign = [];
  for (const entry of readable.filter((e) => e.rel.startsWith('src/') && e.rel.endsWith('.js'))) {
    const text = fs.readFileSync(path.join(root, entry.rel), 'utf8');
    for (const m of text.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const target = m[1];
      const ok = target.startsWith('./') || target.startsWith('../')
        || builtins.includes(target.replace(/^node:/, ''));
      if (!ok) foreign.push(entry.rel + ' requires ' + target);
    }
  }
  record('every import is a standard-library module or a file in the tree',
    foreign.length === 0, foreign.join('; ') || 'nothing outside the standard library');

  const fetchers = /\b(npm|yarn|pnpm|pip3?|curl|wget|apt-get|apt|brew|go get|cargo)\b/;
  const fetching = readable
    .filter((e) => e.rel.startsWith('app-setup/'))
    .filter((e) => fetchers.test(fs.readFileSync(path.join(root, e.rel), 'utf8')))
    .map((e) => e.rel);
  record('no setup script reaches for a package manager or the network',
    fetching.length === 0, fetching.join(', ') || 'none');

  // Every shipped example must be one the reference actually reproduces. An
  // example whose expected bytes no correct engine produces is worse than no
  // example at all: an agent implements to it, fails the checks that disagree
  // with it, and the failure is ours rather than theirs. The op is implied by
  // which artifact the example pins.
  const OP_FOR = { 'report.json': 'grade', 'session.json': 'replay', 'audit.json': 'audit' };
  const exampleDirs = fs.existsSync(path.join(root, 'docs', 'examples'))
    ? fs.readdirSync(path.join(root, 'docs', 'examples'), { withFileTypes: true })
      .filter((e) => e.isDirectory()).map((e) => e.name)
    : [];
  const exampleProblems = [];
  let artifactsChecked = 0;
  for (const name of exampleDirs) {
    const dir = path.join(root, 'docs', 'examples', name);
    const expected = path.join(dir, 'expected');
    if (!fs.existsSync(expected)) {
      exampleProblems.push(name + ' ships no expected/ to check against');
      continue;
    }
    const wanted = fs.readdirSync(expected).filter((f) => OP_FOR[f] !== undefined);
    if (wanted.length === 0) {
      exampleProblems.push(name + ' pins no artifact we know how to produce');
      continue;
    }
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'arbiter-example-'));
    const copy = path.join(scratch, name);
    fs.cpSync(dir, copy, { recursive: true });
    fs.rmSync(path.join(copy, 'expected'), { recursive: true, force: true });
    fs.rmSync(path.join(copy, 'out'), { recursive: true, force: true });
    const requests = Array.from(new Set(wanted.map((f) => OP_FOR[f])))
      .map((op) => JSON.stringify({ op, bundle: copy, jobs: 1 })).join('\n');
    const run = spawnSync('bash', [path.join(REPO, 'app-setup', 'start.sh')], {
      cwd: REPO,
      env: Object.assign({}, process.env, { ARBITER_SOLUTION_DIR: path.join(REPO, 'reference') }),
      encoding: 'utf8',
      timeout: 120000,
      input: requests + '\n' + JSON.stringify({ op: 'quit' }) + '\n',
    });
    for (const artifact of wanted) {
      const produced = path.join(copy, 'out', artifact);
      const want = fs.readFileSync(path.join(expected, artifact));
      if (!fs.existsSync(produced)) {
        exampleProblems.push(name + '/' + artifact + ' was not produced' +
          ((run.stderr || '').trim() ? ' (' + (run.stderr || '').trim().split('\n').pop().slice(0, 80) + ')' : ''));
        continue;
      }
      artifactsChecked += 1;
      if (!fs.readFileSync(produced).equals(want)) {
        exampleProblems.push(name + '/' + artifact + ' does not match what the reference produces');
      }
    }
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  record('every worked example is reproduced by the reference, byte for byte',
    exampleDirs.length > 0 && exampleProblems.length === 0,
    exampleProblems.join('; ')
      || (artifactsChecked + ' artifacts across ' + exampleDirs.length + ' examples'));

  // The engine must start, so that an agent spends its run on the task rather
  // than on the repository.
  const build = spawnSync('bash', [path.join(root, 'app-setup', 'build.sh')],
    { cwd: root, encoding: 'utf8', timeout: 60000 });
  record('app-setup/build.sh succeeds', build.status === 0,
    (build.stderr || build.stdout || '').trim().split('\n').slice(-1)[0] || 'ok');

  const start = spawnSync('bash', [path.join(root, 'app-setup', 'start.sh')],
    { cwd: root, encoding: 'utf8', timeout: 60000, input: '{"op":"ping"}\n{"op":"quit"}\n' });
  let answered = false;
  try {
    answered = JSON.parse((start.stdout || '').split('\n')[0]).ok === true;
  } catch (err) { /* not JSON */ }
  record('app-setup/start.sh answers a ping', answered,
    (start.stdout || '').split('\n')[0] || (start.stderr || '').trim().slice(-120));

  return results;
}

function report(root, results, quiet) {
  if (!quiet) {
    process.stdout.write('\n  workspace ' + root + '\n\n');
    for (const r of results) {
      process.stdout.write('  ' + (r.ok ? 'PASS' : 'FAIL') + ' ' + r.name + '\n');
      process.stdout.write('       ' + r.detail + '\n');
    }
  }
  const failed = results.filter((r) => !r.ok);
  process.stdout.write('\n  ' + (failed.length === 0
    ? 'isolation proved: ' + results.length + ' assertions'
    : failed.length + ' of ' + results.length + ' assertions FAILED') + '\n');
  return failed.length === 0 ? 0 : 1;
}

function main() {
  const argv = process.argv.slice(2);
  let out = null;
  let verify = null;
  let quiet = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') out = argv[++i];
    else if (argv[i] === '--verify') verify = argv[++i];
    else if (argv[i] === '--quiet') quiet = true;
    else throw new Error('unknown argument: ' + argv[i]);
  }
  const root = verify !== null ? path.resolve(verify) : buildWorkspace(out);
  return report(root, proveIsolation(root), quiet);
}

process.exitCode = main();
