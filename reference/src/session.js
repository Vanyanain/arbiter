'use strict';

const fs = require('fs');
const path = require('path');

const { TextBuffer, codepointLength } = require('./textbuffer');
const crypto = require('crypto');

// Session reconstruction (§5) and integrity signals (§6).

const EVENT_TYPES = new Set(['insert', 'delete', 'paste', 'focus', 'run', 'snapshot']);

function isInt(v) {
  return Number.isInteger(v);
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Structural validity of a single event object (§5, §5.3 "missing field"). */
function shapeError(ev) {
  if (!isPlainObject(ev)) return true;
  if (typeof ev.id !== 'string' || ev.id.length === 0) return true;
  if (!isInt(ev.seq) || ev.seq < 1) return true;
  if (!isInt(ev.t)) return true;
  if (typeof ev.type !== 'string' || !EVENT_TYPES.has(ev.type)) return true;
  switch (ev.type) {
    case 'insert':
      return !isInt(ev.pos) || ev.pos < 0 || typeof ev.text !== 'string';
    case 'paste':
      return (
        !isInt(ev.pos) || ev.pos < 0 || typeof ev.text !== 'string' ||
        (ev.origin !== 'external' && ev.origin !== 'internal')
      );
    case 'delete':
      return !isInt(ev.pos) || ev.pos < 0 || !isInt(ev.len) || ev.len < 0;
    case 'focus':
      return ev.state !== 'lost' && ev.state !== 'gained';
    case 'run':
      return false;
    case 'snapshot':
      return typeof ev.sha256 !== 'string';
    default:
      return true;
  }
}

/**
 * Parse session.jsonl into the chainable event list.
 *
 * Returns {structural, chain, gapAt}. `chain` is the de-duplicated event set in
 * ascending seq, contiguous from 1, stopping before the first gap or before the
 * first structurally invalid event (§5.1). `structural` is null or
 * {seq: number|null} describing the offending event.
 */
function parseLog(logPath) {
  const raw = fs.readFileSync(logPath, 'utf8');
  const lines = raw.split('\n');

  const offenders = [];
  const parsed = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') continue; // blank padding is not an event
    let ev;
    try {
      ev = JSON.parse(line);
    } catch (err) {
      offenders.push({ seq: null, index: i });
      continue;
    }
    if (shapeError(ev)) {
      offenders.push({ seq: isInt(ev && ev.seq) && ev.seq >= 1 ? ev.seq : null, index: i });
      continue;
    }
    parsed.push({ ev, index: i });
  }

  // De-duplicate by id: same id means the same event, keep the first in seq
  // order (ties broken by file position, which is fixed and so deterministic).
  const byId = new Map();
  for (const item of parsed) {
    const prior = byId.get(item.ev.id);
    if (prior === undefined || item.ev.seq < prior.ev.seq) byId.set(item.ev.id, item);
  }

  const bySeq = new Map();
  for (const item of Array.from(byId.values()).sort((a, b) => a.ev.seq - b.ev.seq || a.index - b.index)) {
    const prior = bySeq.get(item.ev.seq);
    if (prior === undefined) {
      bySeq.set(item.ev.seq, item);
    } else if (prior.ev.id !== item.ev.id) {
      // Same seq, different id: a malformed log (§5.1).
      offenders.push({ seq: item.ev.seq, index: item.index });
    }
  }

  // Events with no valid seq rank first, so an unparseable line reports null.
  offenders.sort((a, b) => {
    const ka = a.seq === null ? -1 : a.seq;
    const kb = b.seq === null ? -1 : b.seq;
    return ka - kb || a.index - b.index;
  });
  const structural = offenders.length > 0 ? { seq: offenders[0].seq } : null;

  // The chain: contiguous from seq 1, stopping before a gap or before the
  // offending seq of a structural error.
  const stopBefore = structural !== null && structural.seq !== null ? structural.seq : Infinity;
  const chain = [];
  let gapAt = null;
  for (let seq = 1; ; seq++) {
    if (seq >= stopBefore) break;
    const item = bySeq.get(seq);
    if (item === undefined) {
      if (bySeq.size > 0 && seq <= maxSeq(bySeq)) gapAt = seq;
      else if (bySeq.size > 0) gapAt = null;
      break;
    }
    chain.push(item.ev);
  }
  if (chain.length === 0 && bySeq.size > 0 && !bySeq.has(1) && stopBefore > 1) gapAt = 1;

  return { structural, chain, gapAt };
}

