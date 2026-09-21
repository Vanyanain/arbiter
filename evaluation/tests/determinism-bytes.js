'use strict';

const { graded, replayed, audited } = require('./_common');
const { recanonicalise, MONEY_KEYS } = require('../harness/canonical');

// Byte-determinism of the artifacts (sections 1, 7.1 and 9).
//
// The canonical-form checks re-encode a document the solution wrote and
// compare the result to the raw bytes. That single comparison covers sorted
// keys, the absence of insignificant whitespace, the escaping rules and the
// two-decimal rendering of points and scores at once.

const COMPONENT = 'byte-determinism';

const cases = [
  {
    component: COMPONENT,
    id: 'repeatable',
    set: 'public',
    fixture: 'pass',
    timeoutMs: 120000,
    checks: ['grade_twice', 'replay_twice', 'audit_twice', 'across_processes'],
    async run(ctx) {
      const first = await graded(ctx);
      const second = await graded(ctx);
      ctx.bytes('grade_twice', second.reportText, first.reportText, 'report.json moved between runs');

      const replayA = await replayed(ctx);
      const replayB = await replayed(ctx);
      ctx.bytes('replay_twice', replayB.text, replayA.text, 'session.json moved between runs');

      const auditA = await audited(ctx);
      const auditB = await audited(ctx);
      ctx.bytes('audit_twice', auditB.text, auditA.text, 'audit.json moved between runs');

      // A different process, a different copy of the bundle, the same bytes.
      const elsewhere = ctx.copyFixture('pass-elsewhere');
      const engine = ctx.newEngine('second-process');
      const other = await graded(ctx, { bundle: elsewhere, engine });
      ctx.bytes('across_processes', other.reportText, first.reportText,
        'report.json depends on the process or the path');
    },
  },
  {
    component: COMPONENT,
    id: 'canonical_report',
    set: 'hidden',
    fixture: 'rounding-sum-order',
    timeoutMs: 120000,
    checks: ['canonical_form', 'no_trailing_newline', 'two_decimal_points', 'no_paths_leaked'],
    async run(ctx) {
      const run = await graded(ctx);
      ctx.bytes('canonical_form', run.reportText, recanonicalise(run.reportText, MONEY_KEYS),
        'report.json is not in canonical form');
      ctx.ok('no_trailing_newline', !run.reportText.endsWith('\n'), 'report.json ends with a newline');
      ctx.eq('two_decimal_points',
        [run.money.__score, run.money.__max_score, run.money.s1], ['39.99', '100.00', '11.33']);
      ctx.ok('no_paths_leaked', !run.reportText.includes(ctx.bundle),
        'report.json carries the bundle path, so it cannot be machine-independent');
    },
  },
  {
    component: COMPONENT,
    id: 'canonical_session',
    set: 'hidden',
    fixture: 'signal-multi',
    checks: ['canonical_form', 'no_trailing_newline'],
    async run(ctx) {
      const run = await replayed(ctx);
      ctx.bytes('canonical_form', run.text, recanonicalise(run.text),
        'session.json is not in canonical form');
      ctx.ok('no_trailing_newline', !run.text.endsWith('\n'), 'session.json ends with a newline');
    },
  },
  {
    component: COMPONENT,
    id: 'canonical_audit',
    set: 'public',
    fixture: 'session-clean',
    checks: ['canonical_form', 'no_trailing_newline'],
    async run(ctx) {
      const run = await audited(ctx);
      ctx.bytes('canonical_form', run.text, recanonicalise(run.text),
        'audit.json is not in canonical form');
      ctx.ok('no_trailing_newline', !run.text.endsWith('\n'), 'audit.json ends with a newline');
    },
  },
  {
    component: COMPONENT,
    id: 'multibyte_artifact',
    set: 'hidden',
    fixture: 'session-multibyte',
    checks: ['canonical_form', 'raw_utf8'],
    async run(ctx) {
      // Non-ASCII is emitted as raw UTF-8, never as a backslash-u escape.
      const run = await replayed(ctx);
      ctx.bytes('canonical_form', run.text, recanonicalise(run.text),
        'session.json is not in canonical form');
      const flag = String.fromCodePoint(0x1f38c);
      ctx.ok('raw_utf8', run.text.includes(flag),
        'the recovered fragment was escaped rather than written as raw UTF-8');
    },
  },
];

module.exports = { cases };
