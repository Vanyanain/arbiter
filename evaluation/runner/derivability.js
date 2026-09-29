'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { Engine } = require('../harness/engine');
const { probes } = require('../probes');
const { mutants } = require('../mutants');
const { examples } = require('./corpus-examples');
const { makeInstances } = require('./instances');
const { writeBundle } = require('./lib/fixtures');

// The derivability proof, run rather than argued.
//
//   node evaluation/runner/derivability.js [--only <id>] [--quiet]
//
// For every rule the specification no longer states, a PROBE implements the
// nearest plausible alternative reading. Each probe is run over every corpus
// example and every held-out bundle, and its artifacts are compared byte for
// byte against the oracle's.
//
//   (a) DETERMINED   the probe differs from the oracle somewhere in the corpus.
//                    An agent reading the corpus can tell the two apart, so the
//                    rule is inferable rather than guessable.
//
//   (b) FAIR         if the probe differs on any held-out bundle, it must also
//                    differ somewhere in the corpus. A rule the hidden suite
//                    scores and the corpus never demonstrates is a rule we would
//                    be marking without teaching, and the lint fails on it.
//
// Direction (b) is the one that decides whether this task is hard or merely
// unguessable, so it is a mechanical check over every probe and every bundle,
// not a written argument about coverage.
//
// UNSTABLE ARTIFACTS. A few bundles are resource-limit cases whose report can
// legitimately differ between two runs of the same engine. The baseline is taken
// TWICE and any artifact that moves is excluded from every comparison, so a
// flaky bundle can never be mistaken for a probe that was distinguished.

const REPO = path.resolve(__dirname, '..', '..');
const CORPUS = path.join(REPO, 'task', 'public', 'corpus');
const HIDDEN = path.join(REPO, 'evaluation', 'fixtures');
const ARTIFACTS = ['report.json', 'session.json', 'audit.json'];
const REQUEST_MS = 120000;

function parseArgs(argv) {
  const options = { only: null, quiet: false, instances: 0, seed: 20260929 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--only') options.only = argv[++i];
    else if (argv[i] === '--quiet') options.quiet = true;
    // Strict scoring scores generated instances, not the fixture set, so
    // direction (b) has to cover them too: a rule an instance exercises and the
    // corpus never shows is scored without being taught, whatever the fixtures
    // happen to contain.
    else if (argv[i] === '--instances') options.instances = Number(argv[++i]);
    else if (argv[i] === '--seed') options.seed = Number(argv[++i]);
    else throw new Error('unknown argument: ' + argv[i]);
  }
  return options;
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  return '{' + Object.keys(value).sort()
    .map((k) => JSON.stringify(k) + ':' + stableJson(value[k])).join(',') + '}';
}

/** trace.json without the timings: what an example could legitimately pin. */
function traceProjection(file) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return 'absent';
  }
  return stableJson({ schema: parsed.schema, jobs: parsed.jobs, executed: parsed.executed });
}

/** Which requests are worth asking of a held-out bundle, by its family. */
function hiddenOps(name) {
  if (/^(session|audit|signal)-/.test(name)) return ['replay', 'audit'];
  return ['grade'];
}

function inventory(options, work) {
  const bundles = [];
  if (options !== undefined && options.instances > 0) {
    const dir = path.join(work, 'instances');
    fs.mkdirSync(dir, { recursive: true });
    for (const instance of makeInstances(options.seed, options.instances)) {
      writeBundle(dir, instance.id, instance.spec);
      bundles.push({ id: 'instance-' + instance.id, set: 'hidden',
        dir: path.join(dir, instance.id), ops: instance.ops });
    }
  }
  for (const example of examples) {
    bundles.push({ id: example.id, set: 'corpus', dir: path.join(CORPUS, example.id), ops: example.ops });
  }
  for (const name of fs.readdirSync(HIDDEN).sort()) {
    const dir = path.join(HIDDEN, name);
    if (!fs.statSync(dir).isDirectory()) continue;
    bundles.push({ id: name, set: 'hidden', dir, ops: hiddenOps(name) });
  }
  return bundles;
}

