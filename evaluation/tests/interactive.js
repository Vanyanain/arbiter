'use strict';

const { graded, checkTest } = require('./_common');

// Interactive subtasks (section 4.7).

const COMPONENT = 'interactive';

const cases = [
  {
    component: COMPONENT,
    id: 'accepted',
    set: 'public',
    fixture: 'interactive',
    timeoutMs: 60000,
    checks: ['verdict', 'score', 'test'],
    async run(ctx) {
      // The interactor drives the exchange over the pipes and exits 0.
      const run = await graded(ctx);
      ctx.eq('verdict', run.body.verdict, 'AC');
      ctx.eq('score', run.money.__score, '100.00');
      checkTest(ctx, run, 't1', 'test', { verdict: 'AC', reason: null });
    },
  },
  {
    component: COMPONENT,
    id: 'wrong_answer',
    set: 'hidden',
    fixture: 'interactive-wrong-answer',
    timeoutMs: 60000,
    checks: ['accepted_test', 'rejected_test', 'score'],
    async run(ctx) {
      // The same submission answers one test correctly and the other wrongly.
      // "Interactor exits 0 -> AC. Interactor exits non-zero -> WA."
      const run = await graded(ctx);
      checkTest(ctx, run, 't1', 'accepted_test', { verdict: 'AC', reason: null });
      checkTest(ctx, run, 't2', 'rejected_test', { verdict: 'WA', reason: null });
      ctx.eq('score', run.money.__score, '50.00');
    },
  },
  {
    component: COMPONENT,
    id: 'deadlock',
    set: 'hidden',
    fixture: 'interactive-deadlock',
    timeoutMs: 60000,
    checks: ['verdict', 'test', 'score'],
    async run(ctx) {
      // Neither process writes a byte. "The verdict is TLE with reason wall,
      // attributed to the submission. A deadlock is never charged to the
      // interactor."
      const run = await graded(ctx);
      ctx.eq('verdict', run.body.verdict, 'TLE');
      // Attributed to the submission: the entry that carries the TLE is t1,
      // the submission's test, and it carries the kill Arbiter sent.
      checkTest(ctx, run, 't1', 'test', { verdict: 'TLE', reason: 'wall', exit_code: null, signal: 'SIGKILL' });
      ctx.eq('score', run.money.__score, '0.00');
    },
  },
];

module.exports = { cases };
