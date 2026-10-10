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
  const options = { only: null, quiet: false, instances: 0, seed: 20260929, docs: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--only') options.only = argv[++i];
    else if (argv[i] === '--quiet') options.quiet = true;
    // Strict scoring scores generated instances, not the fixture set, so
    // direction (b) has to cover them too: a rule an instance exercises and the
    // corpus never shows is scored without being taught, whatever the fixtures
    // happen to contain.
    else if (argv[i] === '--instances') options.instances = Number(argv[++i]);
    else if (argv[i] === '--seed') options.seed = Number(argv[++i]);
    // The document tree that SHIPS. Claims are checked against this and nothing
    // else, so a rule cannot be taught by a file the agent never sees.
    else if (argv[i] === '--docs') options.docs = argv[++i];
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
  let engine = Engine.start(REPO, solutionDir, label);
  const result = new Map();
  // A timed-out engine still owes a response, so it is replaced rather than
  // reused. Without this one slow bundle reports ERROR and every bundle after it
  // reads the previous bundle's answer -- a single hiccup would look like a
  // probe that differs everywhere.
  const restart = () => {
    try { engine.kill(); } catch (err) { /* already gone */ }
    engine = Engine.start(REPO, solutionDir, label);
  };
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
          restart();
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
    try { engine.kill(); } catch (err) { /* already gone */ }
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

  // An engine leaked by an earlier aborted run steals CPU, and CPU is what the
  // resource-limit verdicts are measured against. Refuse rather than quietly
  // produce a number that a stray process helped decide.
  Engine.installReaper();
  const stray = Engine.strayProcesses();
  if (stray.length > 0) {
    process.stderr.write('derivability: refusing to run, ' + stray.length +
      ' engine process(es) from an earlier run are still alive:\n');
    for (const line of stray) process.stderr.write('  ' + line.slice(0, 160) + '\n');
    process.stderr.write('derivability: kill them and re-run, or the measurement is taken under load.\n');
    return 1;
  }
  const options = parseArgs(process.argv.slice(2));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'arbiter-deriv-'));
  const bundles = inventory(options, work);

  // Every probe, including the mutants: each is one alternative reading.
  // taughtBySpec must be carried across: a claim dropped here would vanish
  // silently, and a vanished claim cannot fail the verification either -- the
  // probe would simply be reported as untaught with no way to tell why.
  const all = probes.concat(mutants.map((m) => ({
    id: m.id, rule: m.title, alternative: m.rationale, patches: m.patches, fromMutant: true,
    taughtBySpec: m.taughtBySpec,
  })));

  // The guard for exactly that: as many claims here as were declared at source.
  const declaredAtSource = probes.concat(mutants)
    .filter((p) => typeof p.taughtBySpec === 'string').length;
  const carried = all.filter((p) => typeof p.taughtBySpec === 'string').length;
  if (carried !== declaredAtSource) {
    throw new Error('taughtBySpec lost in the probe mapping: ' + declaredAtSource +
      ' declared, ' + carried + ' carried');
  }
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
    //
    // A handful of rules cannot be demonstrated by a worked example, because
    // their effect is not in the compared bytes: `trace.json` is excluded from
    // every expected/ directory (its timings are not reproducible), and the two
    // streaming rules are about HOW the engine reads, not what it writes. The
    // specification states those rules outright, and the probe names the exact
    // sentence that teaches it.
    //
    // That claim is verified, not accepted. If the named sentence is not in
    // instruction.md the probe counts as a BROKEN CLAIM and the check fails --
    // otherwise "the spec covers it" would be an unfalsifiable excuse that
    // could be pasted onto any gap. The claims are checked over every probe,
    // not just the selected ones, so --only cannot hide spec rot.
    // WHERE THE RULES ARE WRITTEN. One file in the greenfield shape; a tree of
    // documents in the brownfield one, where the instruction is a page and the
    // rules live in docs/. A claim is honoured if any one of them contains the
    // sentence, and the file that does is reported, so "the docs say so" names
    // a document rather than gesturing at a directory.
    //
    // The set is SELECTED, never unioned across task shapes. Unioning would let
    // a rule count as taught by a document that does not ship -- the greenfield
    // instruction teaching a brownfield rule, say -- which is the 50.50% failure
    // wearing a different hat. --docs names the tree that ships.
    const docRoots = options.docs !== null
      ? [path.resolve(options.docs)]
      : [path.join(REPO, 'task', 'instruction.md')];
    const docs = new Map();
    const loadDoc = (file) => {
      try {
        docs.set(path.relative(REPO, file), fs.readFileSync(file, 'utf8'));
      } catch (err) { /* not present in this shape */ }
    };
    const loadTree = (dir) => {
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (err) {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) loadTree(full);
        else if (/\.(md|txt)$/.test(entry.name)) loadDoc(full);
      }
    };
    for (const root of docRoots) {
      if (fs.existsSync(root) && fs.statSync(root).isDirectory()) loadTree(root);
      else loadDoc(root);
    }
    if (docs.size === 0) throw new Error('no documents found to check claims against');

    /** Which document states this sentence, or null. */
    const statedIn = (sentence) => {
      for (const [name, text] of docs) if (text.includes(sentence)) return name;
      return null;
    };
    const claimed = all.filter((p) => typeof p.taughtBySpec === 'string');
    const brokenClaims = claimed.filter((p) => statedIn(p.taughtBySpec) === null);
    const specText = Array.from(docs.values()).join('\n');
    const teaches = (probe) =>
      typeof probe.taughtBySpec === 'string' && specText.includes(probe.taughtBySpec);

    const scoredNotInCorpus = rows.filter(
      (r) => r.corpusHits.length === 0 && r.hiddenHits.length > 0);
    const bySpec = scoredNotInCorpus.filter((r) => teaches(r.probe));
    const undetermined = scoredNotInCorpus.filter((r) => !teaches(r.probe));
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
      'A few rules cannot be shown by any worked example, because their effect is not',
      'in the compared bytes: `trace.json` is excluded from every `expected/`',
      'directory since its timings are not reproducible, and the streaming rules',
      'constrain how the engine reads rather than what it writes. Those rules are',
      'stated in the specification, and the probe names the sentence that states',
      'them. **The named sentence is then looked for in `instruction.md`, and a probe',
      'naming a sentence that is not there fails the check.** Without that, "the',
      'specification covers it" would be an excuse that fits every gap equally well.',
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

    if (brokenClaims.length > 0) {
      lines.push('### Specification claims that do not check out', '',
        'These probes excuse themselves by naming a sentence in `instruction.md`,',
        'and the sentence is not there. Until each one is fixed the rule is neither',
        'demonstrated nor stated, and the check fails.', '',
        '| probe | sentence it claims |', '|---|---|');
      for (const p of brokenClaims) {
        lines.push('| `' + p.id + '` | `' + p.taughtBySpec + '` |');
      }
      lines.push('');
    }

    if (bySpec.length > 0) {
      lines.push('### Taught by the specification instead', '',
        'A held-out bundle scores these and no corpus example can show them, so each',
        'one names the sentence of `instruction.md` that states the rule. Every',
        'sentence below was found in the specification as written; the sweep fails',
        'if one is not.', '',
        '| probe | rule | sentence |', '|---|---|---|');
      for (const row of bySpec) {
        lines.push('| `' + row.probe.id + '` | ' + row.probe.rule + ' | `' +
          row.probe.taughtBySpec + '` |');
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
      documents_checked: Array.from(docs.keys()),
      taught_by_spec: bySpec.map((r) => ({
        probe: r.probe.id, sentence: r.probe.taughtBySpec, document: statedIn(r.probe.taughtBySpec),
      })),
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
    process.stdout.write('    documents checked         ' + docs.size + '\n');
    process.stdout.write('    taught by the docs        ' + bySpec.length + '\n');
    for (const r of bySpec) {
      process.stdout.write('      ' + r.probe.id + '  <- ' + statedIn(r.probe.taughtBySpec) + '\n');
    }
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