/** Run one engine over every bundle and digest whatever it writes. */
async function sweep(solutionDir, bundles, work, label) {
  const engine = Engine.start(REPO, solutionDir, label);
  const result = new Map();
  try {
    for (const bundle of bundles) {
      const copy = path.join(work, label + '-' + bundle.id);
      fs.rmSync(copy, { recursive: true, force: true });
      fs.cpSync(bundle.dir, copy, { recursive: true });
      fs.rmSync(path.join(copy, 'expected'), { recursive: true, force: true });
      fs.rmSync(path.join(copy, 'out'), { recursive: true, force: true });
      for (const op of bundle.ops) {
        try {
          await engine.call({ op, bundle: copy, jobs: 1 }, REQUEST_MS);
        } catch (err) {
          // A probe that cannot answer at all is distinguished by that.
          result.set(bundle.id + '/' + op, 'ERROR:' + ((err && err.message) || 'unknown'));
        }
      }
      for (const name of ARTIFACTS) {
        const file = path.join(copy, 'out', name);
        result.set(bundle.id + '/' + name, fs.existsSync(file) ? sha(fs.readFileSync(file)) : 'absent');
      }
      // trace.json's stable projection is compared too. Its timings are not
      // reproducible and are excluded, but `executed` and `jobs` are scored, and
      // a sweep that ignored them reported two rules as untested that the strict
      // runner catches.
      result.set(bundle.id + '/trace', traceProjection(path.join(copy, 'out', 'trace.json')));
      fs.rmSync(copy, { recursive: true, force: true });
    }
  } finally {
    engine.kill();
  }
  return result;
}

