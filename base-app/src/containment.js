'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { sortByBytes } = require('./canonical');

// Containment (§4.4). A digest of every path under a bundle root, excluding a
// set of top-level names — out/ for the real bundle, scratch/ for the per-test
// bundle copy a submission actually runs against.

function hashFile(absolute) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(absolute, 'r');
  try {
    const buf = Buffer.allocUnsafe(65536);
    for (;;) {
      const read = fs.readSync(fd, buf, 0, buf.length, null);
      if (read <= 0) break;
      hash.update(buf.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/**
 * Digest every path under `root`, keyed by bundle-relative POSIX path.
 * Relative keys keep report.json machine-independent (DECISIONS.md D11).
 *
 * @param {string} root
 * @param {string[]} excludeTop top-level names to skip
 */
function snapshot(root, excludeTop) {
  const state = new Map();
  walk(root, '', state, new Set(excludeTop || ['out']));
  return state;
}

// Interpreter bytecode caches are never part of a submission's contained
// state: a compile check or an import writes them, and counting them would
// report a violation no submission committed (DECISIONS.md D33).
function isBytecode(name) {
  return name === '__pycache__' || name.endsWith('.pyc') || name.endsWith('.pyo');
}

function walk(root, relative, state, excludeTop) {
  let entries;
  try {
    entries = fs.readdirSync(path.join(root, relative), { withFileTypes: true });
  } catch (err) {
    return;
  }
  for (const entry of entries) {
    const rel = relative === '' ? entry.name : relative + '/' + entry.name;
    if (relative === '' && excludeTop.has(entry.name)) continue; // engine-owned
    if (isBytecode(entry.name)) continue;
    const absolute = path.join(root, rel);
    if (entry.isSymbolicLink()) {
      let target = '';
      try {
        target = fs.readlinkSync(absolute);
      } catch (err) {
        target = '<unreadable>';
      }
      state.set(rel, 'l:' + target);
    } else if (entry.isDirectory()) {
      state.set(rel, 'd:');
      walk(root, rel, state, excludeTop);
    } else if (entry.isFile()) {
      try {
        state.set(rel, 'f:' + hashFile(absolute));
      } catch (err) {
        state.set(rel, 'f:<unreadable>');
      }
    } else {
      state.set(rel, 'o:');
    }
  }
}

/** Paths created, deleted or modified between two snapshots, byte-sorted. */
function diffSnapshots(before, after) {
  const changed = [];
  for (const [rel, digest] of before) {
    const now = after.get(rel);
    if (now === undefined || now !== digest) changed.push(rel);
  }
  for (const rel of after.keys()) {
    if (!before.has(rel)) changed.push(rel);
  }
  return sortByBytes(changed);
}

/** A single digest over a whole snapshot, used as the journal's fingerprint. */
function snapshotDigest(state) {
  const hash = crypto.createHash('sha256');
  for (const rel of sortByBytes(Array.from(state.keys()))) {
    hash.update(Buffer.from(rel, 'utf8'));
    hash.update(Buffer.from([0]));
    hash.update(Buffer.from(state.get(rel), 'utf8'));
    hash.update(Buffer.from([0]));
  }
  return hash.digest('hex');
}

module.exports = { snapshot, diffSnapshots, snapshotDigest };
