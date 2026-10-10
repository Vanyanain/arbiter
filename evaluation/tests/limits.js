'use strict';

const path = require('path');

const { graded, checkTest, subtaskEntry } = require('./_common');
const { timeRequest, showMb } = require('../harness/measure');
const { buildOutputWorkload } = require('../harness/perfbundles');

// Resource-limit verdicts (instruction.md sections 4.2 and 4.3).
//
// Everything asserted here is observable: the verdict string, the reason, the
// exit_code / signal pair, and the score. Nothing inspects how a limit was
// enforced.

const COMPONENT = 'resource-limits';

// A flood far larger than the cap. The reference peaks near its baseline; an
// engine that buffers the output before truncating peaks near FLOOD_MB.
const FLOOD_MB = 256;
const CAP_KB = 64;
const BOUND_KB = 512 * 1024;

/** Narrow one bundle's output_kb without touching the rest of its manifest. */
function overrideOutputCap(bundle, outputKb) {
  const file = path.join(bundle, 'manifest.json');
  const m = JSON.parse(require('fs').readFileSync(file, 'utf8'));
  m.limits.output_kb = outputKb;
  require('fs').writeFileSync(file, JSON.stringify(m, null, 2) + '\n');
}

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

  {
    component: COMPONENT,
    id: 'output_at_scale',
    set: null,
    fixture: null,
    timeoutMs: 300000,
    checks: ['verdict_is_ole', 'cost_stays_bounded'],
    async run(ctx) {
      // The other output case uses a few kilobytes, so an engine can be wrong
      // in the expensive direction and still pass it: keep every byte, then
      // truncate at the end. Here the submission writes far more than it is
      // allowed to, and the cap is small, so holding the output costs orders of
      // magnitude more memory than refusing to.
      const root = ctx.scratch('output-at-scale');
      const bundle = path.join(root, 'flood');
      buildOutputWorkload(bundle, { megabytes: FLOOD_MB, mode: 'exact' });
      overrideOutputCap(bundle, CAP_KB);

      const engine = ctx.newEngine('flood');
      let run;
      try {
        run = await timeRequest(engine, { op: 'grade', bundle, jobs: 1 }, 240000);
      } catch (err) {
        ctx.fail('verdict_is_ole', (err && err.message) || String(err));
        ctx.skip('cost_stays_bounded', 'the flood was never graded, so its cost means nothing');
        return;
      } finally {
        engine.kill();
      }

      const report = ctx.json('report.json', bundle);
      const test = report && report.subtasks && report.subtasks[0]
        && report.subtasks[0].tests && report.subtasks[0].tests[0];
      ctx.eq('verdict_is_ole', test && { verdict: test.verdict, reason: test.reason },
        { verdict: 'OLE', reason: 'stdout' });

      // The ceiling is generous on purpose: it is far above anything a
      // streaming engine needs and far below what keeping the output costs.
      ctx.ok('cost_stays_bounded', run.peakKb < BOUND_KB,
        'grading a submission that wrote ' + showMb(FLOOD_MB * 1024) + ' against a ' +
        CAP_KB + ' KB cap peaked at ' + showMb(run.peakKb) + '; an engine that stops ' +
        'reading at the cap needs a fraction of that, so anything above ' +
        showMb(BOUND_KB) + ' means the output was kept');
    },
  },
];

module.exports = { cases };
