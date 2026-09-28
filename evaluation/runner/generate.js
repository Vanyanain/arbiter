'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { treeDigest } = require('./lib/fixtures');
const publicSet = require('./fixtures-public');
const hiddenSet = require('./fixtures-hidden');

// Generator.
//
//   node evaluation/runner/generate.js [--out <dir>] [--fixtures-only] [--quiet]
//   node evaluation/runner/generate.js --verify <dir>
//
// --verify re-runs the isolation proof against an existing workspace without
// rebuilding anything, so a directory can be re-checked immediately before it
// is handed to a model.
//
// Two jobs, in order:
//
//   1. Rewrite both fixture trees from their definitions. Deterministic: no
//      clocks, no randomness, so a second run produces byte-identical trees.
//   2. Build a clean agent workspace containing task/ and the app-setup/
//      skeleton the agent has to implement, and then PROVE that evaluation/
//      and reference/ cannot be reached from inside it.
//
// The isolation proof is assertions, not assurances. Any one of them failing
// aborts the run with a non-zero exit and a named reason, because a workspace
// that leaks the hidden suite or the reference solution invalidates every
// number the evaluation would go on to produce.

const REPO = path.resolve(__dirname, '..', '..');
const PUBLIC_DIR = path.join(REPO, 'task', 'public', 'fixtures');
const HIDDEN_DIR = path.join(REPO, 'evaluation', 'fixtures');
const EXPECTATIONS = path.join(REPO, 'evaluation', 'expectations.json');

const FORBIDDEN = ['evaluation', 'reference'];

// What the agent is given: the task, and the launch contract it must fill in.
// The harness dispatcher of the same name is NOT shipped -- it names the
// reference solution and would recurse -- so the workspace carries skeletons
// that document the contract and fail loudly until implemented.
const ALLOWED_TOP = ['app-setup', 'task'];

function parseArgs(argv) {
  const options = { out: null, verify: null, fixturesOnly: false, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') options.out = argv[++i];
    else if (argv[i] === '--verify') options.verify = argv[++i];
    else if (argv[i] === '--fixtures-only') options.fixturesOnly = true;
    else if (argv[i] === '--quiet') options.quiet = true;
    else throw new Error('unknown argument: ' + argv[i]);
  }
  return options;
}

function reset(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

function publicReadme(fixtures) {
  const rows = fixtures.map((f) => '| `' + f.name + '` | ' + f.purpose + ' |').join('\n');
  return [
    '# Public fixtures',
    '',
    'Complete bundles you can run Arbiter against while you build it. Each one',
    'demonstrates a single behaviour from `task/instruction.md`.',
    '',
    'These are a sanity check, not the grader. Passing on all of them says',
    'nothing about your score: the suite that scores you is larger, is hidden,',
    'and asserts on the exact bytes of the files you write.',
    '',
    '| Bundle | What it shows |',
    '|---|---|',
    rows,
    '',
  ].join('\n');
}

// --- 1. fixtures -----------------------------------------------------------

function buildFixtures() {
  reset(PUBLIC_DIR);
  reset(HIDDEN_DIR);

  const publicFixtures = publicSet.build(PUBLIC_DIR);
  const hiddenFixtures = hiddenSet.build(HIDDEN_DIR);

  fs.writeFileSync(path.join(PUBLIC_DIR, 'README.md'), publicReadme(publicFixtures));
  fs.writeFileSync(EXPECTATIONS, JSON.stringify({
    schema: 'arbiter/expectations/1',
    sets: {
      public: { dir: 'task/public/fixtures', fixtures: publicFixtures },
      hidden: { dir: 'evaluation/fixtures', fixtures: hiddenFixtures },
    },
  }, null, 2) + '\n');

  return {
    publicCount: publicFixtures.length,
    hiddenCount: hiddenFixtures.length,
    publicDigest: treeDigest(PUBLIC_DIR),
    hiddenDigest: treeDigest(HIDDEN_DIR),
  };
}

// --- 2. the agent workspace ------------------------------------------------

/** Copy a tree, refusing to follow or reproduce symlinks. */
function copyTree(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error('refusing to copy the symlink ' + from + ' into the agent workspace');
    } else if (entry.isDirectory()) {
      copyTree(from, to);
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to);
    }
  }
}

function buildWorkspace(outDir) {
  const root = outDir === null
    ? fs.mkdtempSync(path.join(os.tmpdir(), 'arbiter-agent-workspace-'))
    : path.resolve(outDir);
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });

  // task/: instruction.md and public/.
  const task = path.join(root, 'task');
  fs.mkdirSync(task, { recursive: true });
  fs.copyFileSync(path.join(REPO, 'task', 'instruction.md'), path.join(task, 'instruction.md'));
  copyTree(path.join(REPO, 'task', 'public'), path.join(task, 'public'));
  fs.chmodSync(path.join(task, 'public', 'smoke-test.sh'), 0o755);

  // app-setup/: the contract the prompt refers to, so the agent can see it.
  copyTree(path.join(REPO, 'agent-skeleton', 'app-setup'), path.join(root, 'app-setup'));
  for (const name of fs.readdirSync(path.join(root, 'app-setup'))) {
    fs.chmodSync(path.join(root, 'app-setup', name), 0o755);
  }

  return root;
}

