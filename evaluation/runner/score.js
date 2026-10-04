'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { parseScoring, scoreUnits, renderPercent } = require('../harness/scoring');
const { Environment, runCase } = require('../harness/check');
const { Engine } = require('../harness/engine');
const {
  scenarios: SCENARIOS, buildCaseIndex, validateScenarios, evaluateScenarios, attributeCauses,
} = require('../harness/scenarios');

// The hidden verifier.
//
//   node evaluation/runner/score.js [--solution <dir>] [--require <percent>]
//                                   [--group <id>]... [--list] [--list-scenarios]
//                                   [--json <file>] [--report <file>]
//
// TWO LAYERS. The atomic checks are DIAGNOSTICS: all of them run, all of them
// are reported, none of them carries weight. The SCENARIOS carry the score --
// one realistic workflow each, PASS or FAIL, passing only when every property
// the workflow needs holds at once. See scoring.yml for why the score moved.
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
    require: null, groups: [], diagnostics: [], list: false, listScenarios: false,
    json: null, report: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--solution') options.solution = argv[++i];
    else if (arg === '--require') options.require = Number(argv[++i]);
    else if (arg === '--group') options.groups.push(argv[++i]);
    // Kept so a single diagnostic module can still be run on its own while
    // developing. It produces no score: a subset of the diagnostics cannot
    // decide a scenario.
    else if (arg === '--diagnostic' || arg === '--component') options.diagnostics.push(argv[++i]);
    else if (arg === '--list') options.list = true;
    else if (arg === '--list-scenarios') options.listScenarios = true;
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

