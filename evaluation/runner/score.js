'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { parseScoring, scoreUnits, renderPercent } = require('../harness/scoring');
const { Environment, runCase } = require('../harness/check');
const { Engine } = require('../harness/engine');

// The hidden verifier.
//
//   node evaluation/runner/score.js [--solution <dir>] [--require <percent>]
//                                   [--component <id>]... [--list]
//                                   [--json <file>] [--report <file>]
//
// Launches the solution only through app-setup/start.sh, speaks only the
// protocol from instruction.md section 2, and asserts only on what the
// solution writes to disk and answers on stdout. Nothing here imports, reads
// or executes solution code.
//
// --report writes the failure table a reviewer reads: grouped by area and case,
// with a diagnosis per area and every failure's cause, so that one missing
// subsystem is not read as forty separate defects.
//
// Output is deterministic: no timings, no temporary paths, no process ids, and
// checks are reported in a fixed order. One exception, stated so nobody has to
// discover it: a FAILING scale check quotes the ratio it measured, and that
// number differs between runs. The score, the set of passing checks and every
// other note do not. A solution that passes the scale checks -- the reference
// does -- produces byte-identical output run to run.

const REPO = path.resolve(__dirname, '..', '..');

function parseArgs(argv) {
  const options = {
    solution: process.env.ARBITER_SOLUTION_DIR || 'reference',
    require: null, components: [], list: false, json: null, report: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--solution') options.solution = argv[++i];
    else if (arg === '--require') options.require = Number(argv[++i]);
    else if (arg === '--component') options.components.push(argv[++i]);
    else if (arg === '--list') options.list = true;
    else if (arg === '--json') options.json = argv[++i];
    else if (arg === '--report') options.report = argv[++i];
    else throw new Error('unknown argument: ' + arg);
  }
  return options;
}

// What a failure cause means, in a sentence a reviewer can act on.
//
// The distinction this exists for: a solution that answers and gets a rule
// wrong has a bug, and a solution that never answered has a missing subsystem.
// Both produce failing checks. Only the first is a count of defects.
const CAUSES = {
  assertion: 'a rule was applied and the answer was wrong',
  'not-attempted': 'skipped because something it depends on had already failed',
  'not-reached': 'the case ended before this check was reached',
  protocol: 'the solution stopped answering',
  'missing-artifact': 'an output file the check reads was not written',
  'unparseable-artifact': 'an output file was written but could not be parsed',
  'case-error': 'the check itself could not be carried out',
  timeout: 'the case exceeded its wall-clock budget',
};

function splitCheckId(id) {
  const parts = id.split('.');
  return { component: parts[0], caseId: parts[1], name: parts.slice(2).join('.') };
}

/**
 * One sentence about a component, for a reviewer reading down the table.
 *
 * "This area was not built" and "this area was built and has three bugs" are
 * different conclusions, and a page of check ids does not distinguish them.
 */
function diagnose(tally, failuresFor) {
  if (tally.total === 0) return 'no checks ran';
  if (tally.passed === tally.total) return 'complete';
  const causes = new Map();
  for (const failure of failuresFor) {
    const cause = failure.cause || 'assertion';
    causes.set(cause, (causes.get(cause) || 0) + 1);
  }
  const dominant = Array.from(causes.entries()).sort((a, b) => b[1] - a[1])[0];
  const independent = failuresFor.filter((f) => (f.cause || 'assertion') === 'assertion').length;
  if (tally.passed === 0) {
    if (dominant[0] === 'protocol' || dominant[0] === 'timeout') {
      return 'NOT BUILT: the solution never answered for this area';
    }
    if (dominant[0] === 'missing-artifact' || dominant[0] === 'unparseable-artifact') {
      return 'NOT BUILT: the solution answered but wrote nothing this area could read';
    }
    return 'NOT BUILT: every check in this area failed';
  }
  if (independent === 0) {
    return 'partly built: ' + (tally.total - tally.passed) + ' checks were not reached or not attempted';
  }
  return 'built, with ' + independent + ' wrong answer' + (independent === 1 ? '' : 's') +
    (independent === tally.total - tally.passed ? ''
      : ' and ' + (tally.total - tally.passed - independent) + ' check' +
        (tally.total - tally.passed - independent === 1 ? '' : 's') + ' that followed from them');
}

