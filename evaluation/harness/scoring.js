'use strict';

const fs = require('fs');

const { parseSimpleYaml } = require('./yaml');

// scoring.yml: the ten scored components, their weights, and the two gates
// that zero a run outright rather than scattering failures across checks.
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

  if (document.version !== '1') throw new Error('scoring.yml version must be 1');
  const components = document.components;
  if (!Array.isArray(components) || components.length === 0) {
    throw new Error('scoring.yml lists no components');
  }

  let total = 0;
  const seen = new Set();
  for (const component of components) {
    for (const field of ['id', 'module', 'title', 'weight']) {
      if (component[field] === undefined) throw new Error('component is missing ' + field);
    }
    if (seen.has(component.id)) throw new Error('duplicate component id ' + component.id);
    seen.add(component.id);
    component.weightUnits = decimalToUnits(component.weight);
    total += component.weightUnits;
  }
  if (total !== UNITS) {
    throw new Error('scoring.yml weights sum to ' + (total / UNITS).toFixed(4) + ', not exactly 1.0');
  }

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

  return { version: 1, components, gates, weightUnits: total };
}

/**
 * Score = sum over components of weight * (checks passed / checks in that
 * component), returned in ten-thousandths so an all-pass run is exactly 10000.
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