/** Load every diagnostic module's cases and check that the ids are well formed. */
function loadComponents(config) {
  const seenCheckIds = new Set();
  for (const component of config.diagnostics) {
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

/** The scenarios a run will decide, after any --group filter. */
function selectScenarios(config, options) {
  if (options.groups.length === 0) return config.groups;
  const chosen = config.groups.filter((g) => options.groups.includes(g.id));
  if (chosen.length === 0) throw new Error('no group matched');
  return chosen;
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

/** A gate failure, reported as the failed submission it is. */
function reportGateFailure(options, gateFailure) {
  // NOT a score of zero. A gate stops the run before any requirement is
  // examined, so this result carries no information about how much of the engine
  // exists -- and reporting it as 0.00% invites exactly the wrong conclusion,
  // that a solution was measured and found empty.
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
      schema: 'arbiter/score/2',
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
      groups: [],
      scenarios: [],
      root_causes: [],
      diagnostics: [],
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
}

/**
 * The report a reviewer reads instead of the check list.
 *
 * Scenarios first, because a failed scenario is a sentence about the engine.
 * Then the root causes, because one mistake can fail a dozen workflows and the
 * number a reviewer needs is the number of mistakes. Then the diagnostics, which
 * are the evidence for both.
 */
function renderFailureTable(options, tallies, diagnosticTallies, decided, attribution, failures, units) {
  const failed = decided.filter((d) => !d.pass);
  const diagnosticTotal = diagnosticTallies.reduce((n, t) => n + t.total, 0);
  const lines = [
    '# Scenario report', '',
    '- solution: `' + options.solution + '`',
    '- score: **' + renderPercent(units) + '%**',
    '- scenarios: ' + decided.filter((d) => d.pass).length + ' passed, ' + failed.length +
      ' failed, ' + decided.length + ' total',
    '- diagnostics: ' + (diagnosticTotal - failures.length) + ' passed, ' + failures.length +
      ' failed, ' + diagnosticTotal + ' total (not scored)',
    '',
    'The score is the scenarios. Each is one realistic workflow, PASS or FAIL,',
    'passing only when every property it needs holds at once. The atomic checks',
    'are diagnostics: they name what broke inside a failed workflow, and they',
    'carry no weight of their own.',
    '',
    'Read the root causes before counting the failures. One mistake can fail many',
    'workflows, and the number that matters is how many distinct mistakes there',
    'were.',
    '',
    '## Scored areas', '',
    '| area | passed | scenarios | weight | earned |',
    '|---|---|---|---|---|',
  ];
  for (const tally of tallies) {
    const earned = tally.total === 0 ? 0 : (tally.weightUnits * tally.passed) / tally.total;
    lines.push('| `' + tally.id + '` | ' + tally.passed + ' | ' + tally.total + ' | ' +
      tally.weight + ' | ' + renderPercent(earned) + ' |');
  }

  lines.push('', '## Root causes', '');
  if (failed.length === 0) {
    lines.push('None: every scenario passed.');
  } else {
    lines.push(failed.length + ' of ' + decided.length + ' scenarios failed, on **' +
      attribution.causes.length + ' distinct cause' + (attribution.causes.length === 1 ? '' : 's') +
      '**.', '', '| diagnostic | cause | scenarios it fails | what it says |', '|---|---|---|---|');
    for (const cause of attribution.causes) {
      lines.push('| `' + cause.check + '` | ' + cause.cause + ' | ' + cause.scenarios.length +
        ' | ' + String(cause.note || '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').slice(0, 200) + ' |');
    }
  }

  lines.push('', '## Every scenario', '');
  for (const tally of tallies) {
    lines.push('### ' + tally.id + ' (' + tally.passed + '/' + tally.total + ')', '');
    for (const entry of tally.decided) {
      lines.push('- ' + (entry.pass ? 'PASS' : '**FAIL**') + ' `' + entry.scenario.id + '` -- ' +
        entry.scenario.title);
      lines.push('  - workflow: ' + entry.scenario.workflow);
      if (!entry.pass) {
        lines.push('  - ' + entry.failures.length + ' of ' + entry.checks + ' diagnostics failed:');
        for (const failure of entry.failures.slice(0, 12)) {
          lines.push('    - `' + failure.id + '` [' + failure.cause + '] ' +
            String(failure.note || '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').slice(0, 200));
        }
        if (entry.failures.length > 12) {
          lines.push('    - ...and ' + (entry.failures.length - 12) + ' more');
        }
      }
    }
    lines.push('');
  }

  lines.push('## Diagnostics by area (not scored)', '',
    '| area | passed | total | what this says |', '|---|---|---|---|');
  for (const tally of diagnosticTallies) {
    lines.push('| `' + tally.id + '` | ' + tally.passed + ' | ' + tally.total + ' | ' +
      diagnose(tally, tally.failures) + ' |');
  }

  const causes = new Map();
  for (const failure of failures) {
    const cause = failure.cause || 'assertion';
    causes.set(cause, (causes.get(cause) || 0) + 1);
  }
  if (causes.size > 0) {
    lines.push('', '## Diagnostic failures by cause', '', '| cause | checks | what it means |', '|---|---|---|');
    for (const [cause, count] of Array.from(causes.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
      lines.push('| `' + cause + '` | ' + count + ' | ' + (CAUSES[cause] || '') + ' |');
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
  const caseIndex = buildCaseIndex(config.diagnostics);

  // The scenarios and the diagnostic cases must line up exactly before anything
  // runs: a case belonging to no scenario verifies nothing that is scored, and a
  // case in two scenarios is counted twice.
  const { problems } = validateScenarios(config, caseIndex);
  if (problems.length > 0) {
    throw new Error('the scenario layer does not line up with the diagnostics:\n  ' +
      problems.join('\n  '));
  }

  const selectedGroups = selectScenarios(config, options);
  const wholeRun = options.groups.length === 0 && options.diagnostics.length === 0;

  // Which diagnostic modules have to run.
  //
  // A WHOLE run runs all of them. The diagnostics are the failure table -- the
  // thing a reviewer reads to see which areas were not built -- and a table that
  // only covers the areas the scenario layer happens to weight is not that
  // table. Once the scenario groups were narrowed to recovery and scale, filtering
  // by "referenced by a selected scenario" silently dropped ten of twelve
  // components: 256 of the 316 checks never ran, and the areas they cover
  // reported nothing at all rather than reporting failure.
  //
  // Only an explicit --group or --component filter narrows the set, because there
  // the caller has asked for one area and is not reading the table.
  const wantedCases = new Set(SCENARIOS
    .filter((scenario) => selectedGroups.some((g) => g.id === scenario.group))
    .flatMap((scenario) => scenario.cases));
  const selectedDiagnostics = config.diagnostics.filter((component) => {
    if (options.diagnostics.length > 0) return options.diagnostics.includes(component.id);
    if (wholeRun) return true;
    return component.cases.some((caseDef) => wantedCases.has(component.id + '.' + caseDef.id));
  });
  if (selectedDiagnostics.length === 0) throw new Error('no diagnostic module matched');

  if (options.list) {
    for (const component of selectedDiagnostics) {
      for (const caseDef of component.cases) {
        for (const name of caseDef.checks) {
          process.stdout.write(component.id + '.' + caseDef.id + '.' + name + '\n');
        }
      }
    }
    return 0;
  }

  if (options.listScenarios) {
    for (const group of selectedGroups) {
      for (const scenario of SCENARIOS.filter((x) => x.group === group.id)) {
        process.stdout.write(group.id + '/' + scenario.id + '\n');
      }
    }
    return 0;
  }

  const solutionPath = path.isAbsolute(options.solution) ? options.solution : path.join(REPO, options.solution);
  if (!fs.existsSync(solutionPath)) throw new Error('solution directory not found: ' + options.solution);

  const gateFailure = await runGates(options, config.gates);
  if (gateFailure !== null) {
    reportGateFailure(options, gateFailure);
    return 1;
  }

  // --- the diagnostic layer -------------------------------------------------
  const env = new Environment(REPO, options.solution);
  const results = new Map();
  const diagnosticTallies = [];
  const failures = [];

  try {
    for (const component of selectedDiagnostics) {
      let passed = 0;
      let total = 0;
      const componentFailures = [];
      for (const caseDef of component.cases) {
        // Skip a case no selected scenario is built from, so --group is cheap.
        // A WHOLE run skips nothing: see the note on selectedDiagnostics. This is
        // the second of the two filters that has to agree -- selecting the
        // component is not enough, and with only this one left the ten restored
        // components reported "0 / 0 no checks ran", which reads like a pass.
        if (!wholeRun && !options.diagnostics.length &&
            !wantedCases.has(component.id + '.' + caseDef.id)) continue;
        const caseResults = await runCase(env, caseDef);
        for (const result of caseResults) {
          results.set(result.id, result);
          total += 1;
          if (result.pass) passed += 1;
          else {
            failures.push(result);
            componentFailures.push(result);
          }
        }
      }
      diagnosticTallies.push({
        id: component.id,
        title: component.title,
        passed,
        total,
        failures: componentFailures,
      });
      env.discardEngine(); // a fresh process for each module
    }
  } finally {
    env.destroy();
  }

  // --- the scored layer -----------------------------------------------------
  const scoringConfig = Object.assign({}, config, { groups: selectedGroups });
  const { decided, tallies } = evaluateScenarios(scoringConfig, caseIndex, results);
  const attribution = attributeCauses(decided);
  // --- strict instances ----------------------------------------------------
  // The dominant share. The oracle's answers are cached, so this is one sweep.
  const baselinePath = path.join(REPO, config.strict.baseline);
  let strictResult = null;
  if (!fs.existsSync(baselinePath)) {
    throw new Error('the instance baseline is missing at ' + config.strict.baseline +
      '; build it with: node evaluation/runner/strict.js --count ' + config.strict.count +
      ' --seed ' + config.strict.seed + ' --baseline ' + config.strict.baseline);
  }
  const strictJson = path.join(os.tmpdir(), 'arbiter-strict-' + process.pid + '.json');
  const strictRun = spawnSync('node', [
    path.join(REPO, 'evaluation', 'runner', 'strict.js'),
    '--count', String(config.strict.count), '--seed', String(config.strict.seed),
    '--use-baseline', baselinePath, '--solution', solutionPath, '--json', strictJson,
  ], { cwd: REPO, encoding: 'utf8', timeout: 3600000 });
  try {
    strictResult = JSON.parse(fs.readFileSync(strictJson, 'utf8')).results[0];
  } catch (err) {
    throw new Error('the strict runner produced no result: ' +
      (strictRun.stderr || '').split('\n').slice(-4).join(' '));
  }
  fs.rmSync(strictJson, { force: true });

  const strictUnits = strictResult.scored === 0 ? 0
    : (config.strict.weightUnits * strictResult.passed) / strictResult.scored;
  const units = scoreUnits(tallies) + strictUnits;

  const lines = [];
  const width = Math.max(14, ...tallies.map((t) => t.id.length));

  lines.push('  ' + pad('scored area', width) + padLeft('passed', 9) + padLeft('of', 12) +
    padLeft('weight', 9) + padLeft('earned', 9));
  lines.push('  ' + pad('strict instances', width) + padLeft(strictResult.passed, 9) +
    padLeft(strictResult.scored, 12) + padLeft(config.strict.weight, 9) +
    padLeft(renderPercent(strictUnits), 9));
  lines.push('  ' + '-'.repeat(width + 39));
  let passedAll = 0;
  let totalAll = 0;
  for (const tally of tallies) {
    passedAll += tally.passed;
    totalAll += tally.total;
    const earned = tally.total === 0 ? 0 : (tally.weightUnits * tally.passed) / tally.total;
    lines.push('  ' + pad(tally.id, width) + padLeft(tally.passed, 9) + padLeft(tally.total, 12) +
      padLeft(tally.weight, 9) + padLeft(renderPercent(earned), 9));
  }
  lines.push('  ' + '-'.repeat(width + 39));
  lines.push('  ' + pad('total', width) + padLeft(passedAll + strictResult.passed, 9) +
    padLeft(totalAll + strictResult.scored, 12) +
    padLeft(wholeRun ? '1.00' : '-', 9) + padLeft(renderPercent(units), 9));

  if (strictResult.defects.length > 0) {
    lines.push('', '  instance defects, by what differs', '');
    for (const defect of strictResult.defects.slice(0, 12)) {
      lines.push('    ' + String(defect.instances.length).padStart(4) + '  ' +
        defect.signature.join(' | '));
    }
    if (strictResult.defects.length > 12) {
      lines.push('    ...and ' + (strictResult.defects.length - 12) + ' more signatures');
    }
    lines.push('', '  instance failures by density', '');
    for (const row of strictResult.histogram) {
      if (row.scored === 0) continue;
      lines.push('    ' + String(row.density).padStart(4) + ' features  ' +
        String(row.failed).padStart(4) + ' / ' + String(row.scored).padStart(4) +
        (100 * row.failed / row.scored).toFixed(0).padStart(7) + '%');
    }
  }

  const failed = decided.filter((d) => !d.pass);
  if (failed.length > 0) {
    lines.push('', '  scenarios that failed', '');
    for (const entry of failed) {
      lines.push('    ' + entry.scenario.group + '/' + entry.scenario.id);
      lines.push('      ' + entry.scenario.title);
      lines.push('      ' + entry.failures.length + ' of ' + entry.checks +
        ' diagnostics failed; first: ' + entry.reason);
    }

    // What it all reduces to. One mistake can fail a dozen workflows, and a
    // reviewer needs the number of mistakes, not the number of workflows.
    lines.push('', '  root causes', '');
    for (const cause of attribution.causes) {
      lines.push('    ' + cause.check + '  [' + cause.cause + ']');
      lines.push('      ' + String(cause.note || '').replace(/\s+/g, ' ').slice(0, 160));
      lines.push('      fails ' + cause.scenarios.length + ' scenario' +
        (cause.scenarios.length === 1 ? '' : 's') + ': ' + cause.scenarios.join(', '));
    }
    lines.push('', '    ' + failed.length + ' of ' + decided.length + ' scenarios failed, on ' +
      attribution.causes.length + ' distinct cause' + (attribution.causes.length === 1 ? '' : 's') +
      '. ' + failures.length + ' of ' +
      diagnosticTallies.reduce((n, t) => n + t.total, 0) + ' diagnostics failed.');
  }

  lines.push('', '  diagnostics (not scored)', '');
  const dWidth = Math.max(14, ...diagnosticTallies.map((t) => t.id.length));
  for (const tally of diagnosticTallies) {
    lines.push('    ' + pad(tally.id, dWidth) + padLeft(tally.passed, 6) + ' /' +
      padLeft(tally.total, 5) + '   ' + diagnose(tally, tally.failures));
  }

  lines.push('');
  lines.push('score ' + renderPercent(units) + '%');
  process.stdout.write(lines.join('\n') + '\n');

  if (options.report !== null) {
    fs.writeFileSync(options.report,
      renderFailureTable(options, tallies, diagnosticTallies, decided, attribution, failures, units));
  }

  if (options.json !== null) {
    fs.writeFileSync(options.json, JSON.stringify({
      schema: 'arbiter/score/2',
      solution: options.solution,
      scored: true,
      outcome: 'scored',
      score: renderPercent(units),
      scenarios_passed: passedAll,
      scenarios_total: totalAll,
      strict: {
        weight: config.strict.weight,
        passed: strictResult.passed,
        scored: strictResult.scored,
        defects: strictResult.defects,
        histogram: strictResult.histogram,
      },
      groups: tallies.map((t) => ({
        id: t.id, passed: t.passed, total: t.total, weight: t.weight,
      })),
      scenarios: decided.map((d) => ({
        id: d.scenario.id,
        group: d.scenario.group,
        title: d.scenario.title,
        pass: d.pass,
        checks: d.checks,
        failed_checks: d.failures.map((f) => f.id),
        reason: d.reason,
      })),
      root_causes: attribution.causes.map((c) => ({
        check: c.check, cause: c.cause, note: c.note, scenarios: c.scenarios,
      })),
      // The atomic layer, kept in full: it is the diagnosis, not the score.
      diagnostics: diagnosticTallies.map((t) => ({ id: t.id, passed: t.passed, total: t.total })),
      failures: failures.map((f) => ({ id: f.id, note: f.note, cause: f.cause || 'assertion' })),
    }, null, 2) + '\n');
  }

  if (options.require !== null && units < options.require * 100 - 1e-9) {
    process.stderr.write('required ' + options.require.toFixed(2) + '%, scored ' + renderPercent(units) + '%\n');
    return 1;
  }
  return failed.length === 0 ? 0 : 1;
}

main().then((code) => {
  process.exitCode = code;
}, (err) => {
  process.stderr.write('verifier: ' + (err && err.stack ? err.stack : String(err)) + '\n');
  process.exitCode = 2;
});