/** Load every component's cases and check that the ids are well formed. */
function loadComponents(config) {
  const seenCheckIds = new Set();
  for (const component of config.components) {
    const module = require(path.join(REPO, 'evaluation', 'tests', component.module + '.js'));
    if (!Array.isArray(module.cases) || module.cases.length === 0) {
      throw new Error('component ' + component.id + ' declares no cases');
    }
    const caseIds = new Set();
    for (const caseDef of module.cases) {
      if (caseDef.component !== component.id) {
        throw new Error('case ' + caseDef.id + ' claims component ' + caseDef.component);
      }
      if (caseIds.has(caseDef.id)) throw new Error('duplicate case id ' + component.id + '.' + caseDef.id);
      caseIds.add(caseDef.id);
      if (!Array.isArray(caseDef.checks) || caseDef.checks.length === 0) {
        throw new Error('case ' + caseDef.id + ' declares no checks');
      }
      for (const name of caseDef.checks) {
        const id = component.id + '.' + caseDef.id + '.' + name;
        if (seenCheckIds.has(id)) throw new Error('duplicate check id ' + id);
        seenCheckIds.add(id);
      }
    }
    component.cases = module.cases;
  }
  return config;
}

function tail(text, lines) {
  return String(text || '').split('\n').filter((line) => line.trim() !== '').slice(-(lines || 20));
}

function asObject(line) {
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch (err) {
    return null;
  }
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
}

/**
 * Can this solution be launched and made to answer at all?
 *
 * Deliberately the most forgiving thing in the suite. A gate failure ends the
 * run with no score, and a run with no score says nothing about how much of the
 * engine was built -- so the gate must never be the thing that decides a
 * result. It therefore retries with a fresh process, waits far longer than any
 * plausible startup, reads past a startup banner rather than insisting the
 * first line be the answer, and accepts ANY JSON object, including an error
 * object. Only silence fails it.
 *
 * The checks below stay strict: leniency here buys the solution a hearing, not
 * a mark.
 */
const GATE_BANNER_LINES = 8;

async function probeLiveness(options, gate) {
  const attempts = gate.attempts || 3;
  const timeoutMs = gate.timeoutMs || 60000;
  const seen = [];
  let stderr = [];
  let exit = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const engine = Engine.start(REPO, options.solution, 'gate');
    try {
      let line = await engine.send({ op: 'ping' }, timeoutMs);
      for (let read = 0; read < GATE_BANNER_LINES; read++) {
        if (asObject(line) !== null) {
          engine.kill();
          return { ok: true, attempt, skipped: read };
        }
        seen.push('attempt ' + attempt + ' line ' + (read + 1) + ': ' + line.slice(0, 160));
        line = await engine.readLine(timeoutMs);
      }
    } catch (err) {
      seen.push('attempt ' + attempt + ': ' + ((err && err.message) || String(err)));
    }
    stderr = engine.stderrTail(20);
    exit = engine.exitInfo;
    engine.kill();
  }

  return {
    ok: false,
    detail: 'no JSON object on stdout in ' + attempts + ' attempt' + (attempts === 1 ? '' : 's') +
      ' of ' + timeoutMs + ' ms' + (exit === null ? ''
        : ' (the process exited with code ' + exit.code + ', signal ' + exit.signal + ')'),
    stdout: seen,
    stderr,
    attempts,
    timeout_ms: timeoutMs,
  };
}

/**
 * Gates run before any check.
 *
 * A solution that will not build, or that never answers, would otherwise
 * produce a page of unrelated check failures that say nothing about what went
 * wrong. Either one ends the run with NO SCORE -- not a score of zero. The
 * difference matters: zero is a measurement, and nothing was measured.
 *
 * @returns {Promise<null|object>}
 */
