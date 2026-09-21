'use strict';

const fs = require('fs');
const path = require('path');

const LIMIT_KEYS = ['cpu_ms', 'wall_ms', 'memory_kb', 'output_kb'];
const COMPARE_MODES = new Set(['exact', 'trim', 'tokens', 'float']);
const LANGUAGES = new Set(['python', 'node']);

class ManifestError extends Error {
  constructor(detail) {
    super(detail);
    this.code = 'E_MANIFEST';
  }
}

function bad(detail) {
  throw new ManifestError(detail);
}

function isPositiveInt(value) {
  return Number.isInteger(value) && value > 0;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Load and validate manifest.json (§3.1).
 *
 * Throws ManifestError (code E_MANIFEST) on anything the spec says to reject,
 * plus the type errors that make a field unusable. See DECISIONS.md D5.
 */
function loadManifest(bundle) {
  const manifestPath = path.join(bundle, 'manifest.json');
  let raw;
  try {
    raw = fs.readFileSync(manifestPath, 'utf8');
  } catch (err) {
    bad('manifest.json absent or unreadable');
  }

  let m;
  try {
    m = JSON.parse(raw);
  } catch (err) {
    bad('manifest.json unparseable');
  }
  if (!isPlainObject(m)) bad('manifest.json is not an object');

  if (m.version !== 1) bad('version must be 1');

  if (typeof m.language !== 'string' || !LANGUAGES.has(m.language)) bad('unknown language');
  if (typeof m.entry !== 'string' || m.entry.length === 0) bad('entry must be a non-empty string');

  // compare -------------------------------------------------------------
  const compareRaw = m.compare;
  if (!isPlainObject(compareRaw)) bad('compare must be an object');
  if (typeof compareRaw.mode !== 'string' || !COMPARE_MODES.has(compareRaw.mode)) {
    bad('unknown compare.mode');
  }
  const compare = { mode: compareRaw.mode, abs: 0, rel: 0 };
  if (compare.mode === 'float') {
    // Absent tolerances mean zero tolerance; see DECISIONS.md D6.
    if (compareRaw.abs !== undefined) {
      if (typeof compareRaw.abs !== 'number' || !Number.isFinite(compareRaw.abs) || compareRaw.abs < 0) {
        bad('compare.abs must be a non-negative finite number');
      }
      compare.abs = compareRaw.abs;
    }
    if (compareRaw.rel !== undefined) {
      if (typeof compareRaw.rel !== 'number' || !Number.isFinite(compareRaw.rel) || compareRaw.rel < 0) {
        bad('compare.rel must be a non-negative finite number');
      }
      compare.rel = compareRaw.rel;
    }
  }

  // limits --------------------------------------------------------------
  if (!isPlainObject(m.limits)) bad('limits must be an object');
  const baseLimits = {};
  for (const key of LIMIT_KEYS) {
    if (!isPositiveInt(m.limits[key])) bad('limits.' + key + ' must be a positive integer');
    baseLimits[key] = m.limits[key];
  }

  // interactor ----------------------------------------------------------
  let interactor = null;
  if (m.interactor !== undefined && m.interactor !== null) {
    if (typeof m.interactor !== 'string' || m.interactor.length === 0) {
      bad('interactor must be null or a file name');
    }
    interactor = m.interactor;
    if (!fs.existsSync(path.join(bundle, interactor))) bad('interactor file is absent');
  }

  // subtasks ------------------------------------------------------------
  if (!Array.isArray(m.subtasks) || m.subtasks.length === 0) bad('subtasks must be a non-empty array');

  const subtaskIds = new Set();
  const testIds = new Set();
  const subtasks = [];

  for (let i = 0; i < m.subtasks.length; i++) {
    const s = m.subtasks[i];
    if (!isPlainObject(s)) bad('subtask must be an object');
    if (typeof s.id !== 'string' || s.id.length === 0) bad('subtask id must be a non-empty string');
    if (subtaskIds.has(s.id)) bad('duplicate subtask id ' + s.id);
    subtaskIds.add(s.id);

    if (!Number.isInteger(s.weight) || s.weight < 0) bad('subtask weight must be a non-negative integer');

    if (!Array.isArray(s.requires)) bad('subtask requires must be an array');
    for (const req of s.requires) {
      if (typeof req !== 'string') bad('requires entry must be a string');
      // Must name a subtask appearing strictly earlier in the array.
      if (!subtaskIds.has(req) || req === s.id) bad('requires entry ' + req + ' is unknown or not earlier');
    }

    if (!Array.isArray(s.tests) || s.tests.length === 0) bad('subtask tests must be a non-empty array');
    for (const t of s.tests) {
      if (typeof t !== 'string' || t.length === 0) bad('test id must be a non-empty string');
      if (testIds.has(t)) bad('duplicate test id ' + t);
      testIds.add(t);
    }

    const limits = Object.assign({}, baseLimits);
    if (s.limits !== undefined) {
      if (!isPlainObject(s.limits)) bad('subtask limits must be an object');
      for (const key of Object.keys(s.limits)) {
        if (!LIMIT_KEYS.includes(key)) bad('unknown limit ' + key);
        if (!isPositiveInt(s.limits[key])) bad('limits.' + key + ' must be a positive integer');
        limits[key] = s.limits[key];
      }
    }

    subtasks.push({
      id: s.id,
      weight: s.weight,
      requires: s.requires.slice(),
      tests: s.tests.slice(),
      limits,
    });
  }

  const weightSum = subtasks.reduce((acc, s) => acc + s.weight, 0);
  if (weightSum !== 100) bad('weights sum to ' + weightSum + ', not 100');

  // Test files ----------------------------------------------------------
  // Every listed test needs a .in file. A test needs a .out file unless the
  // manifest names an interactor and the .out is absent, which is what makes
  // it interactive (§4.7).
  const tests = new Map();
  for (const s of subtasks) {
    for (const id of s.tests) {
      const inPath = path.join(bundle, 'tests', id + '.in');
      const outPath = path.join(bundle, 'tests', id + '.out');
      if (!fs.existsSync(inPath)) bad('test ' + id + ' has no .in file');
      const hasOut = fs.existsSync(outPath);
      if (!hasOut && interactor === null) bad('non-interactive test ' + id + ' has no .out file');
      tests.set(id, {
        id,
        subtask: s.id,
        inPath,
        outPath: hasOut ? outPath : null,
        interactive: !hasOut,
        limits: s.limits,
      });
    }
  }

  return {
    version: 1,
    language: m.language,
    entry: m.entry,
    compare,
    limits: baseLimits,
    interactor,
    subtasks,
    tests,
    maxScoreCents: weightSum * 100,
  };
}

module.exports = { loadManifest, ManifestError };
