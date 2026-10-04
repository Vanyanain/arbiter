'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { writeBundle } = require('./lib/fixtures');
const { makeInstances } = require('./instances');
const { Engine } = require('../harness/engine');

// Strict pass@1 over dense instances.
//
//   node evaluation/runner/strict.js --solution <dir> [--count 200] [--seed N]
//                                   [--json <file>] [--instances <dir>]
//
// An instance passes only if EVERY compared artifact is byte-exact against the
// oracle's. No partial credit inside an instance: an engine that gets eleven
// rules right and one wrong fails every instance that touches the twelfth, which
// on dense instances is most of them.
//
// COMPARED ARTIFACTS. report.json, session.json and audit.json are compared as
// bytes. trace.json cannot be: it carries cpu_ms, rss_kb and wall_ms per test,
// which differ between two runs of the same engine, and section 7 says it is not
// compared. Its stable projection -- schema, jobs, executed -- IS compared, so
// the executed-ordering rule stays in scope without comparing a clock.
//
// The oracle is run TWICE. Any artifact that differs between its own two runs is
// excluded from every comparison and reported, so a flaky instance can never be
// counted as a failure of the engine under test.
//
// ATTRIBUTION is automatic. For each failing instance the differing JSON key
// paths are collected, with array indices collapsed, and instances are grouped by
// that signature. The groups are the distinct defects; nothing here needs to know
// in advance what they are.

const REPO = path.resolve(__dirname, '..', '..');
const COMPARED = ['report.json', 'session.json', 'audit.json'];
const REQUEST_MS = 120000;

function parseArgs(argv) {
  const options = {
    solutions: [], count: 200, seed: 20260929, json: null, instances: null,
    baseline: null, useBaseline: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    // Repeatable: every solution is scored against ONE oracle baseline, so
    // sweeping sixteen mutants costs sixteen passes rather than forty-eight.
    if (arg === '--solution') options.solutions.push(argv[++i]);
    else if (arg === '--count') options.count = Number(argv[++i]);
    else if (arg === '--seed') options.seed = Number(argv[++i]);
    else if (arg === '--json') options.json = argv[++i];
    else if (arg === '--instances') options.instances = argv[++i];
    // The oracle's answers are a pure function of the seed and the reference, so
    // they are computed once and reused. Scoring a solution then costs one sweep
    // rather than three, which is what makes strict scoring affordable inside
    // the ordinary scorer.
    else if (arg === '--baseline') options.baseline = argv[++i];
    else if (arg === '--use-baseline') options.useBaseline = argv[++i];
    else throw new Error('unknown argument: ' + arg);
  }
  if (options.solutions.length === 0) options.solutions.push('reference');
  return options;
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** Canonical rendering with keys sorted, for the trace projection. */
function stable(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  return '{' + Object.keys(value).sort()
    .map((k) => JSON.stringify(k) + ':' + stable(value[k])).join(',') + '}';
}

/** trace.json without the timings: what an example could legitimately pin. */
function traceProjection(file) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return 'absent';
  }
  return stable({ schema: parsed.schema, jobs: parsed.jobs, executed: parsed.executed });
}

/** Run one engine over every instance and digest what it writes. */
async function sweep(solutionDir, instances, root, label) {
  let engine = Engine.start(REPO, solutionDir, label);
  const seen = new Map();
  // A timed-out engine still owes a response, so it is replaced rather than
  // reused. Reusing it shifts every later answer by one instance, which would
  // turn a single slow instance into a run of false failures.
  let restarts = 0;
  const restart = () => {
    try { engine.kill(); } catch (err) { /* already gone */ }
    engine = Engine.start(REPO, solutionDir, label);
    restarts += 1;
  };
  try {
    for (const instance of instances) {
      const dir = path.join(root, label + '-' + instance.id);
      fs.rmSync(dir, { recursive: true, force: true });
      fs.cpSync(path.join(root, 'src', instance.id), dir, { recursive: true });
      for (const op of instance.ops) {
        try {
          await engine.call({ op, bundle: dir, jobs: 1 }, REQUEST_MS);
        } catch (err) {
          seen.set(instance.id + '/' + op, 'ERROR');
          restart();
        }
      }
      for (const name of COMPARED) {
        const file = path.join(dir, 'out', name);
        seen.set(instance.id + '/' + name,
          fs.existsSync(file) ? sha(fs.readFileSync(file)) : 'absent');
        if (fs.existsSync(file)) {
          seen.set(instance.id + '/text/' + name, fs.readFileSync(file, 'utf8'));
        }
      }
      seen.set(instance.id + '/trace', traceProjection(path.join(dir, 'out', 'trace.json')));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } finally {
    try { engine.kill(); } catch (err) { /* already gone */ }
  }
  // Surfaced, not swallowed: a run that needed restarts is a run whose timings
  // were tight, and the reader should know before trusting the score. Carried as
  // a property rather than a map entry, because every map entry is compared.
  if (restarts > 0) {
    process.stderr.write('  ' + label + ': restarted the engine ' + restarts +
      ' time(s) after a timeout\n');
  }
  seen.restarts = restarts;
  return seen;
}

/** Differing JSON key paths, with array indices collapsed so signatures group. */
function differingPaths(a, b, prefix, out) {
  const at = a === null ? 'null' : Array.isArray(a) ? 'array' : typeof a;
  const bt = b === null ? 'null' : Array.isArray(b) ? 'array' : typeof b;
  if (at !== bt) {
    out.add(prefix || '<root>');
    return;
  }
  if (at === 'array') {
    if (a.length !== b.length) out.add(prefix + '[].length');
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) differingPaths(a[i], b[i], prefix + '[]', out);
    return;
  }
  if (at === 'object') {
    for (const key of new Set(Object.keys(a).concat(Object.keys(b)))) {
      if (!(key in a) || !(key in b)) out.add((prefix ? prefix + '.' : '') + key);
      else differingPaths(a[key], b[key], (prefix ? prefix + '.' : '') + key, out);
    }
    return;
  }
  if (a !== b) out.add(prefix || '<root>');
}