async function runGates(options, gates) {
  for (const gate of gates) {
    if (gate.id === 'build') {
      const result = spawnSync('bash', [path.join(REPO, 'app-setup', 'build.sh')], {
        cwd: REPO,
        env: Object.assign({}, process.env, { ARBITER_SOLUTION_DIR: options.solution }),
        encoding: 'utf8',
        timeout: gate.timeoutMs || 600000,
      });
      const diagnostics = {
        stdout: tail(result.stdout, 20),
        stderr: tail(result.stderr, 30),
      };
      if (result.error !== undefined && result.error !== null) {
        return Object.assign({}, gate, diagnostics,
          { detail: 'app-setup/build.sh could not be run: ' + result.error.message });
      }
      if (result.signal) {
        return Object.assign({}, gate, diagnostics,
          { detail: 'app-setup/build.sh was killed by ' + result.signal });
      }
      if (result.status !== 0) {
        return Object.assign({}, gate, diagnostics,
          { detail: 'app-setup/build.sh exited ' + result.status });
      }
    } else if (gate.id === 'liveness') {
      const probe = await probeLiveness(options, gate);
      if (!probe.ok) return Object.assign({}, gate, probe);
    }
  }
  return null;
}

/**
 * The failure table a reviewer reads instead of the check list.
 *
 * Grouped by component and then by case, with the component's diagnosis above
 * its failures, so that "this area was not built" is a heading rather than an
 * inference the reader has to make from forty check ids. Every failure carries
 * the cause that produced it, and the causes that are consequences of another
 * failure are named as such, so nothing is counted twice.
 */
