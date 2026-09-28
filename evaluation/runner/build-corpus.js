'use strict';

const fs = require('fs');
const path = require('path');

const { writeBundle, treeDigest } = require('./lib/fixtures');
const { examples } = require('./corpus-examples');
const { Engine } = require('../harness/engine');

// Build task/public/corpus/ and fill every expected/ by RUNNING THE ORACLE.
//
//   node evaluation/runner/build-corpus.js [--quiet]
//
// Nothing here writes down what an artifact ought to contain. Each bundle is
// generated, handed to the reference, and whatever the reference writes into
// out/ is copied into expected/ byte for byte. The corpus is the oracle's
// behaviour by construction, so it cannot drift from the engine the hidden
// suite compares against.
//
// Deterministic: the bundles come from fixed definitions and the artifacts are
// required to be reproducible, so running this twice must produce identical
// trees. It checks that itself on the second pass of each example.

const REPO = path.resolve(__dirname, '..', '..');
const CORPUS = path.join(REPO, 'task', 'public', 'corpus');
// The three artifacts that are compared byte for byte. trace.json is produced
// by every grade and is deliberately NOT captured here: it carries timings and
// paths, which differ between two runs of the same engine on the same bundle, so
// it is not something an example could be exact about.
const ARTIFACTS = ['report.json', 'session.json', 'audit.json'];
const UNCOMPARED = ['trace.json'];

function parseArgs(argv) {
  const options = { quiet: false };
  for (const arg of argv) {
    if (arg === '--quiet') options.quiet = true;
    else throw new Error('unknown argument: ' + arg);
  }
  return options;
}

async function askOracle(engine, bundle, ops) {
  const answers = {};
  for (const op of ops) {
    const { body } = await engine.call({ op, bundle, jobs: 1 }, 120000);
    answers[op] = body;
  }
  return answers;
}

/** Copy whatever the oracle wrote into expected/, and say what it wrote. */
function captureExpected(bundle) {
  const out = path.join(bundle, 'out');
  const expected = path.join(bundle, 'expected');
  fs.rmSync(expected, { recursive: true, force: true });
  fs.mkdirSync(expected, { recursive: true });
  const written = [];
  for (const name of ARTIFACTS) {
    const from = path.join(out, name);
    if (!fs.existsSync(from)) continue;
    fs.copyFileSync(from, path.join(expected, name));
    written.push(name);
  }
  const strays = fs.existsSync(out)
    ? fs.readdirSync(out).filter((name) => !ARTIFACTS.includes(name) && !UNCOMPARED.includes(name))
    : [];
  fs.rmSync(out, { recursive: true, force: true });
  return { written, strays };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  fs.rmSync(CORPUS, { recursive: true, force: true });
  fs.mkdirSync(CORPUS, { recursive: true });

  const engine = Engine.start(REPO, 'reference', 'oracle');
  const rows = [];
  let bytes = 0;
  let files = 0;

  try {
    for (const example of examples) {
      writeBundle(CORPUS, example.id, example.spec);
      const bundle = path.join(CORPUS, example.id);
      await askOracle(engine, bundle, example.ops);
      const first = captureExpected(bundle);
      if (first.strays.length > 0) {
        throw new Error(example.id + ': the oracle left ' + first.strays.join(', ') + ' under out/');
      }
      if (first.written.length === 0) {
        throw new Error(example.id + ': the oracle wrote no artifacts');
      }

      // Ask again and require the same bytes. An example whose expected/ is not
      // reproducible is not a worked example, it is a snapshot of one run.
      await askOracle(engine, bundle, example.ops);
      for (const name of first.written) {
        const again = fs.readFileSync(path.join(bundle, 'out', name));
        const kept = fs.readFileSync(path.join(bundle, 'expected', name));
        if (!again.equals(kept)) {
          throw new Error(example.id + ': ' + name + ' differed between two runs of the oracle');
        }
      }
      fs.rmSync(path.join(bundle, 'out'), { recursive: true, force: true });

      let exampleBytes = 0;
      let exampleFiles = 0;
      const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else {
            exampleFiles += 1;
            exampleBytes += fs.statSync(full).size;
          }
        }
      };
      walk(bundle);
      bytes += exampleBytes;
      files += exampleFiles;
      rows.push({ id: example.id, shows: example.shows, ops: example.ops, artifacts: first.written, bytes: exampleBytes });
      if (!options.quiet) {
        process.stderr.write('  ' + example.id.padEnd(46) + first.written.join(' ') + '\n');
      }
    }
  } finally {
    engine.kill();
  }

  // The index the agent reads. It says what varies in each example and which
  // artifacts the oracle produced; it does not say what rule to draw from it.
  const lines = [
    '# Worked examples', '',
    'Each directory here is an input bundle together with `expected/`: the exact',
    'bytes the oracle writes into `out/` when it is asked the operations listed.',
    'Your engine must produce those bytes, byte for byte, for these inputs and for',
    'inputs like them.', '',
    '`trace.json` is written by every grade and is not in `expected/`. It carries',
    'timings and paths, which differ between two runs of the same engine, so no',
    'example can be exact about it and it is not compared.', '',
    'These files were produced by running the oracle, not by writing down what it',
    'ought to produce. Where an example and your reading of the protocol disagree,',
    'the example is right.', '',
    '| example | operations | artifacts | what varies in it |',
    '|---|---|---|---|',
  ];
  for (const row of rows) {
    lines.push('| `' + row.id + '` | ' + row.ops.join(', ') + ' | ' +
      row.artifacts.map((a) => '`' + a + '`').join(' ') + ' | ' + row.shows + ' |');
  }
  lines.push('', rows.length + ' examples, ' + files + ' files, ' +
    (bytes / 1024).toFixed(0) + ' kB.', '');
  fs.writeFileSync(path.join(CORPUS, 'README.md'), lines.join('\n'));

  process.stdout.write('\n  corpus\n');
  process.stdout.write('    examples   ' + rows.length + '\n');
  process.stdout.write('    files      ' + (files + 1) + '\n');
  process.stdout.write('    size       ' + (bytes / 1024).toFixed(0) + ' kB\n');
  process.stdout.write('    digest     ' + treeDigest(CORPUS) + '\n');
  const byOp = new Map();
  for (const row of rows) {
    const key = row.ops.join('+');
    byOp.set(key, (byOp.get(key) || 0) + 1);
  }
  process.stdout.write('    by ops     ' +
    Array.from(byOp.entries()).map(([k, v]) => k + ' ' + v).join(', ') + '\n');
  return 0;
}

main().then((code) => {
  process.exitCode = code;
}, (err) => {
  process.stderr.write('build-corpus: ' + (err && err.stack ? err.stack : String(err)) + '\n');
  process.exitCode = 2;
});
