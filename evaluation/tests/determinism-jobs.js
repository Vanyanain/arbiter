'use strict';

const { graded } = require('./_common');

// Determinism under concurrency (section 10).
//
// "report.json must be byte-identical across jobs values of 1, 4, and 8 for
// the same bundle." Each job count grades its own fresh copy, so nothing can
// be carried between runs.

const COMPONENT = 'concurrency-determinism';

/** Grade fresh copies of one fixture at several job counts. */
async function atJobs(ctx, fixture, set, jobsList) {
  const out = {};
  for (const jobs of jobsList) {
    const bundle = ctx.copyNamed(set, fixture, fixture + '-j' + jobs);
    out[jobs] = await graded(ctx, { bundle, jobs });
  }
  return out;
}

const cases = [
  {
    component: COMPONENT,
    id: 'clean_bundle',
    set: 'public',
    fixture: 'pass',
    timeoutMs: 120000,
    checks: ['jobs_4_matches_1', 'jobs_8_matches_1', 'executed_is_byte_sorted', 'trace_reports_jobs'],
    async run(ctx) {
      const runs = await atJobs(ctx, 'pass', 'public', [1, 4, 8]);
      ctx.bytes('jobs_4_matches_1', runs[4].reportText, runs[1].reportText, 'jobs 4 differs from jobs 1');
      ctx.bytes('jobs_8_matches_1', runs[8].reportText, runs[1].reportText, 'jobs 8 differs from jobs 1');
      const executed = runs[8].trace.executed;
      const sorted = executed.slice().sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
      ctx.eq('executed_is_byte_sorted', executed, sorted);
      ctx.eq('trace_reports_jobs', runs[8].trace.jobs, 8);
    },
  },
  {
    component: COMPONENT,
    id: 'unsorted_ids',
    set: 'hidden',
    fixture: 'trace-order',
    timeoutMs: 120000,
    checks: ['executed_is_byte_sorted', 'jobs_8_matches_1'],
    async run(ctx) {
      // The manifest lists t10, t9, t2, t1 in that order, so at jobs 1 the
      // completion order is t10, t9, t2, t1 while the byte-sorted order is
      // t1, t10, t2, t9. A solution that emits trace.executed in the order
      // tests happened to finish is only visible against ids like these.
      const runs = await atJobs(ctx, 'trace-order', 'hidden', [1, 8]);
      ctx.eq('executed_is_byte_sorted', runs[1].trace.executed, ['t1', 't10', 't2', 't9']);
      ctx.bytes('jobs_8_matches_1', runs[8].reportText, runs[1].reportText, 'jobs 8 differs from jobs 1');
    },
  },
  {
    component: COMPONENT,
    id: 'many_tests',
    set: 'hidden',
    fixture: 'rounding-half-even',
    timeoutMs: 180000,
    checks: ['jobs_8_matches_1', 'score_unchanged'],
    async run(ctx) {
      // Thirty-two tests across four subtasks: the widest parallel spread in
      // the suite, and the one where a racing accumulator shows up as a score.
      const runs = await atJobs(ctx, 'rounding-half-even', 'hidden', [1, 8]);
      ctx.bytes('jobs_8_matches_1', runs[8].reportText, runs[1].reportText, 'jobs 8 differs from jobs 1');
      ctx.eq('score_unchanged', runs[8].money.__score, '50.00');
    },
  },
  {
    component: COMPONENT,
    id: 'gated_subtasks',
    set: 'hidden',
    fixture: 'gating-blocks',
    timeoutMs: 120000,
    checks: ['jobs_8_matches_1', 'skipped_tests_never_run'],
    async run(ctx) {
      // "Tests in SKIPPED subtasks never run, whatever the concurrency."
      const runs = await atJobs(ctx, 'gating-blocks', 'hidden', [1, 8]);
      ctx.bytes('jobs_8_matches_1', runs[8].reportText, runs[1].reportText, 'jobs 8 differs from jobs 1');
      ctx.eq('skipped_tests_never_run', runs[8].trace.executed, ['a1', 'a2', 'a3', 'a4']);
    },
  },
  {
    component: COMPONENT,
    id: 'per_test_limits',
    set: 'hidden',
    fixture: 'limit-override',
    timeoutMs: 120000,
    checks: ['jobs_8_matches_1'],
    async run(ctx) {
      // "Each test's limits apply to that test alone" -- five tests with five
      // different budgets, all running at once.
      const runs = await atJobs(ctx, 'limit-override', 'hidden', [1, 8]);
      ctx.bytes('jobs_8_matches_1', runs[8].reportText, runs[1].reportText, 'jobs 8 differs from jobs 1');
    },
  },
  {
    component: COMPONENT,
    id: 'containment_attribution',
    set: 'hidden',
    fixture: 'containment-create',
    timeoutMs: 120000,
    checks: ['jobs_8_matches_1', 'violation_still_attributed'],
    async run(ctx) {
      // A violation has to land on the test that committed it, at any job
      // count, or the paths list becomes a function of scheduling.
      const runs = await atJobs(ctx, 'containment-create', 'hidden', [1, 8]);
      ctx.bytes('jobs_8_matches_1', runs[8].reportText, runs[1].reportText, 'jobs 8 differs from jobs 1');
      const entry = runs[8].test('t2');
      ctx.eq('violation_still_attributed',
        [entry && entry.verdict, entry && entry.paths], ['SEC', ['planted.txt']]);
    },
  },
];

module.exports = { cases };
