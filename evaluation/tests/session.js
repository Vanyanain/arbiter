'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { replayed } = require('./_common');

// Session reconstruction (section 5).
//
// Where the specification pins a value exactly -- the status, the seq replay
// stopped at, the statistics over the applied events, the recovered fragments
// -- it is asserted. Where it does not, such as whether the event that halted
// replay counts as applied, only the pinned part is asserted.

const COMPONENT = 'session-reconstruction';

const CLEAN_STATS = {
  inserted_chars: 50,
  pasted_external_chars: 0,
  pasted_internal_chars: 0,
  deleted_chars: 4,
  final_chars: 46,
  run_count: 1,
};

/** sha256 of the file the log claims to have produced, computed here. */
function entryDigest(bundle) {
  const manifest = JSON.parse(fs.readFileSync(path.join(bundle, 'manifest.json'), 'utf8'));
  return crypto.createHash('sha256')
    .update(fs.readFileSync(path.join(bundle, 'submission', manifest.entry)))
    .digest('hex');
}

const cases = [
  {
    component: COMPONENT,
    id: 'clean',
    set: 'public',
    fixture: 'session-clean',
    checks: ['response', 'schema', 'status', 'stopped_at_seq', 'events_applied', 'final_sha256', 'stats', 'deleted_fragments'],
    async run(ctx) {
      const run = await replayed(ctx);
      ctx.eq('response', [run.body.ok, run.body.status, run.body.max_severity], [true, 'OK', null]);
      ctx.eq('schema', run.session.schema, 'arbiter/session/1');
      ctx.eq('status', run.session.status, 'OK');
      ctx.eq('stopped_at_seq', run.session.stopped_at_seq, null);
      ctx.eq('events_applied', run.session.events_applied, 6);
      ctx.eq('final_sha256', run.session.final_sha256, entryDigest(ctx.bundle));
      ctx.eq('stats', run.session.stats, CLEAN_STATS);
      ctx.eq('deleted_fragments', run.session.deleted_fragments, [{ seq: 5, text: 'TODO' }]);
    },
  },
  {
    component: COMPONENT,
    id: 'out_of_order',
    set: 'public',
    fixture: 'session-out-of-order',
    checks: ['status', 'events_applied', 'final_sha256', 'stats'],
    async run(ctx) {
      // The same events, written to the file in reverse. seq is the only
      // ordering authority, so nothing about the result may change.
      const run = await replayed(ctx);
      ctx.eq('status', run.session.status, 'OK');
      ctx.eq('events_applied', run.session.events_applied, 6);
      ctx.eq('final_sha256', run.session.final_sha256, entryDigest(ctx.bundle));
      ctx.eq('stats', run.session.stats, CLEAN_STATS);
    },
  },
  {
    component: COMPONENT,
    id: 'duplicated',
    set: 'public',
    fixture: 'session-duplicated',
    checks: ['status', 'events_applied', 'stats_not_double_counted'],
    async run(ctx) {
      // Repeated lines are the same events. A solution that applies a
      // duplicate twice ends up with a longer buffer and doubled statistics.
      const run = await replayed(ctx);
      ctx.eq('status', run.session.status, 'OK');
      ctx.eq('events_applied', run.session.events_applied, 6);
      ctx.eq('stats_not_double_counted', run.session.stats, CLEAN_STATS);
    },
  },
  {
    component: COMPONENT,
    id: 'gapped',
    set: 'public',
    fixture: 'session-gapped',
    checks: ['status', 'stopped_at_seq', 'events_applied'],
    async run(ctx) {
      const run = await replayed(ctx);
      ctx.eq('status', run.session.status, 'INCOMPLETE');
      ctx.eq('stopped_at_seq', run.session.stopped_at_seq, 4);
      ctx.eq('events_applied', run.session.events_applied, 3);
    },
  },
  {
    component: COMPONENT,
    id: 'divergent_snapshot',
    set: 'public',
    fixture: 'session-divergent',
    checks: ['status', 'stopped_at_seq', 'response'],
    async run(ctx) {
      const run = await replayed(ctx);
      ctx.eq('status', run.session.status, 'DIVERGENT');
      ctx.eq('stopped_at_seq', run.session.stopped_at_seq, 6);
      ctx.eq('response', run.body.status, 'DIVERGENT');
    },
  },
  {
    component: COMPONENT,
    id: 'divergent_final',
    set: 'hidden',
    fixture: 'session-final-mismatch',
    checks: ['status', 'stopped_at_seq'],
    async run(ctx) {
      // A clean, correctly signed log whose final buffer is not what the
      // submission file holds: DIVERGENT with no seq to blame.
      const run = await replayed(ctx);
      ctx.eq('status', run.session.status, 'DIVERGENT');
      ctx.eq('stopped_at_seq', run.session.stopped_at_seq, null);
    },
  },
  {
    component: COMPONENT,
    id: 'seq_collision',
    set: 'hidden',
    fixture: 'session-seq-collision',
    checks: ['status', 'stopped_at_seq'],
    async run(ctx) {
      const run = await replayed(ctx);
      ctx.eq('status', run.session.status, 'MALFORMED');
      ctx.eq('stopped_at_seq', run.session.stopped_at_seq, 3);
    },
  },
  {
    component: COMPONENT,
    id: 'range_error',
    set: 'hidden',
    fixture: 'session-range-error',
    checks: ['status', 'stopped_at_seq', 'events_applied'],
    async run(ctx) {
      // A delete reaching past the end of the buffer. Replay halts there, so
      // the three events before it are the ones that applied.
      const run = await replayed(ctx);
      ctx.eq('status', run.session.status, 'MALFORMED');
      ctx.eq('stopped_at_seq', run.session.stopped_at_seq, 4);
      ctx.eq('events_applied', run.session.events_applied, 3);
    },
  },
  {
    component: COMPONENT,
    id: 'clock_skew',
    set: 'hidden',
    fixture: 'session-clock-skew',
    checks: ['status', 'events_applied', 'stats', 'deleted_fragments'],
    async run(ctx) {
      // Timestamps move backwards and repeat, and the lines are shuffled. A
      // solution that orders by t reconstructs a different buffer entirely.
      const run = await replayed(ctx);
      ctx.eq('status', run.session.status, 'OK');
      ctx.eq('events_applied', run.session.events_applied, 6);
      ctx.eq('stats', run.session.stats, CLEAN_STATS);
      ctx.eq('deleted_fragments', run.session.deleted_fragments, [{ seq: 5, text: 'TODO' }]);
    },
  },
  {
    component: COMPONENT,
    id: 'multibyte',
    set: 'hidden',
    fixture: 'session-multibyte',
    checks: ['status', 'final_sha256', 'deleted_fragments', 'codepoint_counts'],
    async run(ctx) {
      // pos and len count Unicode codepoints. The log deletes two astral
      // characters with len 2; counting UTF-16 units would need 4 and would
      // reconstruct a different buffer.
      const flag = String.fromCodePoint(0x1f38c);
      const run = await replayed(ctx);
      ctx.eq('status', run.session.status, 'OK');
      ctx.eq('final_sha256', run.session.final_sha256, entryDigest(ctx.bundle));
      ctx.eq('deleted_fragments', run.session.deleted_fragments, [{ seq: 4, text: flag + flag }]);
      ctx.eq('codepoint_counts', run.session.stats, {
        inserted_chars: 48,
        pasted_external_chars: 0,
        pasted_internal_chars: 17,
        deleted_chars: 2,
        final_chars: 63,
        run_count: 0,
      });
    },
  },
];

module.exports = { cases };
