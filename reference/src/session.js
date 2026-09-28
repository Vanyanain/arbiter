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
  // Pass one: stream the file, and remember only where each event lives.
  //
  // Slurping the file and keeping a parsed object per line costs the whole log
  // several times over -- the file as a string, a string per line, then an
  // object per event with its text payload still attached. At a million events
  // that measured over 600 MB. Here nothing but an offset, a length, a seq and
  // an id survives pass one, so memory tracks the NUMBER of events, which
  // de-duplication genuinely requires, and not the SIZE of what they carry.
  const fd = fs.openSync(logPath, 'r');
  const CHUNK = 1 << 20;
  const window = Buffer.allocUnsafe(CHUNK);

  const offenders = [];
  const byId = new Map();
  let lineIndex = 0;

  const consider = (bytes, offset) => {
    const index = lineIndex++;
    const text = bytes.toString('utf8');
    if (text.trim() === '') return; // blank padding is not an event
    let ev;
    try {
      ev = JSON.parse(text);
    } catch (err) {
      offenders.push({ seq: null, index });
      return;
    }
    if (shapeError(ev)) {
      offenders.push({ seq: isInt(ev && ev.seq) && ev.seq >= 1 ? ev.seq : null, index });
      return;
    }
    // Same id means the same event: keep the first in seq order, ties broken by
    // file position, which is fixed and so deterministic.
    const prior = byId.get(ev.id);
    if (prior === undefined || ev.seq < prior.seq) {
      byId.set(ev.id, { id: ev.id, seq: ev.seq, offset, length: bytes.length, index });
    }
  };

  try {
    let pending = Buffer.alloc(0);
    let absolute = 0; // file offset of pending[0]
    for (;;) {
      const read = fs.readSync(fd, window, 0, CHUNK, null);
      if (read === 0) break;
      const combined = pending.length > 0
        ? Buffer.concat([pending, window.subarray(0, read)])
        : Buffer.from(window.subarray(0, read));
      let from = 0;
      for (;;) {
        const nl = combined.indexOf(0x0a, from);
        if (nl === -1) break;
        consider(combined.subarray(from, nl), absolute + from);
        from = nl + 1;
      }
      pending = combined.subarray(from);
      absolute += from;
    }
    if (pending.length > 0) consider(pending, absolute);
  } finally {
    fs.closeSync(fd);
  }

  const bySeq = new Map();
  for (const item of Array.from(byId.values()).sort((a, b) => a.seq - b.seq || a.index - b.index)) {
    const prior = bySeq.get(item.seq);
    if (prior === undefined) {
      bySeq.set(item.seq, item);
    } else if (prior.id !== item.id) {
      // Same seq, different id: a malformed log (§5.1).
      offenders.push({ seq: item.seq, index: item.index });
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
  const entries = [];
  let gapAt = null;
  for (let seq = 1; ; seq++) {
    if (seq >= stopBefore) break;
    const item = bySeq.get(seq);
    if (item === undefined) {
      if (bySeq.size > 0 && seq <= maxSeq(bySeq)) gapAt = seq;
      else if (bySeq.size > 0) gapAt = null;
      break;
    }
    entries.push(item);
  }
  if (entries.length === 0 && bySeq.size > 0 && !bySeq.has(1) && stopBefore > 1) gapAt = 1;

  return { structural, chain: lazyChain(logPath, entries), gapAt };
}

/**
 * The chain as an iterable that re-reads each event from the log on demand.
 *
 * Pass two. Both replay and audit walk the chain once, so re-reading a line
 * costs one pread and keeps no payload alive afterwards. `length` is exposed
 * because callers ask how many events chained without wanting the events.
 */
function lazyChain(logPath, entries) {
  return {
    length: entries.length,
    // The last chained seq, taken from the index rather than by indexing the
    // chain: a lazy walk has no random access, and this is the only position
    // any caller needs.
    lastSeq: entries.length > 0 ? entries[entries.length - 1].seq : null,
    [Symbol.iterator]() {
      let fd = null;
      let at = 0;
      const close = () => {
        if (fd !== null) {
          try {
            fs.closeSync(fd);
          } catch (err) { /* already gone */ }
          fd = null;
        }
      };
      return {
        next() {
          if (at >= entries.length) {
            close();
            return { done: true, value: undefined };
          }
          if (fd === null) fd = fs.openSync(logPath, 'r');
          const entry = entries[at++];
          const bytes = Buffer.allocUnsafe(entry.length);
          fs.readSync(fd, bytes, 0, entry.length, entry.offset);
          return { done: false, value: JSON.parse(bytes.toString('utf8')) };
        },
        // Replay breaks out of the walk on the first bad event; the descriptor
        // has to close on that path too.
        return() {
          close();
          return { done: true, value: undefined };
        },
      };
    },
  };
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
    let size = 0;
    if (ev.type === 'insert' || ev.type === 'paste') {
      const length = codepointLength(ev.text);
      size = length;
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
    // Only what the signals need, never the payload. Keeping whole events here
    // reintroduced the cost the offset index removed: a million of them with
    // their text attached is hundreds of megabytes, and it made memory grow
    // with the SIZE of the log rather than with the number of events in it.
    applied.push({
      seq: ev.seq,
      type: ev.type,
      origin: ev.origin,
      state: ev.state,
      len: ev.len,
      size,
    });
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
      const size = ev.size;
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
        const size = ev.size;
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
