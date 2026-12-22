'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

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
  // The gap that let a stale weights block through: the file said one thing and
  // implemented another, and every internal check passed because the block was
  // consistent with itself. The prose now restates its shape in LAYER lines and
  // the parser compares them against what is actually defined.
  for (const problem of config.shapeProblems || []) {
    problems.push('scoring.yml says one thing and implements another: ' + problem);
  }
  notes.push(['scoring.yml', 'declared shape',
    (config.shapeProblems || []).length === 0 ? 'matches the config  ok' : 'MISMATCH']);
  notes.push(['scoring.yml', 'strict instances',
    config.strict.weight + ' over ' + config.strict.count + ' instances, seed ' + config.strict.seed]);

  const weightTotal = config.strict.weightUnits +
    config.groups.reduce((sum, g) => sum + g.weightUnits, 0);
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
  notes.push(['scenarios', 'scored / diagnostic-only',
    (scenarios.length - scenarioCheck.unscored.length) + ' / ' + scenarioCheck.unscored.length]);

  // Can the scorer actually produce a number from this configuration? A config
  // that parses but cannot be scored is a config that fails at the worst moment.
  const baseline = path.join(REPO, config.strict.baseline);
  if (!fs.existsSync(baseline)) {
    problems.push('the instance baseline named by scoring.yml does not exist: ' + config.strict.baseline);
    notes.push(['scoring.yml', 'instance baseline', 'MISSING']);
  } else {
    let cached = null;
    try {
      cached = JSON.parse(fs.readFileSync(baseline, 'utf8'));
    } catch (err) {
      problems.push('the instance baseline is not readable: ' + err.message);
    }
    if (cached !== null) {
      const generator = crypto.createHash('sha256')
        .update(fs.readFileSync(path.join(REPO, 'evaluation', 'runner', 'instances.js'))).digest('hex');
      const srcDir = path.join(REPO, 'reference', 'src');
      const reference = crypto.createHash('sha256').update(Buffer.concat(
        fs.readdirSync(srcDir).sort().map((n) => fs.readFileSync(path.join(srcDir, n))))).digest('hex');
      const stale = [];
      if (cached.seed !== config.strict.seed) stale.push('seed');
      if (cached.count < config.strict.count) stale.push('instance count');
      if (cached.generator !== generator) stale.push('the generator');
      if (cached.reference !== reference) stale.push('the reference');
      for (const what of stale) {
        problems.push('the instance baseline is stale: ' + what + ' changed since it was built');
      }
      notes.push(['scoring.yml', 'instance baseline',
        stale.length === 0 ? cached.count + ' instances, current  ok' : 'STALE (' + stale.join(', ') + ')']);
    }
  }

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

  // --- the mutants --------------------------------------------------------
  // A mutant's declared killer must name a check that EXISTS. Rename a check
  // and the mutant is left pointing at nothing; its killer can never fire, so
  // the mutant reads as surviving -- which the sweep reports as a verifier
  // defect, at the one place a verifier defect would be most alarming. That is
  // exactly what C27 caused: cost_under_1_5x was renamed and M16 began
  // reporting as a survivor while the check that replaced it was catching it
  // correctly all along.
  const { mutants } = require('../mutants');
  let danglingKillers = 0;
  for (const mutant of mutants) {
    for (const id of mutant.kills || []) {
      if (!live.has(id)) {
        danglingKillers += 1;
        problems.push('mutant ' + mutant.id + ' declares killer ' + id
          + ', which is not a check that exists');
      }
    }
  }
  notes.push(['mutants', 'declared', String(mutants.length)]);
  notes.push(['mutants', 'killers that do not exist',
    danglingKillers + (danglingKillers === 0 ? '  ok' : '  FAIL')]);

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
      notes.push(['derivability', 'taught by the spec',
        String((deriv.taught_by_spec || []).length)]);
      for (const entry of (deriv.broken_spec_claims || [])) {
        problems.push('a probe claims the specification teaches its rule and names a sentence ' +
          'the specification does not contain: ' + entry.probe);
      }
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
