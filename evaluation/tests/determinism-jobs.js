'use strict';

const path = require('path');

const { graded } = require('./_common');
const { timeRequest, median, showRatio, showSeconds } = require('../harness/measure');
const { buildSleepWorkload } = require('../harness/perfbundles');

// Behaviour under concurrency.
//
// Two different claims live here, and only one of them was ever checked.
//
// DETERMINISM: report.json must be byte-identical across jobs values of 1, 4
// and 8 for the same bundle. Each job count grades its own fresh copy, so
// nothing can be carried between runs.
//
// PARALLELISM: the work must actually happen at the same time. Every
// determinism check above is satisfied trivially by an engine that ignores
// `jobs` and grades one test after another -- which is exactly what a sequential
// engine does, so without the ratio case below the whole area is free.

const COMPONENT = 'concurrency-determinism';

// Eight waiting tests. A sequential engine spends 8 x SLEEP_MS; an engine with
// eight workers spends about SLEEP_MS plus process startup. The threshold sits
// far from both: the reference measures around 0.2, a sequential engine 1.0.
const TESTS = 8;
const SLEEP_MS = 500;
const MAX_RATIO = 0.6;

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

  {
    component: COMPONENT,
    id: 'jobs_are_used',
    set: null,
    fixture: null,
    timeoutMs: 300000,
    checks: ['sequential_baseline_passes', 'parallel_run_passes',
      'report_identical_across_jobs', 'eight_jobs_beat_one'],
    async run(ctx) {
      // Tests that WAIT rather than compute: wall time dominates, processor
      // time is negligible, so eight of them at once cost about what one costs.
      // The ratio is the measurement -- a slower machine moves both sides.
      const root = ctx.scratch('jobs-used');
      const bundle = path.join(root, 'sleepy');
      buildSleepWorkload(bundle, { tests: TESTS, sleepMs: SLEEP_MS });

      const run = async (jobs) => {
        const engine = ctx.newEngine('jobs' + jobs);
        try {
          const r = await timeRequest(engine, { op: 'grade', bundle, jobs }, 240000);
          return { ok: r.body && r.body.ok === true, ms: r.ms,
            report: ctx.textOrNull('report.json', bundle) };
        } catch (err) {
          return { ok: false, note: (err && err.message) || String(err) };
        } finally {
          engine.kill();
        }
      };

      const one = await run(1);
      ctx.ok('sequential_baseline_passes', one.ok === true,
        one.note || 'grading ' + TESTS + ' waiting tests with one worker did not succeed');
      if (!one.ok) {
        for (const name of ['parallel_run_passes', 'report_identical_across_jobs',
          'eight_jobs_beat_one']) {
          ctx.skip(name, 'the one-worker baseline did not grade, so a ratio against it means nothing');
        }
        return;
      }

      const eight = await run(8);
      ctx.ok('parallel_run_passes', eight.ok === true,
        eight.note || 'grading the same bundle with eight workers did not succeed');
      if (!eight.ok) {
        for (const name of ['report_identical_across_jobs', 'eight_jobs_beat_one']) {
          ctx.skip(name, 'the eight-worker run did not grade');
        }
        return;
      }

      ctx.bytes('report_identical_across_jobs', eight.report, one.report,
        'the report depends on how many workers were asked for');

      const ratio = eight.ms / one.ms;
      ctx.ok('eight_jobs_beat_one', ratio < MAX_RATIO,
        'eight workers took ' + showRatio(ratio) + ' of the time one worker took (' +
        showSeconds(one.ms) + ' then ' + showSeconds(eight.ms) + '); tests that only ' +
        'wait should overlap, so anything at or above ' + MAX_RATIO +
        'x means the work was done one test at a time');
    },
  },
];

module.exports = { cases };
