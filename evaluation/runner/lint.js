'use strict';

const fs = require('fs');
const path = require('path');

const { parseScoring, REQUIRED_GATES, UNITS } = require('../harness/scoring');
const { parseCriteria } = require('../harness/criteria');

// Lint for the scoring configuration and the acceptance criteria.
//
//   node evaluation/runner/lint.js
//
// Fails when the component weights miss 1.0, when a check id exists in the
// tests but no requirement maps it, when a criteria entry names a check that
// does not exist, or when a requirement has no checks at all. The first keeps
// the score meaningful; the other three keep the suite honest about what it
// actually verifies.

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
  const weightTotal = config.components.reduce((sum, c) => sum + c.weightUnits, 0);
  notes.push(['scoring.yml', 'components', String(config.components.length)]);
  notes.push(['scoring.yml', 'weights sum', (weightTotal / UNITS).toFixed(4) +
    (weightTotal === UNITS ? '  ok' : '  WRONG')]);
  if (weightTotal !== UNITS) {
    problems.push('component weights sum to ' + (weightTotal / UNITS).toFixed(4) + ', not exactly 1.0');
  }
  notes.push(['scoring.yml', 'gates', config.gates.map((g) => g.id).join(', ') +
    (REQUIRED_GATES.every((id) => config.gates.some((g) => g.id === id)) ? '  ok' : '  INCOMPLETE')]);

  // --- the checks the tests actually declare ------------------------------
  const live = new Set();
  const componentOf = new Map();
  for (const component of config.components) {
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
    for (const caseDef of module.cases) {
      for (const name of caseDef.checks) {
        const id = component.id + '.' + caseDef.id + '.' + name;
        live.add(id);
        componentOf.set(id, component.id);
      }
    }
  }
  notes.push(['coverage', 'checks in tests', String(live.size)]);

  // --- acceptance-criteria.yml --------------------------------------------
  let criteria;
  try {
    criteria = parseCriteria(path.join(REPO, 'evaluation', 'acceptance-criteria.yml'));
  } catch (err) {
    process.stdout.write('arbiter lint\n\n  acceptance-criteria.yml\n    ' + err.message + '\n\nlint failed\n');
    return 1;
  }

  const componentIds = new Set(config.components.map((c) => c.id));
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
