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
//                                   [--component <id>]... [--list] [--json <file>]
//
// Launches the solution only through app-setup/start.sh, speaks only the
// protocol from instruction.md section 2, and asserts only on what the
// solution writes to disk and answers on stdout. Nothing here imports, reads
// or executes solution code.
//
// Output is deterministic: no timings, no temporary paths, no process ids, and
// checks are reported in a fixed order.

const REPO = path.resolve(__dirname, '..', '..');

function parseArgs(argv) {
  const options = { solution: process.env.ARBITER_SOLUTION_DIR || 'reference', require: null, components: [], list: false, json: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--solution') options.solution = argv[++i];
    else if (arg === '--require') options.require = Number(argv[++i]);
    else if (arg === '--component') options.components.push(argv[++i]);
    else if (arg === '--list') options.list = true;
    else if (arg === '--json') options.json = argv[++i];
    else throw new Error('unknown argument: ' + arg);
  }
  return options;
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

/**
 * Gates run before any check.
 *
 * A solution that will not build, or that never answers, would otherwise
 * produce a page of unrelated check failures that say nothing about what went
 * wrong. Either one ends the run at zero with a single named reason.
 *
 * @returns {Promise<null|{id:string, reason:string, requirement:string, detail:string}>}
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
      if (result.error !== undefined && result.error !== null) {
        return Object.assign({}, gate, { detail: 'app-setup/build.sh could not be run' });
      }
      if (result.signal) {
        return Object.assign({}, gate, { detail: 'app-setup/build.sh was killed by ' + result.signal });
      }
      if (result.status !== 0) {
        return Object.assign({}, gate, { detail: 'app-setup/build.sh exited ' + result.status });
      }
    } else if (gate.id === 'liveness') {
      const attempts = gate.attempts || 1;
      let answered = false;
      for (let attempt = 0; attempt < attempts && !answered; attempt++) {
        const engine = Engine.start(REPO, options.solution, 'gate');
        try {
          const { body } = await engine.call({ op: 'ping' }, gate.timeoutMs || 30000);
          if (body !== null && typeof body === 'object') answered = true;
        } catch (err) {
          answered = false;
        }
        engine.kill();
      }
      if (!answered) {
        return Object.assign({}, gate, {
          detail: 'no JSON response to ping in ' + attempts + ' attempt' + (attempts === 1 ? '' : 's'),
        });
      }
    }
  }
  return null;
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
    const block = [
      'gate failed: ' + gateFailure.reason,
      '  ' + gateFailure.requirement,
      '  ' + gateFailure.detail,
      '',
      'score 0.00%',
    ];
    process.stdout.write(block.join('\n') + '\n');
    if (options.json !== null) {
      fs.writeFileSync(options.json, JSON.stringify({
        schema: 'arbiter/score/1',
        solution: options.solution,
        score: '0.00',
        gate: { id: gateFailure.id, reason: gateFailure.reason, detail: gateFailure.detail },
        components: [],
        failures: [],
      }, null, 2) + '\n');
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
      for (const caseDef of component.cases) {
        const results = await runCase(env, caseDef);
        for (const result of results) {
          total += 1;
          if (result.pass) passed += 1;
          else failures.push(result);
        }
      }
      tallies.push({
        id: component.id,
        title: component.title,
        weightUnits: component.weightUnits,
        weight: component.weight,
        passed,
        total,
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
  lines.push('');
  lines.push('score ' + renderPercent(units) + '%');

  process.stdout.write(lines.join('\n') + '\n');

  if (options.json !== null) {
    fs.writeFileSync(options.json, JSON.stringify({
      schema: 'arbiter/score/1',
      solution: options.solution,
      score: renderPercent(units),
      components: tallies.map((t) => ({ id: t.id, passed: t.passed, total: t.total, weight: t.weight })),
      failures: failures.map((f) => ({ id: f.id, note: f.note })),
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