function renderFailureTable(options, tallies, failures, units) {
  const lines = [
    '# Failure table', '',
    '- solution: `' + options.solution + '`',
    '- score: **' + renderPercent(units) + '%**',
    '- checks: ' + tallies.reduce((n, t) => n + t.passed, 0) + ' passed, ' + failures.length +
      ' failed, ' + tallies.reduce((n, t) => n + t.total, 0) + ' total',
    '',
    'Read the area table first. A component marked NOT BUILT contributed many',
    'failing checks from one absence, and counting those checks as separate',
    'defects overstates what went wrong. A component marked "built, with N wrong',
    'answers" contributed N independent defects, and those are the real ones.',
    '',
    '## By area', '',
    '| area | passed | total | weight | earned | what this says |',
    '|---|---|---|---|---|---|',
  ];
  for (const tally of tallies) {
    const earned = tally.total === 0 ? 0 : (tally.weightUnits * tally.passed) / tally.total;
    lines.push('| `' + tally.id + '` | ' + tally.passed + ' | ' + tally.total + ' | ' +
      tally.weight + ' | ' + renderPercent(earned) + ' | ' + diagnose(tally, tally.failures) + ' |');
  }

  const causes = new Map();
  for (const failure of failures) {
    const cause = failure.cause || 'assertion';
    causes.set(cause, (causes.get(cause) || 0) + 1);
  }
  lines.push('', '## By cause', '', '| cause | checks | what it means |', '|---|---|---|');
  for (const [cause, count] of Array.from(causes.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    lines.push('| `' + cause + '` | ' + count + ' | ' + (CAUSES[cause] || '') + ' |');
  }

  lines.push('', '## Every failure, by area and case', '');
  if (failures.length === 0) {
    lines.push('None.');
  } else {
    for (const tally of tallies) {
      if (tally.failures.length === 0) continue;
      lines.push('### `' + tally.id + '` -- ' + diagnose(tally, tally.failures), '');
      const byCase = new Map();
      for (const failure of tally.failures) {
        const { caseId } = splitCheckId(failure.id);
        if (!byCase.has(caseId)) byCase.set(caseId, []);
        byCase.get(caseId).push(failure);
      }
      for (const [caseId, entries] of byCase) {
        lines.push('- **' + caseId + '** (' + entries.length + ')');
        for (const entry of entries) {
          lines.push('  - `' + splitCheckId(entry.id).name + '` [' + (entry.cause || 'assertion') + '] ' +
            String(entry.note || '').replace(/\s+/g, ' ').replace(/\|/g, '\\|'));
        }
      }
      lines.push('');
    }
  }
  return lines.join('\n') + '\n';
}

function pad(text, width) {
  return String(text).padEnd(width);
}

function padLeft(text, width) {
  return String(text).padStart(width);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const config = loadComponents(parseScoring(path.join(REPO, 'evaluation', 'scoring.yml')));

  const selected = options.components.length === 0
    ? config.components
    : config.components.filter((c) => options.components.includes(c.id));
  if (selected.length === 0) throw new Error('no component matched');

  if (options.list) {
    for (const component of selected) {
      for (const caseDef of component.cases) {
        for (const name of caseDef.checks) {
          process.stdout.write(component.id + '.' + caseDef.id + '.' + name + '\n');
        }
      }
    }
    return 0;
  }

  const solutionPath = path.isAbsolute(options.solution) ? options.solution : path.join(REPO, options.solution);
  if (!fs.existsSync(solutionPath)) throw new Error('solution directory not found: ' + options.solution);

  const gateFailure = await runGates(options, config.gates);
  if (gateFailure !== null) {
    // NOT a score of zero. A gate stops the run before any requirement is
    // examined, so this result carries no information about how much of the
    // engine exists -- and reporting it as 0.00% invites exactly the wrong
    // conclusion, that a solution was measured and found empty.
    const block = [
      'THE SOLUTION DID NOT LAUNCH -- NO SCORE WAS PRODUCED',
      '',
      '  gate         ' + gateFailure.id + ' (' + gateFailure.reason + ')',
      '  requirement  ' + gateFailure.requirement,
      '  what failed  ' + gateFailure.detail,
    ];
    if (Array.isArray(gateFailure.stdout) && gateFailure.stdout.length > 0) {
      block.push('', '  stdout, which was not JSON:');
      for (const line of gateFailure.stdout) block.push('    ' + line);
    }
    if (Array.isArray(gateFailure.stderr) && gateFailure.stderr.length > 0) {
      block.push('', '  stderr:');
      for (const line of gateFailure.stderr) block.push('    ' + line);
    }
    block.push('',
      '  This is a FAILED SUBMISSION, not a score. Nothing below the gate ran,',
      '  so this run says nothing about which areas were built. It must not be',
      '  reported as a percentage, compared against a threshold, or archived as',
      '  a result. Fix the launch and run again.',
      '',
      'score: none (' + gateFailure.reason + ')');
    process.stdout.write(block.join('\n') + '\n');
    if (options.json !== null) {
      fs.writeFileSync(options.json, JSON.stringify({
        schema: 'arbiter/score/1',
        solution: options.solution,
        scored: false,
        outcome: 'gate-failed',
        score: null,
        gate: {
          id: gateFailure.id,
          reason: gateFailure.reason,
          requirement: gateFailure.requirement,
          detail: gateFailure.detail,
          stdout: gateFailure.stdout || [],
          stderr: gateFailure.stderr || [],
        },
        components: [],
        failures: [],
      }, null, 2) + '\n');
    }
    if (options.report !== null) {
      fs.writeFileSync(options.report, [
        '# Failure table: the solution did not launch', '',
        'No requirement was examined, so there is no failure table and no score.', '',
        '| | |', '|---|---|',
        '| gate | `' + gateFailure.id + '` |',
        '| reason | `' + gateFailure.reason + '` |',
        '| requirement | ' + gateFailure.requirement + ' |',
        '| what failed | ' + gateFailure.detail + ' |', '',
      ].join('\n') + '\n');
    }
    return 1;
  }

  const env = new Environment(REPO, options.solution);
  const tallies = [];
  const failures = [];

  try {
    for (const component of selected) {
      let passed = 0;
      let total = 0;
      const componentFailures = [];
      for (const caseDef of component.cases) {
        const results = await runCase(env, caseDef);
        for (const result of results) {
          total += 1;
          if (result.pass) passed += 1;
          else {
            failures.push(result);
            componentFailures.push(result);
          }
        }
      }
      tallies.push({
        id: component.id,
        title: component.title,
        weightUnits: component.weightUnits,
        weight: component.weight,
        passed,
        total,
        failures: componentFailures,
      });
      env.discardEngine(); // a fresh process for each component
    }
  } finally {
    env.destroy();
  }

  const units = scoreUnits(tallies);
  const lines = [];

  if (failures.length > 0) {
    lines.push('failing checks');
    for (const failure of failures) {
      lines.push('  ' + failure.id + (failure.note ? '  --  ' + failure.note : ''));
    }
    lines.push('');
  }

  const width = Math.max(24, ...tallies.map((t) => t.id.length));
  lines.push('  ' + pad('component', width) + padLeft('passed', 9) + padLeft('total', 8) +
    padLeft('weight', 9) + padLeft('earned', 9));
  lines.push('  ' + '-'.repeat(width + 35));
  let passedAll = 0;
  let totalAll = 0;
  for (const tally of tallies) {
    passedAll += tally.passed;
    totalAll += tally.total;
    const earned = tally.total === 0 ? 0 : (tally.weightUnits * tally.passed) / tally.total;
    lines.push('  ' + pad(tally.id, width) + padLeft(tally.passed, 9) + padLeft(tally.total, 8) +
      padLeft(tally.weight, 9) + padLeft(renderPercent(earned), 9));
  }
  lines.push('  ' + '-'.repeat(width + 35));
  lines.push('  ' + pad('total', width) + padLeft(passedAll, 9) + padLeft(totalAll, 8) +
    padLeft((selected.length === config.components.length ? '1.00' : '-'), 9) +
    padLeft(renderPercent(units), 9));

  if (failures.length > 0) {
    // How a reviewer should read the count above. A hundred failing checks can
    // be a hundred bugs or one missing subsystem, and the number alone does not
    // say which.
    lines.push('', '  how to read this', '');
    for (const tally of tallies) {
      if (tally.passed === tally.total) continue;
      lines.push('    ' + pad(tally.id, width) + diagnose(tally, tally.failures));
    }
    const causes = new Map();
    for (const failure of failures) {
      const cause = failure.cause || 'assertion';
      causes.set(cause, (causes.get(cause) || 0) + 1);
    }
    const ordered = Array.from(causes.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    lines.push('', '  failures by cause', '');
    for (const [cause, count] of ordered) {
      lines.push('    ' + pad(cause, 22) + padLeft(count, 5) + '   ' + (CAUSES[cause] || ''));
    }
    const independent = causes.get('assertion') || 0;
    const cases = new Set(failures.map((f) => splitCheckId(f.id).component + '.' + splitCheckId(f.id).caseId));
    lines.push('', '    ' + failures.length + ' failing checks, of which ' + independent +
      ' are wrong answers, across ' + cases.size + ' cases.');
  }

  lines.push('');
  lines.push('score ' + renderPercent(units) + '%');

  process.stdout.write(lines.join('\n') + '\n');

  if (options.report !== null) {
    fs.writeFileSync(options.report, renderFailureTable(options, tallies, failures, units));
  }

  if (options.json !== null) {
    fs.writeFileSync(options.json, JSON.stringify({
      schema: 'arbiter/score/1',
      solution: options.solution,
      score: renderPercent(units),
      components: tallies.map((t) => ({ id: t.id, passed: t.passed, total: t.total, weight: t.weight })),
      scored: true,
      outcome: 'scored',
      failures: failures.map((f) => ({ id: f.id, note: f.note, cause: f.cause || 'assertion' })),
    }, null, 2) + '\n');
  }

  if (options.require !== null && units < options.require * 100 - 1e-9) {
    process.stderr.write('required ' + options.require.toFixed(2) + '%, scored ' + renderPercent(units) + '%\n');
    return 1;
  }
  return failures.length === 0 ? 0 : 1;
}

main().then((code) => {
  process.exitCode = code;
}, (err) => {
  process.stderr.write('verifier: ' + (err && err.stack ? err.stack : String(err)) + '\n');
  process.exitCode = 2;
});