function signatureFor(instanceId, baseline, candidate) {
  const paths = new Set();
  for (const name of COMPARED) {
    const want = baseline.get(instanceId + '/' + name);
    const got = candidate.get(instanceId + '/' + name);
    if (want === got) continue;
    const wantText = baseline.get(instanceId + '/text/' + name);
    const gotText = candidate.get(instanceId + '/text/' + name);
    if (wantText === undefined || gotText === undefined) {
      paths.add(name + ':<missing>');
      continue;
    }
    try {
      differingPaths(JSON.parse(gotText), JSON.parse(wantText), name + ':', paths);
    } catch (err) {
      paths.add(name + ':<unparseable>');
    }
  }
  if (baseline.get(instanceId + '/trace') !== candidate.get(instanceId + '/trace')) {
    paths.add('trace.json:executed-or-jobs');
  }
  return Array.from(paths).sort();
}

async function main() {

  // An engine leaked by an earlier aborted run steals CPU, and CPU is what the
  // resource-limit verdicts are measured against. Refuse rather than quietly
  // produce a number that a stray process helped decide.
  Engine.installReaper();
  const stray = Engine.strayProcesses();
  if (stray.length > 0) {
    process.stderr.write('strict: refusing to run, ' + stray.length +
      ' engine process(es) from an earlier run are still alive:\n');
    for (const line of stray) process.stderr.write('  ' + line.slice(0, 160) + '\n');
    process.stderr.write('strict: kill them and re-run, or the measurement is taken under load.\n');
    return 1;
  }
  const options = parseArgs(process.argv.slice(2));
  const instances = makeInstances(options.seed, options.count);
  const root = options.instances === null
    ? fs.mkdtempSync(path.join(os.tmpdir(), 'arbiter-strict-'))
    : path.resolve(options.instances);
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });

  try {
    process.stderr.write('generating ' + instances.length + ' instances from seed ' + options.seed + '\n');
    for (const instance of instances) writeBundle(path.join(root, 'src'), instance.id, instance.spec);

    let first;
    let unstable;
    if (options.useBaseline !== null) {
      const cached = JSON.parse(fs.readFileSync(options.useBaseline, 'utf8'));
      if (cached.seed !== options.seed || cached.count < instances.length) {
        throw new Error('the cached baseline was built for seed ' + cached.seed + ' over ' +
          cached.count + ' instances; this run wants seed ' + options.seed + ' over ' +
          instances.length);
      }
      first = new Map(cached.observations);
      unstable = new Set(cached.unstable);
      process.stderr.write('using the cached oracle baseline (' + cached.count + ' instances)\n');
    } else {
      process.stderr.write('oracle, pass 1\n');
      first = await sweep(path.join(REPO, 'reference'), instances, root, 'o1');
      process.stderr.write('oracle, pass 2\n');
      const second = await sweep(path.join(REPO, 'reference'), instances, root, 'o2');
      unstable = new Set();
      for (const instance of instances) {
        for (const name of COMPARED.concat(['trace'])) {
          const key = instance.id + '/' + name;
          if (first.get(key) !== second.get(key)) unstable.add(instance.id);
        }
      }
      if (options.baseline !== null) {
        fs.writeFileSync(options.baseline, JSON.stringify({
          schema: 'arbiter/instance-baseline/1',
          seed: options.seed,
          count: instances.length,
          // What the baseline was built from. If either changes, it is stale and
          // the lint says so rather than letting a wrong number through.
          generator: sha(fs.readFileSync(path.join(REPO, 'evaluation', 'runner', 'instances.js'))),
          reference: sha(Buffer.concat(fs.readdirSync(path.join(REPO, 'reference', 'src')).sort()
            .map((n) => fs.readFileSync(path.join(REPO, 'reference', 'src', n))))),
          unstable: Array.from(unstable),
          observations: Array.from(first.entries()),
        }) + '\n');
        process.stderr.write('baseline written to ' + options.baseline + '\n');
      }
    }

    const byDensity = new Map();
    for (const instance of instances) {
      const key = instance.density;
      if (!byDensity.has(key)) byDensity.set(key, { scored: 0, failed: 0 });
      if (!unstable.has(instance.id)) byDensity.get(key).scored += 1;
    }

    const results = [];
    for (const solution of options.solutions) {
      const solutionPath = path.isAbsolute(solution) ? solution : path.join(REPO, solution);
      process.stderr.write('solution under test: ' + solutionPath + '\n');
      const candidate = await sweep(solutionPath, instances, root, 's');

      const scored = instances.filter((i) => !unstable.has(i.id));
      const failures = [];
      for (const instance of scored) {
        const sig = signatureFor(instance.id, first, candidate);
        if (sig.length > 0) failures.push({ id: instance.id, density: instance.density, signature: sig });
      }
      const passed = scored.length - failures.length;
      const percent = scored.length === 0 ? 0 : (100 * passed) / scored.length;

      // Group failures by what actually differs. These groups are the defects,
      // and nothing here needs to know in advance what they are.
      const groups = new Map();
      for (const failure of failures) {
        const key = failure.signature.join(' | ');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(failure);
      }
      const ordered = Array.from(groups.entries()).sort((a, b) => b[1].length - a[1].length);

      const hist = new Map();
      for (const [density, counts] of byDensity) hist.set(density, { scored: counts.scored, failed: 0 });
      for (const failure of failures) hist.get(failure.density).failed += 1;

      const lines = ['', '  strict pass@1: ' + solution, ''];
      lines.push('    seed                  ' + options.seed);
      lines.push('    instances generated   ' + instances.length);
      lines.push('    excluded as unstable  ' + unstable.size +
        (unstable.size === 0 ? '  (the oracle agreed with itself everywhere)' : ''));
      lines.push('    instances scored      ' + scored.length);
      lines.push('    passed                ' + passed);
      lines.push('    failed                ' + failures.length);
      lines.push('');
      lines.push('  score ' + percent.toFixed(2) + '%');

      lines.push('', '  failures by instance density', '',
        '    features   scored   failed   rate');
      for (const density of Array.from(hist.keys()).sort((a, b) => a - b)) {
        const h = hist.get(density);
        lines.push('    ' + String(density).padStart(8) + String(h.scored).padStart(9) +
          String(h.failed).padStart(9) +
          (h.scored === 0 ? '      -' : (100 * h.failed / h.scored).toFixed(0).padStart(7) + '%'));
      }

      if (ordered.length > 0) {
        lines.push('', '  distinct defects, by what differs', '');
        ordered.forEach(([key, fails], n) => {
          lines.push('    ' + (n + 1) + '. ' + fails.length + ' instance' + (fails.length === 1 ? '' : 's') +
            '  (' + (100 * fails.length / scored.length).toFixed(1) + '% of the set)');
          for (const p of key.split(' | ')) lines.push('         ' + p);
          lines.push('         e.g. ' + fails.slice(0, 5).map((f) => f.id).join(', ') +
            (fails.length > 5 ? ' \u2026' : ''));
        });
      }
      process.stdout.write(lines.join('\n') + '\n');

      results.push({
        solution,
        scored: scored.length,
        passed,
        score: percent.toFixed(2),
        histogram: Array.from(hist.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([density, h]) => ({ density, scored: h.scored, failed: h.failed })),
        defects: ordered.map(([key, fails]) => ({
          signature: key.split(' | '), instances: fails.map((f) => f.id),
        })),
      });
    }

    if (options.json !== null) {
      fs.writeFileSync(options.json, JSON.stringify({
        schema: 'arbiter/strict/2',
        seed: options.seed,
        generated: instances.length,
        unstable: Array.from(unstable),
        results,
      }, null, 2) + '\n');
    }
    return results.every((r) => r.passed === r.scored) ? 0 : 1;
  } finally {
    if (options.instances === null) fs.rmSync(root, { recursive: true, force: true });
  }
}

main().then((code) => {
  process.exitCode = code;
}, (err) => {
  process.stderr.write('strict: ' + (err && err.stack ? err.stack : String(err)) + '\n');
  process.exitCode = 2;
});
