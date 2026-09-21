'use strict';

const { graded, checkTest, subtaskEntry } = require('./_common');

// Resource-limit verdicts (instruction.md sections 4.2 and 4.3).
//
// Everything asserted here is observable: the verdict string, the reason, the
// exit_code / signal pair, and the score. Nothing inspects how a limit was
// enforced.

const COMPONENT = 'resource-limits';

const cases = [
  {
    component: COMPONENT,
    id: 'cpu',
    set: 'public',
    fixture: 'tle-cpu',
    checks: ['overall', 'score', 'test', 'subtask'],
    async run(ctx) {
      const run = await graded(ctx);
      ctx.eq('overall', run.body.verdict, 'TLE');
      ctx.eq('score', run.money.__score, '0.00');
      checkTest(ctx, run, 't1', 'test', { verdict: 'TLE', reason: 'cpu', exit_code: null, signal: 'SIGKILL' });
      const subtask = subtaskEntry(run.report, 's1');
      ctx.eq('subtask', subtask && subtask.verdict, 'TLE');
    },
  },
  {
    component: COMPONENT,
    id: 'wall',
    set: 'public',
    fixture: 'tle-wall',
    checks: ['overall', 'test'],
    async run(ctx) {
      const run = await graded(ctx);
      ctx.eq('overall', run.body.verdict, 'TLE');
      // The submission sleeps: it burns no CPU at all, so a solution that only
      // watches CPU time would never terminate it.
      checkTest(ctx, run, 't1', 'test', { verdict: 'TLE', reason: 'wall', exit_code: null, signal: 'SIGKILL' });
    },
  },
  {
    component: COMPONENT,
    id: 'memory',
    set: 'public',
    fixture: 'mle',
    checks: ['overall', 'test', 'score'],
    async run(ctx) {
      const run = await graded(ctx);
      ctx.eq('overall', run.body.verdict, 'MLE');
      ctx.eq('score', run.money.__score, '0.00');
      checkTest(ctx, run, 't1', 'test', { verdict: 'MLE', reason: 'rss', exit_code: null, signal: 'SIGKILL' });
    },
  },
  {
    component: COMPONENT,
    id: 'output',
    set: 'public',
    fixture: 'ole',
    checks: ['overall', 'test'],
    async run(ctx) {
      const run = await graded(ctx);
      ctx.eq('overall', run.body.verdict, 'OLE');
      checkTest(ctx, run, 't1', 'test', { verdict: 'OLE', reason: 'stdout', exit_code: null, signal: 'SIGKILL' });
    },
  },
  {
    component: COMPONENT,
    id: 'output_not_compared',
    set: 'hidden',
    fixture: 'ole-matching',
    checks: ['overall', 'test'],
    async run(ctx) {
      // The first output_kb bytes are exactly the expected output. Comparing
      // the truncated capture would score AC; section 4.3 says OLE regardless
      // of what those bytes contain.
      const run = await graded(ctx);
      ctx.eq('overall', run.body.verdict, 'OLE');
      checkTest(ctx, run, 't1', 'test', { verdict: 'OLE', reason: 'stdout', exit_code: null, signal: 'SIGKILL' });
    },
  },
  {
    component: COMPONENT,
    id: 'runtime',
    set: 'hidden',
    fixture: 'runtime-errors',
    checks: ['by_exit_code', 'by_signal', 'clean_test', 'overall', 'score'],
    async run(ctx) {
      const run = await graded(ctx);
      // "Exited non-zero, or was killed by a signal Arbiter did not send."
      checkTest(ctx, run, 't1', 'by_exit_code', { verdict: 'RE', reason: null, exit_code: 7, signal: null });
      checkTest(ctx, run, 't2', 'by_signal', { verdict: 'RE', reason: null, exit_code: null, signal: 'SIGABRT' });
      checkTest(ctx, run, 't3', 'clean_test', { verdict: 'AC', reason: null, exit_code: 0, signal: null });
      ctx.eq('overall', run.body.verdict, 'RE');
      ctx.eq('score', run.money.__score, '33.33');
    },
  },
  {
    component: COMPONENT,
    id: 'subtask_overrides',
    set: 'hidden',
    fixture: 'limit-override',
    checks: ['inherited', 'cpu_override', 'output_override', 'wall_override', 'memory_override', 'overall', 'score'],
    async run(ctx) {
      // One program, five subtasks. The top-level limits let every mode pass;
      // each subtask overrides one key and trips a different verdict, so a
      // solution that ignores per-subtask limits scores AC across the board.
      const run = await graded(ctx);
      checkTest(ctx, run, 't1', 'inherited', { verdict: 'AC', reason: null });
      checkTest(ctx, run, 't2', 'cpu_override', { verdict: 'TLE', reason: 'cpu' });
      checkTest(ctx, run, 't3', 'output_override', { verdict: 'OLE', reason: 'stdout' });
      checkTest(ctx, run, 't4', 'wall_override', { verdict: 'TLE', reason: 'wall' });
      checkTest(ctx, run, 't5', 'memory_override', { verdict: 'MLE', reason: 'rss' });
      ctx.eq('overall', run.body.verdict, 'MLE');
      ctx.eq('score', run.money.__score, '20.00');
    },
  },
  {
    component: COMPONENT,
    id: 'process_group',
    set: 'hidden',
    fixture: 'fork-survivor',
    timeoutMs: 60000,
    checks: ['orphan_does_not_hold_the_grade', 'swarm_is_terminated', 'score'],
    async run(ctx) {
      // t1 forks a child that sleeps for 30 s and holds stdout open, then the
      // parent exits. A solution that waits for the pipe instead of the process
      // scores TLE here, and takes 30 s to do it.
      // t2 forks a swarm that all spin; the whole group has to be terminated.
      const run = await graded(ctx);
      checkTest(ctx, run, 't1', 'orphan_does_not_hold_the_grade',
        { verdict: 'AC', reason: null, exit_code: 0, signal: null });
      const swarm = run.test('t2');
      ctx.ok('swarm_is_terminated', swarm !== null && swarm.verdict === 'TLE' && swarm.signal === 'SIGKILL',
        'got ' + JSON.stringify(swarm));
      ctx.eq('score', run.money.__score, '50.00');
    },
  },
];

module.exports = { cases };