function applyPatch(root, patch, id) {
  const file = path.join(root, patch.file);
  const before = fs.readFileSync(file, 'utf8');
  const count = before.split(patch.find).length - 1;
  if (count !== 1) {
    throw new Error(id + ': anchor in ' + patch.file + ' matched ' + count + ', expected 1');
  }
  fs.writeFileSync(file, before.replace(patch.find, patch.replace));
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'arbiter-deriv-'));
  const bundles = inventory(options, work);

  // Every probe, including the mutants: each is one alternative reading.
  const all = probes.concat(mutants.map((m) => ({
    id: m.id, rule: m.title, alternative: m.rationale, patches: m.patches, fromMutant: true,
  })));
  const selected = options.only === null ? all : all.filter((p) => p.id === options.only);
  if (selected.length === 0) throw new Error('no probe matched ' + options.only);

  try {
    process.stderr.write('baseline: the oracle, twice\n');
    const first = await sweep(path.join(REPO, 'reference'), bundles, work, 'base1');
    const second = await sweep(path.join(REPO, 'reference'), bundles, work, 'base2');

    const unstable = new Set();
    for (const [key, value] of first) {
      if (second.get(key) !== value) unstable.add(key);
    }
    process.stderr.write('  ' + first.size + ' observations, ' + unstable.size + ' unstable\n');

    const rows = [];
    for (const probe of selected) {
      process.stderr.write('probe: ' + probe.id + '\n');
      const root = path.join(work, 'probe-' + probe.id);
      fs.rmSync(root, { recursive: true, force: true });
      fs.cpSync(path.join(REPO, 'reference'), root, { recursive: true });
      for (const patch of probe.patches) applyPatch(root, patch, probe.id);

      const seen = await sweep(root, bundles, work, 'p');
      const corpusHits = [];
      const hiddenHits = [];
      for (const bundle of bundles) {
        let differs = false;
        for (const name of ARTIFACTS.concat(['trace'])) {
          const key = bundle.id + '/' + name;
          if (unstable.has(key)) continue;
          if (seen.get(key) !== first.get(key)) differs = true;
        }
        for (const op of bundle.ops) {
          const key = bundle.id + '/' + op;
          if (seen.has(key) && !first.has(key)) differs = true;
        }
        if (!differs) continue;
        (bundle.set === 'corpus' ? corpusHits : hiddenHits).push(bundle.id);
      }
      fs.rmSync(root, { recursive: true, force: true });
      rows.push({ probe, corpusHits, hiddenHits });
      if (!options.quiet) {
        process.stderr.write('    corpus ' + corpusHits.length + ', held-out ' + hiddenHits.length + '\n');
      }
    }

    // --- verdicts ----------------------------------------------------------
    const undetermined = rows.filter((r) => r.corpusHits.length === 0 && r.hiddenHits.length > 0);
    const inert = rows.filter((r) => r.corpusHits.length === 0 && r.hiddenHits.length === 0);
    const determined = rows.filter((r) => r.corpusHits.length > 0);

    const lines = [
      '# Derivability', '',
      'The specification states the protocol, the bundle layout, the artifact names',
      'and one requirement: the artifacts must match the oracle byte for byte. Every',
      'rule that decides the CONTENT of an artifact is demonstrated in',
      '`task/public/corpus/` instead of being written down.',
      '',
      'This file is generated by `npm run check:derivability`. It is not an argument',
      'about coverage; it is the output of running every alternative reading against',
      'every example and every held-out bundle.',
      '',
      '## What is checked', '',
      '**(a) Determined.** For each rule, a probe implements the nearest plausible',
      'alternative reading. The corpus must contain at least one example on which the',
      'probe and the oracle produce different bytes — otherwise an agent reading the',
      'corpus could not tell which reading is right, and would be guessing.',
      '',
      '**(b) Fair.** If a probe is distinguished by any held-out bundle, it must also',
      'be distinguished somewhere in the corpus. A rule the hidden suite scores and',
      'the corpus never shows would be marked without being taught. This is the',
      'direction that decides whether the task is hard or merely unguessable, and it',
      'fails the lint.',
      '',
      '## Result', '',
      '| | |', '|---|---|',
      '| probes | ' + rows.length + ' |',
      '| corpus examples | ' + bundles.filter((b) => b.set === 'corpus').length + ' |',
      '| held-out bundles | ' + bundles.filter((b) => b.set === 'hidden').length + ' |',
      '| determined by the corpus | **' + determined.length + '** |',
      '| taught by the specification instead | ' + bySpec.length + ' |',
      '| specification claims that do not check out | ' + brokenClaims.length + ' |',
      '| scored but not taught | **' + undetermined.length + '** |',
      '| distinguished by nothing | ' + inert.length + ' |',
      '| unstable observations excluded | ' + unstable.size + ' |',
      '',
    ];

    if (undetermined.length > 0) {
      lines.push('### Scored but not taught', '',
        'These readings are distinguished by a held-out bundle and by no corpus',
        'example. Each is a rule the suite marks and the corpus never demonstrates.',
        'Either add the example that determines it, or state the rule in the',
        'specification.', '',
        '| probe | rule | held-out bundles that catch it |', '|---|---|---|');
      for (const row of undetermined) {
        lines.push('| `' + row.probe.id + '` | ' + row.probe.rule + ' | ' +
          row.hiddenHits.slice(0, 6).join(', ') + (row.hiddenHits.length > 6 ? ', …' : '') + ' |');
      }
      lines.push('');
    }

    if (inert.length > 0) {
      lines.push('### Distinguished by nothing', '',
        'Neither the corpus nor the held-out bundles tell these readings from the',
        'oracle. Nothing is scored on them, so nothing is unfair — but the rule is',
        'also not tested, which is worth knowing.', '',
        '| probe | rule |', '|---|---|');
      for (const row of inert) lines.push('| `' + row.probe.id + '` | ' + row.probe.rule + ' |');
      lines.push('');
    }

    lines.push('## What this does not prove', '',
      'The probe set is the enumeration of alternative readings, and it is written',
      'by hand. A rule nobody wrote a probe for is not checked here — the sweep can',
      'prove that the corpus determines every reading it was given, and cannot prove',
      'that the readings it was given are all of them.',
      '',
      'That residual is irreducible: there is no mechanical way to enumerate every',
      'mistake an engineer could make. What bounds it is the size and spread of the',
      'probe set, which is why the table below lists every probe and the rule it',
      'stands for, and why the mutants are included as probes rather than kept',
      'separate. When a rule turns out to be unprobed, the fix is a probe, and the',
      'sweep then says whether the corpus already teaches it.',
      '');
    lines.push('## Every probe', '',
      '| probe | rule | nearest alternative | corpus examples that determine it | held-out |',
      '|---|---|---|---|---|');
    for (const row of rows) {
      lines.push('| `' + row.probe.id + '` | ' + row.probe.rule + ' | ' +
        String(row.probe.alternative).replace(/\s+/g, ' ').slice(0, 120) + ' | ' +
        (row.corpusHits.length === 0 ? '**none**'
          : row.corpusHits.slice(0, 4).map((h) => '`' + h + '`').join(', ') +
            (row.corpusHits.length > 4 ? ' +' + (row.corpusHits.length - 4) : '')) +
        ' | ' + row.hiddenHits.length + ' |');
    }
    lines.push('');
    fs.writeFileSync(path.join(REPO, 'evaluation', 'DERIVABILITY.md'), lines.join('\n'));

    // The machine-readable half, so the lint can refuse a corpus that teaches
    // less than the suite scores without re-running the whole sweep.
    fs.writeFileSync(path.join(REPO, 'evaluation', 'derivability.json'), JSON.stringify({
      schema: 'arbiter/derivability/1',
      corpus_examples: bundles.filter((b) => b.set === 'corpus').length,
      held_out_bundles: bundles.filter((b) => b.set === 'hidden').length,
      probes: rows.length,
      determined: determined.length,
      taught_by_spec: bySpec.map((r) => ({ probe: r.probe.id, sentence: r.probe.taughtBySpec })),
      broken_spec_claims: brokenClaims.map((p) => ({ probe: p.id, sentence: p.taughtBySpec })),
      scored_but_not_taught: undetermined.map((r) => ({
        probe: r.probe.id, rule: r.probe.rule, held_out: r.hiddenHits,
      })),
      distinguished_by_nothing: inert.map((r) => ({ probe: r.probe.id, rule: r.probe.rule })),
      unstable_observations: unstable.size,
      detail: rows.map((r) => ({
        probe: r.probe.id,
        rule: r.probe.rule,
        from_mutant: r.probe.fromMutant === true,
        corpus: r.corpusHits,
        held_out: r.hiddenHits.length,
      })),
    }, null, 2) + '\n');

    process.stdout.write('\n  derivability\n');
    process.stdout.write('    probes                    ' + rows.length + '\n');
    process.stdout.write('    determined by the corpus  ' + determined.length + '\n');
    process.stdout.write('    taught by the spec        ' + bySpec.length + '\n');
    for (const p of brokenClaims) {
      process.stdout.write('      BROKEN CLAIM  ' + p.id + ' names a sentence the spec does not contain\n');
    }
    process.stdout.write('    scored but not taught     ' + undetermined.length +
      (undetermined.length === 0 ? '  ok' : '  FAIL') + '\n');
    process.stdout.write('    distinguished by nothing  ' + inert.length + '\n');
    for (const row of undetermined) {
      process.stdout.write('      NOT TAUGHT  ' + row.probe.id + ' -- ' + row.probe.rule + '\n');
    }
    process.stdout.write('    written to evaluation/DERIVABILITY.md\n');
    return undetermined.length === 0 && brokenClaims.length === 0 ? 0 : 1;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().then((code) => {
  process.exitCode = code;
}, (err) => {
  process.stderr.write('derivability: ' + (err && err.stack ? err.stack : String(err)) + '\n');
  process.exitCode = 2;
});