function maxSeq(bySeq) {
  let max = 0;
  for (const seq of bySeq.keys()) if (seq > max) max = seq;
  return max;
}

const SEVERITY_RANK = { high: 3, medium: 2, low: 1 };

function floorPercent(numerator, denominator) {
  // Integer arithmetic, floored toward zero (§6).
  return Math.floor((numerator * 100) / denominator);
}

/**
 * Apply the chain and compute status, statistics, deleted fragments and
 * integrity signals.
 */
function replaySession(bundle, manifest) {
  const logPath = path.join(bundle, 'session.jsonl');
  const { structural, chain, gapAt } = parseLog(logPath);

  const buffer = new TextBuffer(); // indexed by Unicode codepoint, O(log n) per edit
  const applied = [];
  const deletedFragments = [];
  let inserted = 0;
  let pastedExternal = 0;
  let pastedInternal = 0;
  let deleted = 0;
  let runCount = 0;

  let pastEndSeq = null;
  let snapshotMismatchSeq = null;

  for (const ev of chain) {
    if (ev.type === 'insert' || ev.type === 'paste') {
      const length = codepointLength(ev.text);
      if (ev.pos > buffer.length) {
        pastEndSeq = ev.seq;
        break;
      }
      buffer.insert(ev.pos, ev.text);
      if (ev.type === 'insert') {
        inserted += length;
      } else if (ev.origin === 'external') {
        pastedExternal += length;
      } else {
        pastedInternal += length;
      }
    } else if (ev.type === 'delete') {
      if (ev.pos + ev.len > buffer.length) {
        pastEndSeq = ev.seq;
        break;
      }
      const removed = buffer.remove(ev.pos, ev.len);
      deleted += ev.len;
      deletedFragments.push({ seq: ev.seq, text: removed });
    } else if (ev.type === 'run') {
      runCount += 1;
    } else if (ev.type === 'snapshot') {
      const digest = crypto.createHash('sha256').update(Buffer.from(buffer.toString(), 'utf8')).digest('hex');
      if (digest !== ev.sha256) {
        snapshotMismatchSeq = ev.seq;
        break;
      }
    }
    applied.push(ev);
  }

  const finalText = buffer.toString();
  const finalBytes = Buffer.from(finalText, 'utf8');
  const finalSha = crypto.createHash('sha256').update(finalBytes).digest('hex');

  // Does the reconstruction match the file it claims to have produced?
  let finalMismatch = false;
  try {
    const onDisk = fs.readFileSync(path.join(bundle, 'submission', manifest.entry));
    finalMismatch = !onDisk.equals(finalBytes);
  } catch (err) {
    finalMismatch = true;
  }

  // Status precedence: MALFORMED > INCOMPLETE > DIVERGENT (§5.3).
  let status;
  let stoppedAtSeq;
  if (structural !== null) {
    status = 'MALFORMED';
    stoppedAtSeq = structural.seq;
  } else if (pastEndSeq !== null) {
    status = 'MALFORMED';
    stoppedAtSeq = pastEndSeq;
  } else if (gapAt !== null) {
    status = 'INCOMPLETE';
    stoppedAtSeq = gapAt;
  } else if (snapshotMismatchSeq !== null) {
    status = 'DIVERGENT';
    stoppedAtSeq = snapshotMismatchSeq;
  } else if (finalMismatch) {
    status = 'DIVERGENT';
    stoppedAtSeq = null;
  } else {
    status = 'OK';
    stoppedAtSeq = null;
  }

  const signals = computeSignals(applied, {
    F: buffer.length,
    X: pastedExternal,
    I: inserted,
    D: deleted,
  });

  let maxSeverity = null;
  for (const sig of signals) {
    if (maxSeverity === null || SEVERITY_RANK[sig.severity] > SEVERITY_RANK[maxSeverity]) {
      maxSeverity = sig.severity;
    }
  }

  return {
    status,
    stoppedAtSeq,
    eventsApplied: applied.length,
    finalSha,
    stats: {
      inserted_chars: inserted,
      pasted_external_chars: pastedExternal,
      pasted_internal_chars: pastedInternal,
      deleted_chars: deleted,
      final_chars: buffer.length,
      run_count: runCount,
    },
    deletedFragments,
    signals,
    maxSeverity,
    chain,
    structural,
    gapAt,
  };
}

