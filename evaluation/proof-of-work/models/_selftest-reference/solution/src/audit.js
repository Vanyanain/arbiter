'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { canonical } = require('./canonical');

// The tamper-evident hash chain (§7).
//
//   h[0] = sha256("arbiter-v1")
//   h[i] = sha256( ascii(h[i-1]) || utf8(canonical(event[i])) )
//
// Each h is the 64-character lowercase hex STRING, and it is that string, not
// the raw digest bytes, that is concatenated into the next step.

const GENESIS = crypto.createHash('sha256').update(Buffer.from('arbiter-v1', 'utf8')).digest('hex');

function chainHashes(events) {
  let h = GENESIS;
  const bySeq = new Map();
  for (const ev of events) {
    const payload = Buffer.concat([
      Buffer.from(h, 'ascii'),
      Buffer.from(canonical(ev), 'utf8'),
    ]);
    h = crypto.createHash('sha256').update(payload).digest('hex');
    bySeq.set(ev.seq, h);
  }
  return { head: h, bySeq };
}

function readSignature(bundle) {
  const sigPath = path.join(bundle, 'session.sig');
  let raw;
  try {
    raw = fs.readFileSync(sigPath, 'utf8');
  } catch (err) {
    return null;
  }
  let sig;
  try {
    sig = JSON.parse(raw);
  } catch (err) {
    return null;
  }
  if (sig === null || typeof sig !== 'object' || Array.isArray(sig)) return null;
  if (!Array.isArray(sig.checkpoints)) return null;
  if (typeof sig.root !== 'string') return null;
  for (const cp of sig.checkpoints) {
    if (cp === null || typeof cp !== 'object' || Array.isArray(cp)) return null;
    if (!Number.isInteger(cp.seq) || typeof cp.h !== 'string') return null;
  }
  return sig;
}

/**
 * @param {string} bundle absolute bundle path
 * @param {object} session result of replaySession()
 */
function auditSession(bundle, session) {
  const events = session.chain;
  const { head, bySeq } = chainHashes(events);
  const count = events.length;
  const root = count > 0 ? head : null;
  const lastSeq = count > 0 ? events[count - 1].seq : null;

  const sig = readSignature(bundle);

  let status;
  let brokenInterval = null;

  if (session.status === 'MALFORMED') {
    status = 'MALFORMED';
  } else if (session.gapAt !== null || sig === null) {
    status = 'INCOMPLETE';
  } else {
    const checkpoints = sig.checkpoints.slice().sort((a, b) => a.seq - b.seq);
    let firstBad = null;
    let previousSeq = null;
    for (const cp of checkpoints) {
      const ours = bySeq.get(cp.seq);
      if (ours === undefined || ours !== cp.h) {
        firstBad = { seq: cp.seq, previousSeq };
        break;
      }
      previousSeq = cp.seq;
    }

    if (firstBad !== null) {
      status = 'BROKEN';
      brokenInterval = [firstBad.previousSeq === null ? 1 : firstBad.previousSeq + 1, firstBad.seq];
    } else if (sig.root !== (root === null ? '' : root)) {
      status = 'BROKEN';
      const lo = previousSeq === null ? 1 : previousSeq + 1;
      brokenInterval = [lo, lastSeq === null ? lo : lastSeq];
    } else {
      status = 'OK';
    }
  }

  return { status, count, root, brokenInterval };
}

module.exports = { auditSession, chainHashes, GENESIS };
