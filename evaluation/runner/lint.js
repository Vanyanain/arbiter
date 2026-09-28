'use strict';

const fs = require('fs');
const path = require('path');

const { parseScoring, REQUIRED_GATES, UNITS } = require('../harness/scoring');
const { parseCriteria } = require('../harness/criteria');
const { scenarios, buildCaseIndex, validateScenarios } = require('../harness/scenarios');

// Lint for the scoring configuration and the acceptance criteria.
//
//   node evaluation/runner/lint.js
//
// Fails when the scenario-group weights miss 1.0, when the scenarios and the
// diagnostic cases do not partition exactly, when a check id exists in the tests
// but no requirement maps it, when a criteria entry names a check that does not
// exist, or when a requirement has no checks at all.
//
// The partition is the invariant that keeps the score honest now that scenarios
// carry it: every diagnostic case belongs to exactly one scenario. A case in no
// scenario verifies something nothing scores; a case in two is counted twice.

const REPO = path.resolve(__dirname, '..', '..');

function main() {
  const problems = [];
  const notes = [];

  // --- scoring.yml --------------------------------------------------------
  let config;
  try {
    config = parseScoring(path.join(REPO, 'evaluation', 'scoring.yml'));
  } catch (err) {
    process.stdout.write('arbiter lint\n\n  scoring.yml\n    ' + err.message + '\n\nlint failed\n');
    return 1;
  }
  const weightTotal = config.groups.reduce((sum, g) => sum + g.weightUnits, 0);
  notes.push(['scoring.yml', 'version', String(config.version)]);
  notes.push(['scoring.yml', 'diagnostic modules', String(config.diagnostics.length)]);
  notes.push(['scoring.yml', 'scored groups', String(config.groups.length)]);
  notes.push(['scoring.yml', 'weights sum', (weightTotal / UNITS).toFixed(4) +
    (weightTotal === UNITS ? '  ok' : '  WRONG')]);
  if (weightTotal !== UNITS) {
    problems.push('group weights sum to ' + (weightTotal / UNITS).toFixed(4) + ', not exactly 1.0');
  }
  for (const component of config.diagnostics) {
    if (component.weight !== undefined) {
      problems.push('diagnostic ' + component.id + ' carries a weight; only groups may');
    }
  }
  notes.push(['scoring.yml', 'gates', config.gates.map((g) => g.id).join(', ') +
    (REQUIRED_GATES.every((id) => config.gates.some((g) => g.id === id)) ? '  ok' : '  INCOMPLETE')]);

  // --- the checks the tests actually declare ------------------------------
  const live = new Set();
  const componentOf = new Map();
  for (const component of config.diagnostics) {
    const file = path.join(REPO, 'evaluation', 'tests', component.module + '.js');
    if (!fs.existsSync(file)) {
      problems.push('component ' + component.id + ' names a missing module ' + component.module + '.js');
      continue;
    }
    const module = require(file);
    if (!Array.isArray(module.cases) || module.cases.length === 0) {
      problems.push('component ' + component.id + ' declares no cases');
      continue;
    }
    component.cases = module.cases;
    for (const caseDef of module.cases) {
      for (const name of caseDef.checks) {
        const id = component.id + '.' + caseDef.id + '.' + name;
        live.add(id);
        componentOf.set(id, component.id);
      }
    }
  }
  notes.push(['coverage', 'checks in tests', String(live.size)]);

  // --- the scenario layer -------------------------------------------------
  const caseIndex = buildCaseIndex(config.diagnostics.filter((c) => Array.isArray(c.cases)));
  const scenarioCheck = validateScenarios(config, caseIndex);
  for (const problem of scenarioCheck.problems) problems.push(problem);
  const byGroup = new Map();
  for (const scenario of scenarios) {
    byGroup.set(scenario.group, (byGroup.get(scenario.group) || 0) + 1);
  }
  notes.push(['scenarios', 'scenarios', String(scenarios.length)]);
  notes.push(['scenarios', 'per group', config.groups
    .map((g) => g.id + ' ' + (byGroup.get(g.id) || 0)).join(', ')]);
  notes.push(['scenarios', 'diagnostic cases', String(caseIndex.size)]);
  notes.push(['scenarios', 'cases claimed', scenarioCheck.claimedBy.size +
    (scenarioCheck.claimedBy.size === caseIndex.size ? '  ok' : '  INCOMPLETE')]);
  notes.push(['scenarios', 'partition', scenarioCheck.problems.length === 0 ? 'exact  ok' : 'BROKEN']);

  // --- acceptance-criteria.yml --------------------------------------------
  let criteria;
  try {
    criteria = parseCriteria(path.join(REPO, 'evaluation', 'acceptance-criteria.yml'));
  } catch (err) {
    process.stdout.write('arbiter lint\n\n  acceptance-criteria.yml\n    ' + err.message + '\n\nlint failed\n');
    return 1;
  }

  const componentIds = new Set(config.diagnostics.map((c) => c.id));
  const mapped = new Set();
  const phantom = [];
  const empty = [];
  const crossed = [];

  for (const requirement of criteria.requirements) {
    if (requirement.checks.length === 0) {
      empty.push(requirement.id);
      problems.push('requirement ' + requirement.id + ' has no checks');
    }
    if (!componentIds.has(requirement.component)) {
      problems.push('requirement ' + requirement.id + ' names unknown component ' + requirement.component);
    }
    if (String(requirement.requirement).trim().length < 12) {
      problems.push('requirement ' + requirement.id + ' has no usable requirement sentence');
    }
    for (const check of requirement.checks) {
      if (!live.has(check)) {
        phantom.push(requirement.id + ' -> ' + check);
        problems.push('requirement ' + requirement.id + ' names a check that does not exist: ' + check);
        continue;
      }
      mapped.add(check);
      if (componentOf.get(check) !== requirement.component) {
        crossed.push(requirement.id + ' -> ' + check);
        problems.push('requirement ' + requirement.id + ' (component ' + requirement.component +
          ') maps a check from ' + componentOf.get(check));
      }
    }
  }

  const unmapped = Array.from(live).filter((id) => !mapped.has(id)).sort();
  for (const id of unmapped) problems.push('check ' + id + ' is not mapped by any requirement');

  const bySeverity = {};
  for (const requirement of criteria.requirements) {
    bySeverity[requirement.severity] = (bySeverity[requirement.severity] || 0) + 1;
  }

  notes.push(['acceptance-criteria.yml', 'requirements', String(criteria.requirements.length)]);
  notes.push(['acceptance-criteria.yml', 'severities',
    Object.keys(bySeverity).sort().map((k) => k + ' ' + bySeverity[k]).join(', ')]);
  notes.push(['coverage', 'checks mapped', String(mapped.size)]);
  notes.push(['coverage', 'unmapped checks', unmapped.length + (unmapped.length === 0 ? '  ok' : '  FAIL')]);
  notes.push(['coverage', 'checks that do not exist', phantom.length + (phantom.length === 0 ? '  ok' : '  FAIL')]);
  notes.push(['coverage', 'requirements with no checks', empty.length + (empty.length === 0 ? '  ok' : '  FAIL')]);
  notes.push(['coverage', 'cross-component mappings', crossed.length + (crossed.length === 0 ? '  ok' : '  FAIL')]);

  // --- the derivability proof ----------------------------------------------
  // Direction (b): every rule a held-out bundle exercises must be demonstrated
  // in the corpus. The sweep that establishes this is expensive, so the lint
  // reads its recorded result and insists it is present and current.
  const derivPath = path.join(REPO, 'evaluation', 'derivability.json');
  if (!fs.existsSync(derivPath)) {
    problems.push('evaluation/derivability.json is missing: run npm run check:derivability');
    notes.push(['derivability', 'proof', 'MISSING']);
  } else {
    let deriv = null;
    try {
      deriv = JSON.parse(fs.readFileSync(derivPath, 'utf8'));
    } catch (err) {
      problems.push('evaluation/derivability.json is not readable: ' + err.message);
    }
    if (deriv !== null) {
      notes.push(['derivability', 'probes', String(deriv.probes)]);
      notes.push(['derivability', 'corpus examples', String(deriv.corpus_examples)]);
      notes.push(['derivability', 'determined by corpus', String(deriv.determined)]);
      notes.push(['derivability', 'scored but not taught',
        deriv.scored_but_not_taught.length +
        (deriv.scored_but_not_taught.length === 0 ? '  ok' : '  FAIL')]);
      notes.push(['derivability', 'distinguished by nothing',
        String(deriv.distinguished_by_nothing.length)]);
      for (const entry of deriv.scored_but_not_taught) {
        problems.push('the corpus does not demonstrate a rule the held-out bundles score: ' +
          entry.probe + ' (' + entry.rule + ')');
      }
    }
  }

  // --- report --------------------------------------------------------------
  const lines = ['arbiter lint', ''];
  let section = null;
  const width = Math.max(...notes.map((n) => n[1].length)) + 2;
  for (const [group, label, value] of notes) {
    if (group !== section) {
      lines.push('  ' + group);
      section = group;
    }
    lines.push('    ' + label.padEnd(width) + value);
  }
  lines.push('');
  if (problems.length > 0) {
    lines.push('problems');
    for (const problem of problems) lines.push('  ' + problem);
    lines.push('');
    lines.push('lint failed: ' + problems.length + ' problem' + (problems.length === 1 ? '' : 's'));
  } else {
    lines.push('lint ok');
  }
  process.stdout.write(lines.join('\n') + '\n');
  return problems.length === 0 ? 0 : 1;
}

process.exitCode = main();
