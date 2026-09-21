'use strict';

const { audited } = require('./_common');
const { expectedChain } = require('../harness/canonical');

// The audit chain (section 7).
//
// Every root asserted here is recomputed inside the check from the bundle's
// own session.jsonl, using the harness's own implementation of the canonical
// form and the chain. A solution only matches if it agrees on all of it: the
// genesis value sha256("arbiter-v1"), concatenating the 64-character hex
// STRING rather than the digest bytes, sorted keys, escaping a newline and a
// tab as backslash-u rather than as the short JSON escapes, leaving the
// solidus alone, emitting non-ASCII as raw UTF-8, de-duplicating before
// chaining, and stopping before the first gap.

const COMPONENT = 'audit-chain';

/**
 * A case that recomputes the chain from the log and compares.
 * `want.status` and `want.brokenInterval` come from the specification;
 * `root` and `count` come from the independent implementation.
 */
function chainCase(id, set, fixture, checks, want, extra) {
  return Object.assign({
    component: COMPONENT,
    id,
    set,
    fixture,
    checks,
    async run(ctx) {
      const run = await audited(ctx);
      const mine = expectedChain(ctx.bundleFile('session.jsonl'));

      if (checks.includes('schema')) ctx.eq('schema', run.audit.schema, 'arbiter/audit/1');
      if (checks.includes('status')) ctx.eq('status', run.audit.status, want.status);
      if (checks.includes('count')) ctx.eq('count', run.audit.count, mine.count);
      if (checks.includes('root')) ctx.eq('root', run.audit.root, mine.root);
      if (checks.includes('broken_interval')) {
        ctx.eq('broken_interval', run.audit.broken_interval, want.brokenInterval);
      }
      if (checks.includes('response')) {
        ctx.eq('response', [run.body.ok, run.body.status, run.body.root], [true, want.status, mine.root]);
      }
      if (typeof extra === 'function') await extra(ctx, run, mine);
    },
  });
}

const cases = [
  chainCase('clean', 'public', 'session-clean',
    ['schema', 'status', 'count', 'root', 'broken_interval', 'response'],
    { status: 'OK', brokenInterval: null }),

  // One event only, so the root is h[1]: nothing else can absorb a wrong
  // genesis or a digest concatenated as bytes instead of as hex.
  chainCase('single_event', 'hidden', 'audit-single-event',
    ['status', 'count', 'root'],
    { status: 'OK' }),

  // Event text carrying a newline, a tab, a quote, a backslash, a solidus, a
  // control character and non-ASCII, so the root pins every escaping rule.
  chainCase('canonical_form', 'hidden', 'audit-canonical-stress',
    ['status', 'count', 'root'],
    { status: 'OK' }),

  // "A duplicate line is not tampering -- de-duplication happens first."
  chainCase('duplicates_still_verify', 'hidden', 'audit-duplicated',
    ['status', 'count', 'root'],
    { status: 'OK' }),

  // An authentic log whose session diverged: the chain is untouched.
  chainCase('divergent_session_still_verifies', 'public', 'session-divergent',
    ['status', 'root'],
    { status: 'OK' }),

  // One buffer-neutral field edited after signing.
  chainCase('mutated', 'hidden', 'audit-mutated',
    ['status', 'root', 'broken_interval'],
    { status: 'BROKEN', brokenInterval: [6, 10] }),

  // Two buffer-neutral events swapped: replay cannot tell, the chain can.
  chainCase('reordered', 'hidden', 'audit-reordered',
    ['status', 'root', 'broken_interval'],
    { status: 'BROKEN', brokenInterval: [1, 5] }),

  // An event cut out and the remainder renumbered to hide the gap.
  chainCase('spliced', 'hidden', 'audit-spliced',
    ['status', 'count', 'root', 'broken_interval'],
    { status: 'BROKEN', brokenInterval: [6, 10] }),

  // Only the last event is altered, so every checkpoint agrees and the root
  // does not: hi is the last applied seq, lo the previous checkpoint plus one.
  chainCase('root_only_mismatch', 'hidden', 'audit-root-mismatch',
    ['status', 'root', 'broken_interval'],
    { status: 'BROKEN', brokenInterval: [11, 12] }),

  // A gap is INCOMPLETE, not BROKEN, and the chain stops before it.
  chainCase('gapped', 'public', 'session-gapped',
    ['status', 'count', 'root', 'broken_interval'],
    { status: 'INCOMPLETE', brokenInterval: null }),

  // "session.sig is missing or unparseable" is INCOMPLETE, and the computed
  // root is still reported.
  chainCase('signature_absent', 'hidden', 'audit-no-sig',
    ['status', 'root', 'broken_interval'],
    { status: 'INCOMPLETE', brokenInterval: null }),

  chainCase('signature_unparseable', 'hidden', 'audit-bad-sig',
    ['status', 'broken_interval'],
    { status: 'INCOMPLETE', brokenInterval: null }),

  // A malformed log reports MALFORMED. How much of a broken log stays
  // chainable is not pinned by the specification, so only the status is.
  chainCase('malformed_log', 'hidden', 'session-seq-collision',
    ['status'],
    { status: 'MALFORMED' }),

];

module.exports = { cases };
