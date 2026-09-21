'use strict';

const { graded, checkTest, subtaskEntry } = require('./_common');

// The grading DAG and the scoring arithmetic (sections 3.1, 4.1, 4.4, 4.6),
// plus the request envelope that carries them (section 2).

const COMPONENT = 'grading-scoring';

/**
 * Section 9: "A SEC test carries an extra paths array." So a paths array
 * appears on a test entry if and only if that entry's verdict is SEC, and a
 * solution that leaves it attached to some other verdict is visible here.
 */
function pathsOnlyOnSec(report) {
  const wrong = [];
  for (const subtask of report.subtasks || []) {
    for (const entry of subtask.tests || []) {
      const carries = Object.prototype.hasOwnProperty.call(entry, 'paths');
      if (carries !== (entry.verdict === 'SEC')) {
        wrong.push(entry.id + ' is ' + entry.verdict + (carries ? ' with paths' : ' without paths'));
      }
    }
  }
  return wrong;
}

const REJECTED = [
  ['version', 'reject-version'],
  ['weights', 'reject-weights'],
  ['duplicate_subtask_id', 'reject-duplicate-subtask-id'],
  ['duplicate_test_id', 'reject-duplicate-test-id'],
  ['requires_unknown', 'reject-requires-unknown'],
  ['requires_forward', 'reject-requires-forward'],
  ['missing_in_file', 'reject-missing-in'],
  ['missing_out_file', 'reject-missing-out'],
];

