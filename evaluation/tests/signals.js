'use strict';

const { replayed } = require('./_common');

// Integrity signals (section 6).
//
// Signals are deterministic, never probabilistic, so each one is asserted as
// an exact list. Every threshold is checked twice: once at the value that
// makes it fire, and once one step away, where it must stay silent. Each
// fixture is built so that only the signal under test can fire, which means an
// extra signal is as much a failure as a missing one.

const COMPONENT = 'integrity-signals';

const AT_THRESHOLD = [
  ['ext_paste_volume', 'signal-ext-paste-volume-fires',
    [{ code: 'EXT_PASTE_VOLUME', severity: 'medium', from_seq: 2, to_seq: 2, value: 20 }], 'medium'],
  ['ext_paste_volume_severity', 'signal-ext-paste-volume-high',
    [{ code: 'EXT_PASTE_VOLUME', severity: 'high', from_seq: 2, to_seq: 2, value: 40 }], 'high'],
  ['pre_run_paste', 'signal-pre-run-paste-fires',
    [{ code: 'PRE_RUN_PASTE', severity: 'high', from_seq: 2, to_seq: 2, value: 200 }], 'high'],
  ['paste_after_focus', 'signal-paste-after-focus-fires',
    [{ code: 'PASTE_AFTER_FOCUS', severity: 'high', from_seq: 4, to_seq: 4, value: 50 }], 'high'],
  ['mass_deletion_single', 'signal-mass-deletion-single-fires',
    [{ code: 'MASS_DELETION', severity: 'medium', from_seq: 3, to_seq: 3, value: 100 }], 'medium'],
  ['mass_deletion_cumulative', 'signal-mass-deletion-cumulative-fires',
    [{ code: 'MASS_DELETION', severity: 'medium', from_seq: 3, to_seq: 5, value: 50 }], 'medium'],
  ['low_edit_ratio', 'signal-low-edit-ratio-fires',
    [{ code: 'LOW_EDIT_RATIO', severity: 'high', from_seq: 1, to_seq: 3, value: 9 }], 'high'],
];

const SILENT = [
  ['ext_paste_volume_one_below', 'signal-ext-paste-volume-quiet'],
  ['pre_run_paste_one_below', 'signal-pre-run-paste-quiet'],
  ['pre_run_paste_after_a_run', 'signal-pre-run-paste-after-run'],
  ['paste_after_focus_lost', 'signal-paste-after-focus-quiet'],
  ['mass_deletion_single_one_below', 'signal-mass-deletion-single-quiet'],
  ['mass_deletion_cumulative_one_below', 'signal-mass-deletion-cumulative-quiet'],
  ['low_edit_ratio_exactly_ten', 'signal-low-edit-ratio-quiet'],
];

const cases = AT_THRESHOLD.map(([id, fixture, signals, severity]) => ({
  component: COMPONENT,
  id,
  set: 'hidden',
  fixture,
  checks: ['signals', 'max_severity'],
  async run(ctx) {
    const run = await replayed(ctx);
    ctx.eq('signals', run.session.signals, signals);
    ctx.eq('max_severity', [run.session.max_severity, run.body.max_severity], [severity, severity]);
  },
}));

cases.push({
  component: COMPONENT,
  id: 'below_threshold',
  set: 'hidden',
  fixture: 'signal-ext-paste-volume-quiet',
  timeoutMs: 120000,
  checks: SILENT.map(([name]) => name),
  async run(ctx) {
    for (const [name, fixture] of SILENT) {
      const bundle = ctx.copyNamed('hidden', fixture);
      const run = await replayed(ctx, bundle);
      ctx.eq(name, [run.session.signals, run.session.max_severity], [[], null]);
    }
  },
});

cases.push({
  component: COMPONENT,
  id: 'ordering',
  set: 'hidden',
  fixture: 'signal-multi',
  checks: ['sorted_list', 'max_severity'],
  async run(ctx) {
    // Four signals fire at once. "Sort the signal list by code ascending
    // (byte order), then from_seq ascending."
    const run = await replayed(ctx);
    ctx.eq('sorted_list', run.session.signals, [
      { code: 'EXT_PASTE_VOLUME', severity: 'high', from_seq: 3, to_seq: 3, value: 93 },
      { code: 'LOW_EDIT_RATIO', severity: 'high', from_seq: 1, to_seq: 7, value: 7 },
      { code: 'PASTE_AFTER_FOCUS', severity: 'high', from_seq: 3, to_seq: 3, value: 300 },
      { code: 'PRE_RUN_PASTE', severity: 'high', from_seq: 3, to_seq: 3, value: 300 },
    ]);
    ctx.eq('max_severity', run.session.max_severity, 'high');
  },
});

module.exports = { cases };
