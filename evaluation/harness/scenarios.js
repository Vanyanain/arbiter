'use strict';

const path = require('path');

const { scenarios } = require('../scenarios');

// Turning diagnostic results into scenario verdicts.
//
// A scenario names the cases it is built from. A case is already a workflow: it
// copies a bundle, drives the engine and asserts several properties of the
// result. The scenario passes only if every check in every one of its cases
// passed.
//
// The lint insists the cases partition exactly -- each case belongs to one
// scenario, every case belongs to one -- so nothing is scored twice and nothing
// escapes being scored.
//
// ROOT-CAUSE ATTRIBUTION is the other half of the job, and the reason this file
// is not four lines. One mistake can fail a dozen scenarios: an engine that
// writes a non-canonical report fails every scenario that compares report
// bytes. Reporting "12 scenarios failed" without saying they reduce to one
// cause invites the reader to count one defect twelve times, which is the
// specific objection a reviewer is right to raise. So every failed scenario
// carries the diagnostics that failed inside it, and the failures are clustered
// by the diagnostic signature they share.

/** Index the loaded diagnostic modules by "<component>.<case>". */
function buildCaseIndex(components) {
  const index = new Map();
  for (const component of components) {
    for (const caseDef of component.cases) {
      index.set(component.id + '.' + caseDef.id, {
        component: component.id,
        caseDef,
        checks: caseDef.checks.map((name) => component.id + '.' + caseDef.id + '.' + name),
      });
    }
  }
  return index;
}

/**
 * Check that the scenarios and the diagnostic cases line up exactly.
 * Returns a list of problems rather than throwing, so the lint can print all of
 * them at once.
 */
function validateScenarios(config, caseIndex) {
  const problems = [];
  const unscored = [];
  const groupIds = new Set(config.groups.map((g) => g.id));
  const seenScenarios = new Set();
  const claimedBy = new Map();

  for (const scenario of scenarios) {
    for (const field of ['id', 'group', 'title', 'workflow', 'cases']) {
      if (scenario[field] === undefined) {
        problems.push('scenario ' + (scenario.id || '<unnamed>') + ' is missing ' + field);
      }
    }
    if (seenScenarios.has(scenario.id)) problems.push('duplicate scenario id ' + scenario.id);
    seenScenarios.add(scenario.id);
    // A scenario whose group carries no weight is not an error: it is a
    // diagnostic-only workflow. Strict instances took over most of the scoring,
    // and the scenarios for the areas they can observe are kept because their
    // failure tables are still the clearest account of what broke.
    if (!groupIds.has(scenario.group)) unscored.push(scenario.id);
    if (!Array.isArray(scenario.cases) || scenario.cases.length === 0) {
      problems.push('scenario ' + scenario.id + ' is built from no cases');
      continue;
    }
    if (String(scenario.workflow || '').trim().length < 20) {
      problems.push('scenario ' + scenario.id + ' has no usable workflow description');
    }
    for (const name of scenario.cases) {
      if (!caseIndex.has(name)) {
        problems.push('scenario ' + scenario.id + ' names a case that does not exist: ' + name);
        continue;
      }
      if (claimedBy.has(name)) {
        problems.push('case ' + name + ' is claimed by both ' + claimedBy.get(name) +
          ' and ' + scenario.id);
        continue;
      }
      claimedBy.set(name, scenario.id);
    }
  }

  for (const name of caseIndex.keys()) {
    if (!claimedBy.has(name)) {
      problems.push('case ' + name + ' belongs to no scenario, so nothing it verifies is scored');
    }
  }

  for (const group of config.groups) {
    if (!scenarios.some((s) => s.group === group.id)) {
      problems.push('group ' + group.id + ' carries weight ' + group.weight + ' and has no scenarios');
    }
  }

  return { problems, claimedBy, unscored };
}

/**
 * Decide every scenario from the diagnostic results.
 *
 * @param {Map<string, object>} results checkId -> {pass, note, cause}
 * @param {Map<string, object>} caseIndex from buildCaseIndex
 */
function evaluateScenarios(config, caseIndex, results) {
  // Only the scenarios in the groups this run selected. A --group filter runs a
  // subset of the diagnostics, so scenarios outside it have nothing to be
  // decided from and must not appear as failures.
  const inScope = new Set(config.groups.map((g) => g.id));
  const decided = [];
  for (const scenario of scenarios) {
    if (!inScope.has(scenario.group)) continue;
    const failures = [];
    let checks = 0;
    for (const name of scenario.cases) {
      const entry = caseIndex.get(name);
      if (entry === undefined) continue;
      for (const id of entry.checks) {
        checks += 1;
        const result = results.get(id);
        if (result === undefined) {
          failures.push({ id, note: 'this check did not run', cause: 'not-reached' });
        } else if (!result.pass) {
          failures.push({ id, note: result.note, cause: result.cause || 'assertion' });
        }
      }
    }
    decided.push({
      scenario,
      pass: failures.length === 0,
      checks,
      failures,
      // The shortest honest statement of why this workflow does not work: the
      // first thing that broke inside it, named.
      reason: failures.length === 0 ? null
        : failures[0].id + (failures[0].note ? ' -- ' + failures[0].note : ''),
    });
  }

  const tallies = config.groups.map((group) => {
    const mine = decided.filter((d) => d.scenario.group === group.id);
    return {
      id: group.id,
      title: group.title,
      weight: group.weight,
      weightUnits: group.weightUnits,
      passed: mine.filter((d) => d.pass).length,
      total: mine.length,
      decided: mine,
    };
  });

  return { decided, tallies };
}

/**
 * Cluster failed scenarios by what actually broke.
 *
 * Two scenarios share a cause when they failed on the same diagnostic check.
 * The clusters are the root causes; their sizes are how far each one spread.
 * This is what stops a single non-canonical byte from being read as twelve
 * separate defects.
 */
function attributeCauses(decided) {
  const failed = decided.filter((d) => !d.pass);
  const byCheck = new Map();
  for (const entry of failed) {
    for (const failure of entry.failures) {
      if (!byCheck.has(failure.id)) {
        byCheck.set(failure.id, { id: failure.id, note: failure.note, cause: failure.cause, scenarios: [] });
      }
      byCheck.get(failure.id).scenarios.push(entry.scenario.id);
    }
  }

  // Greedy cover: take the check that explains the most still-unexplained
  // scenarios, then repeat. The result is the smallest readable set of causes
  // that accounts for every failed scenario, which is the number a reviewer
  // should be given.
  const unexplained = new Set(failed.map((d) => d.scenario.id));
  const causes = [];
  const candidates = Array.from(byCheck.values());
  while (unexplained.size > 0) {
    let best = null;
    let bestCovered = [];
    for (const candidate of candidates) {
      const covered = candidate.scenarios.filter((id) => unexplained.has(id));
      if (covered.length > bestCovered.length) {
        best = candidate;
        bestCovered = covered;
      }
    }
    if (best === null) break;
    for (const id of bestCovered) unexplained.delete(id);
    causes.push({ check: best.id, note: best.note, cause: best.cause, scenarios: bestCovered });
    candidates.splice(candidates.indexOf(best), 1);
  }

  return { causes, failedScenarios: failed.length, distinctChecks: byCheck.size };
}

module.exports = { scenarios, buildCaseIndex, validateScenarios, evaluateScenarios, attributeCauses };
