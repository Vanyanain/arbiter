'use strict';

const fs = require('fs');
const path = require('path');

const { graded, checkTest } = require('./_common');

// Crash-safe resume (section 8).
//
// The kill point is chosen by WATCHING the grade, not by sleeping and hoping.
// Each test in the resume-slow fixture touches a marker file when it starts
// and another when it finishes; the verifier fills the marker directory into
// the test inputs and polls for those files. No assertion here depends on
// which test happened to be in flight when the kill landed: the resumed report
// has to match an uninterrupted one either way.

const COMPONENT = 'crash-resume';
const TEST_IDS = ['t1', 't2', 't3', 't4'];

function armMarkers(bundle, markerDir) {
  for (const id of TEST_IDS) {
    fs.writeFileSync(path.join(bundle, 'tests', id + '.in'), markerDir + '\n' + id + '\n');
  }
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll for an observable condition; returns false if it never arrives. */
async function waitFor(predicate, deadlineMs) {
  const limit = Date.now() + deadlineMs;
  for (;;) {
    if (predicate()) return true;
    if (Date.now() > limit) return false;
    await pause(10);
  }
}

const cases = [
  {
    component: COMPONENT,
    id: 'mid_grade',
    set: 'hidden',
    fixture: 'resume-slow',
    timeoutMs: 180000,
    checks: [
      'killed_while_grading', 'journal_kept_under_out', 'resume_completes',
      'report_byte_identical', 'completed_test_not_re_executed', 'executed_is_a_subset',
      'wrong_answer_survives', 'runtime_error_survives', 'score_survives',
      'no_journal_left_behind',
    ],
    async run(ctx) {
      // 1. An uninterrupted grade of the same fixture, for comparison.
      const clean = ctx.copyNamed('hidden', 'resume-slow', 'resume-clean');
      armMarkers(clean, ctx.scratch('clean-markers'));
      const cleanRun = await graded(ctx, { bundle: clean, jobs: 1 });

      // 2. The same bundle again, graded by an engine we are going to kill.
      const markers = ctx.scratch('victim-markers');
      armMarkers(ctx.bundle, markers);
      const victim = ctx.newEngine('victim');
      const outstanding = ctx.grade({ bundle: ctx.bundle, jobs: 1 }, victim).then(
        () => 'answered', () => 'interrupted',
      );

      // 3. Kill once the first test has finished and the next has started.
      const marked = (name) => fs.existsSync(path.join(markers, name));
      const reached = await waitFor(() => marked('t1.done') && marked('t2.start'), 60000);
      if (!reached) {
        ctx.fail('killed_while_grading', 'the grade never reached the second test');
        return;
      }
      victim.kill();
      const outcome = await outstanding;
      ctx.eq('killed_while_grading', outcome, 'interrupted');

      const leftBehind = ctx.outEntries();
      ctx.ok('journal_kept_under_out', leftBehind.length > 0,
        'nothing under out/ survived the crash, so nothing can be resumed from');

      // 4. Re-grade with a fresh process.
      const resumed = await graded(ctx, { bundle: ctx.bundle, jobs: 1 });
      ctx.eq('resume_completes', resumed.body.ok, true);

      // The whole point: an interrupted grade and an uninterrupted one produce
      // the same bytes.
      // Anchored to the oracle. Comparing the resumed report against this engine's
      // own uninterrupted report tests determinism, not correctness: an engine
      // whose artifacts are all wrong but self-consistent passed it.
      const oracle = await ctx.oracle(ctx.bundle, ['grade']);
      ctx.bytes('report_byte_identical', resumed.reportText, oracle['report.json'],
        'the resumed report does not match the oracle');

      const executed = (resumed.trace && resumed.trace.executed) || [];
      ctx.ok('completed_test_not_re_executed', !executed.includes('t1'),
        'trace.executed still lists t1: ' + JSON.stringify(executed));
      ctx.ok('executed_is_a_subset', executed.length < TEST_IDS.length,
        'trace.executed lists every test: ' + JSON.stringify(executed));

      // A solution that journals a test as complete BEFORE running it cannot
      // reproduce these two: they are not the default verdict.
      checkTest(ctx, resumed, 't2', 'wrong_answer_survives', { verdict: 'WA', reason: null });
      checkTest(ctx, resumed, 't3', 'runtime_error_survives', { verdict: 'RE', exit_code: 3, signal: null });
      ctx.eq('score_survives', resumed.money.__score, '50.00');

      ctx.eq('no_journal_left_behind', ctx.outEntries(), ['report.json', 'trace.json']);
    },
  },
  {
    component: COMPONENT,
    id: 'journal_invalidated',
    set: 'hidden',
    fixture: 'resume-slow',
    timeoutMs: 180000,
    checks: ['killed_while_grading', 'stale_result_discarded', 'changed_test_re_executed'],
    async run(ctx) {
      // "Discard the journal entirely and start over if any bundle content
      // changed since it was written."
      const markers = ctx.scratch('invalidate-markers');
      armMarkers(ctx.bundle, markers);
      const victim = ctx.newEngine('invalidate');
      const outstanding = ctx.grade({ bundle: ctx.bundle, jobs: 1 }, victim).then(
        () => 'answered', () => 'interrupted',
      );
      const reached = await waitFor(() => fs.existsSync(path.join(markers, 't1.done')), 60000);
      if (!reached) {
        ctx.fail('killed_while_grading', 'the grade never completed its first test');
        return;
      }
      victim.kill();
      ctx.eq('killed_while_grading', await outstanding, 'interrupted');

      // t1 printed "ok" and was AC. Change what it is graded against so the
      // correct answer is now WA; a reused journal entry would still say AC.
      fs.writeFileSync(path.join(ctx.bundle, 'tests', 't1.out'), 'changed\n');

      const regraded = await graded(ctx, { bundle: ctx.bundle, jobs: 1 });
      checkTest(ctx, regraded, 't1', 'stale_result_discarded', { verdict: 'WA' });
      const executed = (regraded.trace && regraded.trace.executed) || [];
      ctx.ok('changed_test_re_executed', executed.includes('t1'),
        'trace.executed omits t1 after the bundle changed: ' + JSON.stringify(executed));
    },
  },
  {
    component: COMPONENT,
    id: 'completed_grade_is_tidy',
    set: 'public',
    fixture: 'pass',
    checks: ['out_after_grade', 'out_after_every_op'],
    async run(ctx) {
      await graded(ctx);
      ctx.eq('out_after_grade', ctx.outEntries(), ['report.json', 'trace.json']);
      await ctx.replay();
      await ctx.audit();
      ctx.eq('out_after_every_op', ctx.outEntries(),
        ['audit.json', 'report.json', 'session.json', 'trace.json']);
    },
  },
];

module.exports = { cases };