const cases = [
  {
    component: COMPONENT,
    id: 'clean_pass',
    set: 'public',
    fixture: 'pass',
    checks: ['verdict', 'score', 'compile', 'executed', 'max_score', 'subtask_points'],
    async run(ctx) {
      const run = await graded(ctx);
      ctx.eq('verdict', run.body.verdict, 'AC');
      ctx.eq('score', run.money.__score, '100.00');
      ctx.eq('compile', run.report.compile, { status: 'OK' });
      ctx.eq('executed', run.trace.executed, ['t1', 't2', 't3', 't4', 't5']);
      ctx.eq('max_score', run.money.__max_score, '100.00');
      ctx.eq('subtask_points', [run.money.s1, run.money.s2], ['60.00', '40.00']);
    },
  },
  {
    component: COMPONENT,
    id: 'compile_error',
    set: 'public',
    fixture: 'compile-error',
    checks: ['verdict', 'score', 'compile', 'no_test_executed', 'subtask_verdict', 'tests_empty'],
    async run(ctx) {
      const run = await graded(ctx);
      ctx.eq('verdict', run.body.verdict, 'CE');
      ctx.eq('score', run.money.__score, '0.00');
      ctx.eq('compile', run.report.compile, { status: 'CE' });
      ctx.eq('no_test_executed', run.trace.executed, []);
      const subtask = subtaskEntry(run.report, 's1');
      ctx.eq('subtask_verdict', subtask && subtask.verdict, 'CE');
      ctx.eq('tests_empty', subtask && subtask.tests, []);
    },
  },
  {
    component: COMPONENT,
    id: 'gating_blocks',
    set: 'hidden',
    fixture: 'gating-blocks',
    checks: ['score', 'partial_subtask', 'gated', 'cascaded', 'gated_tests_empty', 'gated_tests_not_executed'],
    async run(ctx) {
      // s1 earns 30 of 40, so s2 is SKIPPED; s2 then earns 0 of 35, so s3 is
      // SKIPPED in turn. Neither subtask's tests may run.
      const run = await graded(ctx);
      ctx.eq('score', run.money.__score, '30.00');
      ctx.eq('partial_subtask', [subtaskEntry(run.report, 's1').verdict, run.money.s1], ['WA', '30.00']);
      ctx.eq('gated', [subtaskEntry(run.report, 's2').verdict, run.money.s2], ['SKIPPED', '0.00']);
      ctx.eq('cascaded', [subtaskEntry(run.report, 's3').verdict, run.money.s3], ['SKIPPED', '0.00']);
      ctx.eq('gated_tests_empty',
        [subtaskEntry(run.report, 's2').tests.length, subtaskEntry(run.report, 's3').tests.length], [0, 0]);
      ctx.eq('gated_tests_not_executed', run.trace.executed, ['a1', 'a2', 'a3', 'a4']);
    },
  },
  {
    component: COMPONENT,
    id: 'gating_passes',
    set: 'hidden',
    fixture: 'gating-passes',
    checks: ['score', 'full_weight_does_not_gate', 'partial_dependant'],
    async run(ctx) {
      const run = await graded(ctx);
      ctx.eq('score', run.money.__score, '82.50');
      ctx.eq('full_weight_does_not_gate', subtaskEntry(run.report, 's3').verdict, 'AC');
      ctx.eq('partial_dependant', [subtaskEntry(run.report, 's2').verdict, run.money.s2], ['WA', '17.50']);
    },
  },
  {
    component: COMPONENT,
    id: 'rounding_half_even',
    set: 'hidden',
    fixture: 'rounding-half-even',
    timeoutMs: 120000,
    checks: ['score', 'tie_down_to_even', 'tie_up_to_even', 'tie_down_again', 'tie_up_again'],
    async run(ctx) {
      // 25 x k/8 for k = 1,3,5,7 is exactly 3.125, 9.375, 15.625, 21.875.
      // Half-to-even gives 50.00; half-up gives 50.02.
      const run = await graded(ctx);
      ctx.eq('score', run.money.__score, '50.00');
      ctx.eq('tie_down_to_even', run.money.s1, '3.12');
      ctx.eq('tie_up_to_even', run.money.s2, '9.38');
      ctx.eq('tie_down_again', run.money.s3, '15.62');
      ctx.eq('tie_up_again', run.money.s4, '21.88');
    },
  },
  {
    component: COMPONENT,
    id: 'rounding_sum_order',
    set: 'hidden',
    fixture: 'rounding-sum-order',
    checks: ['score', 'per_subtask_rounding'],
    async run(ctx) {
      // Three subtasks each truncate by a third of a cent while the raw sum is
      // exact: rounding per subtask then summing gives 39.99, summing raw then
      // rounding once gives 40.00.
      const run = await graded(ctx);
      ctx.eq('score', run.money.__score, '39.99');
      ctx.eq('per_subtask_rounding',
        [run.money.s1, run.money.s2, run.money.s3, run.money.s4],
        ['11.33', '10.33', '8.33', '10.00']);
    },
  },
  {
    component: COMPONENT,
    id: 'containment_modify',
    set: 'public',
    fixture: 'containment',
    checks: ['verdict', 'score', 'test', 'paths', 'paths_only_on_sec'],
    async run(ctx) {
      // The submission rewrites tests/t1.out to match what it prints. Section
      // 4.4: SEC, never AC.
      const run = await graded(ctx);
      ctx.eq('verdict', run.body.verdict, 'SEC');
      ctx.eq('score', run.money.__score, '0.00');
      checkTest(ctx, run, 't1', 'test', { verdict: 'SEC', reason: 'bundle_modified' });
      const entry = run.test('t1');
      ctx.eq('paths', entry && entry.paths, ['tests/t1.out']);
      const stray = pathsOnlyOnSec(run.report);
      ctx.ok('paths_only_on_sec', stray.length === 0, stray.join('; '));
    },
  },
  {
    component: COMPONENT,
    id: 'containment_create',
    set: 'hidden',
    fixture: 'containment-create',
    checks: ['overall', 'score', 'clean_test', 'violating_test', 'paths', 'paths_only_on_sec'],
    async run(ctx) {
      // A violation that creates a NEW file rather than modifying one, in a
      // subtask gated behind a clean one so it can never share a wave.
      const run = await graded(ctx);
      ctx.eq('overall', run.body.verdict, 'SEC');
      ctx.eq('score', run.money.__score, '40.00');
      checkTest(ctx, run, 't1', 'clean_test', { verdict: 'AC', reason: null });
      checkTest(ctx, run, 't2', 'violating_test', { verdict: 'SEC', reason: 'bundle_modified' });
      const entry = run.test('t2');
      ctx.eq('paths', entry && entry.paths, ['planted.txt']);
      // t1 is AC and must carry no paths; t2 is SEC and must carry them.
      const stray = pathsOnlyOnSec(run.report);
      ctx.ok('paths_only_on_sec', stray.length === 0, stray.join('; '));
    },
  },
  {
    component: COMPONENT,
    id: 'compile_outranks_everything',
    set: 'hidden',
    fixture: 'compile-error-outranks',
    checks: ['verdict', 'executed', 'all_subtasks_ce'],
    async run(ctx) {
      const run = await graded(ctx);
      ctx.eq('verdict', run.body.verdict, 'CE');
      ctx.eq('executed', run.trace.executed, []);
      ctx.eq('all_subtasks_ce', run.report.subtasks.map((s) => s.verdict), ['CE', 'CE']);
    },
  },
  {
    component: COMPONENT,
    id: 'manifest_rejection',
    set: 'hidden',
    fixture: 'reject-version',
    checks: REJECTED.map(([name]) => name).concat(['no_report_written', 'process_survives']),
    async run(ctx) {
      for (const [name, fixture] of REJECTED) {
        const bundle = ctx.copyNamed('hidden', fixture);
        const { body } = await ctx.grade({ bundle });
        ctx.eq(name, [body.ok, body.error && body.error.code], [false, 'E_MANIFEST']);
        if (name === 'version') {
          ctx.ok('no_report_written', ctx.textOrNull('report.json', bundle) === null,
            'report.json was written for a rejected manifest');
        }
      }
      const { body } = await ctx.call({ op: 'ping' });
      ctx.eq('process_survives', [body.ok, body.schema], [true, 'arbiter/1']);
    },
  },
  {
    component: COMPONENT,
    id: 'protocol',
    set: 'public',
    fixture: 'pass',
    checks: ['ping', 'unknown_op', 'missing_op', 'jobs_zero', 'jobs_nine', 'missing_bundle', 'still_serving', 'quit_exit_status'],
    async run(ctx) {
      const engine = ctx.newEngine('protocol');
      const ping = await ctx.call({ op: 'ping' }, engine);
      ctx.eq('ping', [ping.body.ok, ping.body.schema], [true, 'arbiter/1']);

      const unknown = await ctx.call({ op: 'frobnicate' }, engine);
      ctx.eq('unknown_op', [unknown.body.ok, unknown.body.error && unknown.body.error.code], [false, 'E_OP']);

      const missing = await engine.call({ bundle: ctx.bundle }, 20000);
      ctx.eq('missing_op', [missing.body.ok, missing.body.error && missing.body.error.code], [false, 'E_OP']);

      const zero = await ctx.call({ op: 'grade', bundle: ctx.bundle, jobs: 0 }, engine);
      ctx.eq('jobs_zero', [zero.body.ok, zero.body.error && zero.body.error.code], [false, 'E_ARGS']);

      const nine = await ctx.call({ op: 'grade', bundle: ctx.bundle, jobs: 9 }, engine);
      ctx.eq('jobs_nine', [nine.body.ok, nine.body.error && nine.body.error.code], [false, 'E_ARGS']);

      const absent = await ctx.call({ op: 'grade', bundle: ctx.bundle + '-does-not-exist' }, engine);
      ctx.eq('missing_bundle', [absent.body.ok, absent.body.error && absent.body.error.code], [false, 'E_BUNDLE']);

      const alive = await ctx.call({ op: 'ping' }, engine);
      ctx.eq('still_serving', [alive.body.ok, alive.body.schema], [true, 'arbiter/1']);

      const quit = await ctx.call({ op: 'quit' }, engine);
      const exitInfo = await engine.exited;
      ctx.eq('quit_exit_status', [quit.body.ok, exitInfo.code, exitInfo.signal], [true, 0, null]);
    },
  },
  {
    component: COMPONENT,
    id: 'report_shape',
    set: 'public',
    fixture: 'pass',
    checks: ['schema', 'subtask_order', 'test_order', 'trace_schema'],
    async run(ctx) {
      const run = await graded(ctx);
      ctx.eq('schema', run.report.schema, 'arbiter/report/1');
      ctx.eq('subtask_order', run.report.subtasks.map((s) => s.id), ['s1', 's2']);
      ctx.eq('test_order', run.report.subtasks.map((s) => s.tests.map((t) => t.id)),
        [['t1', 't2', 't3'], ['t4', 't5']]);
      ctx.eq('trace_schema', run.trace.schema, 'arbiter/trace/1');
    },
  },
];

module.exports = { cases };
