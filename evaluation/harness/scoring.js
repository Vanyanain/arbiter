'use strict';

const fs = require('fs');

const { parseSimpleYaml } = require('./yaml');

// scoring.yml: the diagnostic modules, the scored scenario groups and their
// weights, and the two gates that produce no score at all rather than
// scattering failures across checks.
//
// Weights are carried as integer ten-thousandths, so "sums to exactly 1.0" is
// an exact check rather than a floating-point hope.

const UNITS = 10000;
const REQUIRED_GATES = ['build', 'liveness'];

/** "0.14" -> 1400, exactly, without going through a binary float. */
function decimalToUnits(text) {
  const match = /^([0-9]+)(?:\.([0-9]{1,4}))?$/.exec(String(text).trim());
  if (match === null) throw new Error('weight is not a plain decimal: ' + text);
  const whole = Number(match[1]);
  const fraction = (match[2] || '').padEnd(4, '0');
  return whole * UNITS + Number(fraction);
}

function parseScoring(file) {
  const document = parseSimpleYaml(fs.readFileSync(file, 'utf8'), 'scoring.yml');

  if (document.version !== '3') {
    throw new Error('scoring.yml version must be 3 (v1 scored the atomic checks, v2 the ' +
      'scenarios; the score is now strict instances plus the two areas artifact bytes ' +
      'cannot express)');
  }

  // --- the diagnostic layer ------------------------------------------------
  const diagnostics = document.diagnostics;
  if (!Array.isArray(diagnostics) || diagnostics.length === 0) {
    throw new Error('scoring.yml lists no diagnostics');
  }
  const diagnosticIds = new Set();
  for (const diagnostic of diagnostics) {
    for (const field of ['id', 'module', 'title']) {
      if (diagnostic[field] === undefined) throw new Error('diagnostic is missing ' + field);
    }
    if (diagnosticIds.has(diagnostic.id)) throw new Error('duplicate diagnostic id ' + diagnostic.id);
    diagnosticIds.add(diagnostic.id);
  }

  // --- strict instances ----------------------------------------------------
  for (const field of ['strict_weight', 'strict_count', 'strict_seed', 'strict_baseline']) {
    if (document[field] === undefined) throw new Error('scoring.yml is missing ' + field);
  }
  const strict = {
    weight: document.strict_weight,
    count: Number(document.strict_count),
    seed: Number(document.strict_seed),
    baseline: document.strict_baseline,
    weightUnits: decimalToUnits(document.strict_weight),
  };

  // --- the scored layer ----------------------------------------------------
  const groups = document.groups;
  if (!Array.isArray(groups) || groups.length === 0) throw new Error('scoring.yml lists no groups');
  let total = strict.weightUnits;
  const groupIds = new Set();
  for (const group of groups) {
    for (const field of ['id', 'title', 'weight']) {
      if (group[field] === undefined) throw new Error('group is missing ' + field);
    }
    if (groupIds.has(group.id)) throw new Error('duplicate group id ' + group.id);
    groupIds.add(group.id);
    group.weightUnits = decimalToUnits(group.weight);
    total += group.weightUnits;
  }
  if (total !== UNITS) {
    throw new Error('scoring.yml weights sum to ' + (total / UNITS).toFixed(4) +
      ', not exactly 1.0 (strict ' + strict.weight + ' plus ' + groups.length + ' groups)');
  }

  // The prose states a shape; these markers restate it in a checkable form. A
  // configuration that is internally consistent but does not implement what the
  // file says it does is the failure that reaches a reviewer silently.
  const declared = new Map();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = /^#\s+LAYER\s+(\S+)\s+([0-9.]+)\s*$/.exec(line);
    if (match !== null) declared.set(match[1], match[2]);
  }
  const implemented = new Map([['strict', String(strict.weight)]]
    .concat(groups.map((g) => [g.id, String(g.weight)])));
  const shapeProblems = [];
  for (const [name, weight] of declared) {
    if (!implemented.has(name)) shapeProblems.push('the prose declares a layer ' + name + ' that the config does not define');
    else if (implemented.get(name) !== weight) {
      shapeProblems.push('the prose declares ' + name + ' at ' + weight +
        ' and the config implements ' + implemented.get(name));
    }
  }
  for (const [name] of implemented) {
    if (!declared.has(name)) shapeProblems.push('the config defines a layer ' + name + ' the prose never declares');
  }
  if (declared.size === 0) shapeProblems.push('the file declares no LAYER lines, so its prose cannot be checked');

  // --- gates ---------------------------------------------------------------
  const gates = document.gates;
  if (!Array.isArray(gates)) throw new Error('scoring.yml declares no gates');
  const gateIds = new Set();
  for (const gate of gates) {
    for (const field of ['id', 'reason', 'requirement']) {
      if (gate[field] === undefined) throw new Error('gate is missing ' + field);
    }
    if (gateIds.has(gate.id)) throw new Error('duplicate gate id ' + gate.id);
    gateIds.add(gate.id);
    if (gate.timeout_ms !== undefined) gate.timeoutMs = Number(gate.timeout_ms);
    if (gate.attempts !== undefined) gate.attempts = Number(gate.attempts);
  }
  for (const required of REQUIRED_GATES) {
    if (!gateIds.has(required)) throw new Error('scoring.yml is missing the ' + required + ' gate');
  }

  return { version: 3, diagnostics, strict, groups, gates, weightUnits: total, shapeProblems };
}

/**
 * Score = sum over groups of weight x (scenarios passed / scenarios in group),
 * in ten-thousandths, so a run that passes every scenario is exactly 10000.
 *
 * A scenario is PASS or FAIL. There is no partial credit inside one, and that is
 * the point: a workflow that does not work does not half work.
 */
function scoreUnits(tallies) {
  let units = 0;
  for (const tally of tallies) {
    if (tally.total === 0) continue;
    units += (tally.weightUnits * tally.passed) / tally.total;
  }
  return units;
}

function renderPercent(units) {
  return (units / 100).toFixed(2);
}

module.exports = { parseScoring, scoreUnits, renderPercent, decimalToUnits, UNITS, REQUIRED_GATES };