function computeSignals(applied, totals) {
  const { F, X, I, D } = totals;
  const signals = [];

  const externalPastes = applied.filter((e) => e.type === 'paste' && e.origin === 'external');
  const deletes = applied.filter((e) => e.type === 'delete');

  // EXT_PASTE_VOLUME ------------------------------------------------------
  if (F > 0 && externalPastes.length > 0) {
    const pct = floorPercent(X, F);
    if (pct >= 20) {
      signals.push({
        code: 'EXT_PASTE_VOLUME',
        severity: pct >= 40 ? 'high' : 'medium',
        from_seq: externalPastes[0].seq,
        to_seq: externalPastes[externalPastes.length - 1].seq,
        value: pct,
      });
    }
  }

  // PRE_RUN_PASTE ---------------------------------------------------------
  let sawRun = false;
  for (const ev of applied) {
    if (ev.type === 'run') {
      sawRun = true;
    } else if (!sawRun && ev.type === 'paste' && ev.origin === 'external') {
      const size = Array.from(ev.text).length;
      if (size >= 200) {
        signals.push({ code: 'PRE_RUN_PASTE', severity: 'high', from_seq: ev.seq, to_seq: ev.seq, value: size });
      }
    }
  }

  // PASTE_AFTER_FOCUS -----------------------------------------------------
  let previousNonSnapshot = null;
  for (const ev of applied) {
    if (ev.type === 'paste' && ev.origin === 'external') {
      if (previousNonSnapshot !== null && previousNonSnapshot.type === 'focus' && previousNonSnapshot.state === 'gained') {
        const size = Array.from(ev.text).length;
        signals.push({ code: 'PASTE_AFTER_FOCUS', severity: 'high', from_seq: ev.seq, to_seq: ev.seq, value: size });
      }
    }
    if (ev.type !== 'snapshot') previousNonSnapshot = ev;
  }

  // MASS_DELETION ---------------------------------------------------------
  const bigDeletes = deletes.filter((e) => e.len >= 100);
  const cumulativePct = F > 0 ? floorPercent(D, F) : 0;
  const cumulativeFires = F > 0 && cumulativePct >= 50;
  if (bigDeletes.length > 0 || cumulativeFires) {
    const largestSingle = bigDeletes.reduce((acc, e) => Math.max(acc, e.len), 0);
    const range = bigDeletes.length > 0 ? bigDeletes : deletes;
    signals.push({
      code: 'MASS_DELETION',
      severity: 'medium',
      from_seq: range[0].seq,
      to_seq: range[range.length - 1].seq,
      value: Math.max(largestSingle, cumulativeFires ? cumulativePct : 0),
    });
  }

  // LOW_EDIT_RATIO --------------------------------------------------------
  if (F > 0) {
    const pct = floorPercent(I, F);
    if (pct < 10) {
      signals.push({
        code: 'LOW_EDIT_RATIO',
        severity: 'high',
        from_seq: 1,
        to_seq: applied.length > 0 ? applied[applied.length - 1].seq : 1,
        value: pct,
      });
    }
  }

  signals.sort((a, b) => {
    const byCode = Buffer.compare(Buffer.from(a.code, 'utf8'), Buffer.from(b.code, 'utf8'));
    return byCode !== 0 ? byCode : a.from_seq - b.from_seq;
  });
  return signals;
}

module.exports = { parseLog, replaySession, shapeError };