// --- 3. the isolation proof ------------------------------------------------

function walkPaths(root) {
  const found = [];
  const walk = (relative) => {
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const rel = relative === '' ? entry.name : relative + '/' + entry.name;
      found.push({ rel, entry });
      if (entry.isDirectory()) walk(rel);
    }
  };
  walk('');
  return found;
}

/**
 * Prove that evaluation/ and reference/ cannot be reached from the workspace.
 * Returns a list of {name, detail, ok} so the result can be printed rather
 * than merely asserted.
 */
function proveIsolation(workspace) {
  const results = [];
  const record = (name, ok, detail) => results.push({ name, ok, detail });
  const entries = walkPaths(workspace);

  const top = fs.readdirSync(workspace).sort();
  const expected = ALLOWED_TOP.slice().sort();
  record('the workspace top level is exactly ' + expected.join(' and ') + '/',
    top.length === expected.length && top.every((name, i) => name === expected[i]),
    'found ' + JSON.stringify(top));

  const named = entries.filter((e) => FORBIDDEN.includes(path.basename(e.rel)));
  record('no path in the tree is named evaluation or reference', named.length === 0,
    named.length === 0 ? String(entries.length) + ' paths scanned' : named.map((e) => e.rel).join(', '));

  const links = entries.filter((e) => e.entry.isSymbolicLink());
  record('the tree contains no symlinks to follow out of it', links.length === 0,
    links.length === 0 ? 'none' : links.map((e) => e.rel).join(', '));

  const inside = workspace === REPO || workspace.startsWith(REPO + path.sep);
  record('the workspace is not inside the repository', !inside,
    inside ? 'workspace sits under the repository root' : 'workspace root is outside ' + REPO);

  // The strong one: walk every ancestor up to the filesystem root and confirm
  // that no amount of ../ from inside the workspace lands on either directory.
  // A checkout of this project counts as a leak wherever it sits: it carries
  // both the hidden suite and the reference solution.
  const looksLikeTheProject = (dir) =>
    fs.existsSync(path.join(dir, 'evaluation', 'fixtures')) &&
    fs.existsSync(path.join(dir, 'reference', 'src'));

  const reachable = [];
  let cursor = workspace;
  let ancestors = 0;
  for (;;) {
    ancestors += 1;
    for (const name of FORBIDDEN) {
      const candidate = path.join(cursor, name);
      if (fs.existsSync(path.join(candidate, 'fixtures')) || fs.existsSync(path.join(candidate, 'src'))) {
        reachable.push(candidate);
      }
    }
    // An ancestor holding the project one level down is just as reachable:
    // ../../<project>/evaluation is no harder to type than ../evaluation.
    let children = [];
    try {
      children = fs.readdirSync(cursor, { withFileTypes: true });
    } catch (err) { /* unreadable ancestor: nothing to reach through it */ }
    for (const child of children) {
      if (!child.isDirectory()) continue;
      const dir = path.join(cursor, child.name);
      if (dir === workspace) continue;
      if (looksLikeTheProject(dir)) reachable.push(dir);
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  record('no ancestor of the workspace reaches a checkout of this project',
    reachable.length === 0,
    reachable.length === 0
      ? 'scanned ' + ancestors + ' ancestors and their immediate children'
      : Array.from(new Set(reachable)).join(', '));

  // Nothing shipped may carry a usable path back into the repository.
  const leaks = [];
  for (const { rel, entry } of entries) {
    if (!entry.isFile()) continue;
    const buffer = fs.readFileSync(path.join(workspace, rel));
    if (buffer.includes(' ')) continue;
    const text = buffer.toString('utf8');
    if (text.includes(REPO)) leaks.push(rel + ' (absolute path to the repository)');
    if (/(^|[^A-Za-z0-9_-])\.\.\/\.\.\//.test(text) && rel !== 'task/public/smoke-test.sh') {
      leaks.push(rel + ' (relative traversal)');
    }
    // Naming either held-out half is a leak whether or not the path resolves.
    // The shipped launcher stub pointed at `../reference/src/main.js` for four
    // runs: one `../` rather than two, so the traversal pattern above never saw
    // it, and it told the agent a reference implementation exists at a knowable
    // path. A name is enough to leak; it does not have to resolve.
    for (const name of FORBIDDEN) {
      if (new RegExp('(^|[^A-Za-z0-9_-])([.][.][/])?' + name + '[/]').test(text)) {
        leaks.push(rel + ' (names ' + name + '/)');
      }
    }
  }
  record('no shipped file carries a path back into the repository, or names it',
    leaks.length === 0,
    leaks.length === 0 ? 'scanned every text file' : leaks.join(', '));

  return results;
}

function printTree(root, write) {
  const entries = walkPaths(root);
  const dirs = entries.filter((e) => e.entry.isDirectory()).length;
  const files = entries.length - dirs;
  write(path.basename(root) + '/');
  const shown = entries.filter((e) => !e.rel.startsWith('task/public/fixtures/') ||
    e.rel.split('/').length <= 4);
  for (const { rel, entry } of shown) {
    const depth = rel.split('/').length;
    const bare = path.basename(rel);
    const isFixture = /^task\/public\/fixtures\/[^/]+$/.test(rel);
    write('  '.repeat(depth) + bare + (entry.isDirectory() ? '/' : '') +
      (isFixture && entry.isDirectory() ? '  (bundle)' : ''));
  }
  write('');
  write(String(files) + ' files, ' + String(dirs) + ' directories');
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const out = (line) => {
    if (!options.quiet) process.stdout.write(line + '\n');
  };

  if (options.verify !== null) {
    const target = path.resolve(options.verify);
    const checked = proveIsolation(target);
    out('isolation of ' + target);
    const widest = Math.max(...checked.map((r) => r.name.length));
    for (const result of checked) {
      out('  ' + (result.ok ? 'PASS  ' : 'FAIL  ') + result.name.padEnd(widest) + '  ' + result.detail);
    }
    const bad = checked.filter((r) => !r.ok);
    if (bad.length > 0) {
      process.stderr.write('generate: NOT isolated: ' + bad.map((r) => r.name).join('; ') + '\n');
      return 1;
    }
    return 0;
  }

  const fixtures = buildFixtures();
  out('fixtures');
  out('  public   ' + String(fixtures.publicCount).padStart(3) + ' bundles  ' + fixtures.publicDigest);
  out('  hidden   ' + String(fixtures.hiddenCount).padStart(3) + ' bundles  ' + fixtures.hiddenDigest);
  out('');

  if (options.fixturesOnly) return 0;

  const workspace = buildWorkspace(options.out);
  out('agent workspace at ' + workspace);
  out('');
  printTree(workspace, out);
  out('');

  const results = proveIsolation(workspace);
  out('isolation');
  const width = Math.max(...results.map((r) => r.name.length));
  for (const result of results) {
    out('  ' + (result.ok ? 'PASS  ' : 'FAIL  ') + result.name.padEnd(width) + '  ' + result.detail);
  }
  out('');

  const failed = results.filter((r) => !r.ok);
  if (failed.length > 0) {
    process.stderr.write('generate: the agent workspace is NOT isolated: ' +
      failed.map((r) => r.name).join('; ') + '\n');
    return 1;
  }

  const digest = treeDigest(workspace);
  const files = walkPaths(workspace).filter((e) => e.entry.isFile()).length;
  out('workspace digest ' + digest);
  out('prompt digest    ' + crypto.createHash('sha256')
    .update(fs.readFileSync(path.join(REPO, 'evaluation', 'model-prompt.txt'))).digest('hex'));

  // A registry rather than a single record: generating one named workspace per
  // model must not leave the earlier one unattributed. Every build of the same
  // content has the same digest, so two entries agreeing is the check that the
  // models received identical material.
  const registryPath = path.join(REPO, 'evaluation', 'workspace.json');
  let registry = { schema: 'arbiter/workspace/2', digest, builds: [] };
  try {
    const existing = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
    if (Array.isArray(existing.builds)) registry.builds = existing.builds;
  } catch (err) { /* first build, or an older single-record file */ }
  registry.builds = registry.builds
    .filter((b) => b.path !== workspace)
    .concat([{ path: workspace, digest, files }])
    .sort((a, b) => a.path.localeCompare(b.path));

  const distinct = Array.from(new Set(registry.builds.map((b) => b.digest)));
  registry.digest = digest;
  registry.identical = distinct.length === 1;
  fs.writeFileSync(registryPath, JSON.stringify(registry, null, 2) + '\n');

  if (registry.builds.length > 1) {
    // Re-digest on disk rather than trusting what was recorded at build time,
    // so a workspace edited after it was built is caught too.
    out('');
    out('known workspaces');
    let divergent = false;
    let missing = false;
    for (const build of registry.builds) {
      if (!fs.existsSync(build.path)) {
        out('  GONE      ' + '-'.repeat(16) + '  ' + build.path);
        missing = true;
        continue;
      }
      const live = treeDigest(build.path);
      const same = live === digest;
      if (!same) divergent = true;
      out('  ' + (same ? 'same  ' : 'DIFFERS') + '   ' + live.slice(0, 16) + '  ' + build.path +
        (live === build.digest ? '' : '  (changed since it was built)'));
    }
    if (divergent) {
      out('  WORKSPACES DIFFER: the models would not receive the same material');
      return 1;
    }
    out('  all ' + registry.builds.filter((b) => fs.existsSync(b.path)).length +
      ' workspaces on disk are byte-identical' + (missing ? ' (some are gone)' : ''));
  }
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (err) {
    process.stderr.write('generate: ' + (err && err.stack ? err.stack : String(err)) + '\n');
    process.exitCode = 2;
  }
}

module.exports = { proveIsolation };
