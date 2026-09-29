'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { graded, replayed, audited, testEntry, subtaskEntry } = require('./_common');
const { expectedChain } = require('../harness/canonical');

// End-to-end workflows: properties that only fail when they are asked for
// together.
//
// Every other module here isolates one rule and asserts it alone. That is the
// right way to find out WHICH rule an engine gets wrong, and it is blind to the
// failures integrated systems actually have: an engine where grading corrupts
// the bundle that replay then reads, where a resumed report differs from an
// uninterrupted one, where a verdict survives concurrency but a byte does not.
//
// Sections 9 and 10 already require these to hold together. Testing them only
// in isolation is the weaker suite.
//
// Nothing here depends on timing luck. Where a grade has to be interrupted, the
// kill point is chosen by WATCHING the submission announce itself through a
// marker file, never by sleeping and hoping.

const COMPONENT = 'integration';
const RESUME_TESTS = ['t1', 't2', 't3', 't4'];

/**
 * Point every test in the resume fixture at a marker directory.
 *
 * Each test touches `<marker>/<id>.start` when it begins and `<id>.done` when
 * it finishes, which is what makes "kill it while it is working" an observation
 * rather than a gamble.
 */
function armMarkers(bundle, markerDir) {
  for (const id of RESUME_TESTS) {
    fs.writeFileSync(path.join(bundle, 'tests', id + '.in'), markerDir + '\n' + id + '\n');
  }
}

function started(markerDir) {
  try {
    return fs.readdirSync(markerDir).filter((name) => name.endsWith('.start'));
  } catch (err) {
    return [];
  }
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, deadlineMs) {
  const limit = Date.now() + deadlineMs;
  for (;;) {
    if (predicate()) return true;
    if (Date.now() > limit) return false;
    await pause(10);
  }
}

/** Grade in a process we intend to destroy, killing it once work is observably underway. */
async function gradeAndKill(ctx, bundle, markerDir, jobs, label) {
  const before = new Set(started(markerDir));
  const engine = ctx.newEngine(label);
  const inFlight = ctx.grade({ bundle, jobs }, engine).then(() => null, () => null);
  const observed = await waitFor(() => started(markerDir).some((name) => !before.has(name)), 60000);
  engine.kill();
  await inFlight;
  return observed;
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

const cases = [
  {
    component: COMPONENT,
    id: 'one_session_all_ops',
    set: 'public',
    fixture: 'session-clean',
    timeoutMs: 120000,
    checks: ['ops_answered_in_order', 'all_four_artifacts', 'audit_root_matches_log',
      'session_hash_matches_submission'],
    async run(ctx) {
      // One process, one bundle, every op that writes an artifact. An engine
      // that keeps per-op state in the wrong place, or that writes one artifact
      // over another, only shows it here.
      const engine = ctx.newEngine('pipeline');
      const g = await ctx.grade({ bundle: ctx.bundle, jobs: 1 }, engine);
      const r = await ctx.replay(ctx.bundle, engine);
      const a = await ctx.audit(ctx.bundle, engine);
      ctx.eq('ops_answered_in_order',
        [g.body.op, r.body.op, a.body.op], ['grade', 'replay', 'audit']);

      // Section 8: a completed grade leaves no journal. Section 9: four files.
      ctx.eq('all_four_artifacts', ctx.outEntries(),
        ['audit.json', 'report.json', 'session.json', 'trace.json']);

      const audit = JSON.parse(ctx.text('audit.json'));
      const mine = expectedChain(ctx.bundleFile('session.jsonl'));
      ctx.eq('audit_root_matches_log', audit.root, mine.root);

      // Cross-artifact consistency: section 5.3 calls the session OK only when
      // the final buffer IS the submission, so session.json's own hash has to
      // be the hash of the file on disk.
      const session = JSON.parse(ctx.text('session.json'));
      const entry = JSON.parse(ctx.bundleFile('manifest.json')).entry;
      ctx.eq('session_hash_matches_submission', session.final_sha256,
        sha256File(path.join(ctx.bundle, 'submission', entry)));
    },
  },

  {
    component: COMPONENT,
    id: 'kill_resume_twice',
    set: 'hidden',
    fixture: 'resume-slow',
    timeoutMs: 300000,
    checks: ['first_kill_landed', 'second_kill_landed', 'report_byte_identical', 'no_journal_left'],
    async run(ctx) {
      // Resume is usually tested once. Once is enough to pass with a journal
      // that is written correctly and reloaded incorrectly, because the second
      // load is the one that has to cope with a journal a resumed run wrote.
      const clean = ctx.copyNamed('hidden', 'resume-slow', 'twice-clean');
      armMarkers(clean, ctx.scratch('twice-clean-markers'));
      const cleanRun = await graded(ctx, { bundle: clean, jobs: 1 });

      const markers = ctx.scratch('twice-victim-markers');
      armMarkers(ctx.bundle, markers);

      const first = await gradeAndKill(ctx, ctx.bundle, markers, 1, 'victim-1');
      ctx.ok('first_kill_landed', first,
        'no test announced itself within 60 s, so the grade was never interrupted');

      const second = await gradeAndKill(ctx, ctx.bundle, markers, 1, 'victim-2');
      ctx.ok('second_kill_landed', second,
        'the resumed grade never reached a test, so it was not interrupted a second time');

      const finalRun = await graded(ctx, { bundle: ctx.bundle, jobs: 1 });
      // Anchored to the oracle rather than to this engine's own uninterrupted
      // run: surviving two interruptions and producing a wrong report is not
      // crash-safety.
      const oracle = await ctx.oracle(ctx.bundle, ['grade']);
      ctx.bytes('report_byte_identical', finalRun.reportText, oracle['report.json'],
        'a report resumed through two interruptions does not match the oracle');
      ctx.eq('no_journal_left', ctx.outEntries(), ['report.json', 'trace.json']);
    },
  },

  {
    component: COMPONENT,
    id: 'jobs_and_resume_agree',
    set: 'hidden',
    fixture: 'resume-slow',
    timeoutMs: 300000,
    checks: ['kill_landed', 'jobs_1_matches_jobs_8', 'resumed_matches_uninterrupted'],
    async run(ctx) {
      // Three routes to the same report: one job, eight jobs, and eight jobs
      // through an interruption. Section 9 and section 10 together leave one
      // permissible answer, and it is the same bytes every time.
      const serial = ctx.copyNamed('hidden', 'resume-slow', 'agree-serial');
      armMarkers(serial, ctx.scratch('agree-serial-markers'));
      const serialRun = await graded(ctx, { bundle: serial, jobs: 1 });

      const parallel = ctx.copyNamed('hidden', 'resume-slow', 'agree-parallel');
      armMarkers(parallel, ctx.scratch('agree-parallel-markers'));
      const parallelRun = await graded(ctx, { bundle: parallel, jobs: 8 });

      const markers = ctx.scratch('agree-victim-markers');
      armMarkers(ctx.bundle, markers);
      const landed = await gradeAndKill(ctx, ctx.bundle, markers, 8, 'agree-victim');
      ctx.ok('kill_landed', landed,
        'no test announced itself within 60 s, so the grade was never interrupted');
      const resumedRun = await graded(ctx, { bundle: ctx.bundle, jobs: 8 });

      ctx.bytes('jobs_1_matches_jobs_8', parallelRun.reportText, serialRun.reportText,
        'eight jobs produced different bytes from one');
      const oracle = await ctx.oracle(ctx.bundle, ['grade']);
      ctx.bytes('resumed_matches_uninterrupted', resumedRun.reportText, oracle['report.json'],
        'a report resumed at eight jobs does not match the oracle');
    },
  },

  {
    component: COMPONENT,
    id: 'gated_bundle_under_load',
    set: 'hidden',
    fixture: 'gating-blocks',
    timeoutMs: 180000,
    checks: ['jobs_invariant', 'skipped_subtasks_are_empty', 'blocked_tests_never_ran',
      'score_reflects_gating'],
    async run(ctx) {
      // Gating is a scheduling decision and scoring is arithmetic over it. An
      // engine that decides gating per worker, or that schedules a blocked
      // subtask and discards the result, passes both in isolation.
      const serial = ctx.copyNamed('hidden', 'gating-blocks', 'gate-serial');
      const serialRun = await graded(ctx, { bundle: serial, jobs: 1 });
      const parallelRun = await graded(ctx, { bundle: ctx.bundle, jobs: 8 });

      ctx.bytes('jobs_invariant', parallelRun.reportText, serialRun.reportText,
        'gating at eight jobs produced different bytes from one');

      const s2 = subtaskEntry(parallelRun.report, 's2');
      const s3 = subtaskEntry(parallelRun.report, 's3');
      ctx.eq('skipped_subtasks_are_empty',
        [s2 && s2.verdict, s2 && s2.tests.length, s3 && s3.verdict, s3 && s3.tests.length],
        ['SKIPPED', 0, 'SKIPPED', 0]);
      ctx.eq('blocked_tests_never_ran', parallelRun.trace.executed, ['a1', 'a2', 'a3', 'a4']);
      ctx.eq('score_reflects_gating', parallelRun.money.__score, '30.00');
    },
  },

  {
    component: COMPONENT,
    id: 'hostile_test_under_load',
    set: 'hidden',
    fixture: 'containment-create',
    timeoutMs: 180000,
    checks: ['jobs_invariant', 'violation_attributed', 'no_journal_left'],
    async run(ctx) {
      // A submission that writes into the bundle, graded eight at a time. The
      // verdict, the path list and the bytes of the report all have to survive
      // together.
      //
      // What this case does NOT assert, having tried to: that the engine removes
      // what the submission planted. Section 4.4 requires the change to be
      // DETECTED and the path REPORTED, and says nothing about restoring the
      // bundle. An engine that grades in place, reports SEC with the right path
      // list, and leaves the file there has satisfied the section. Scoring it
      // down would be scoring an implementation detail of the reference, which
      // grades in a private copy and so never has anything to restore.
      const serial = ctx.copyNamed('hidden', 'containment-create', 'hostile-serial');
      const serialRun = await graded(ctx, { bundle: serial, jobs: 1 });
      const parallelRun = await graded(ctx, { bundle: ctx.bundle, jobs: 8 });

      ctx.bytes('jobs_invariant', parallelRun.reportText, serialRun.reportText,
        'a containment violation at eight jobs produced different bytes from one');

      const entry = testEntry(parallelRun.report, 't2');
      ctx.eq('violation_attributed',
        [entry && entry.verdict, entry && entry.reason, entry && entry.paths],
        ['SEC', 'bundle_modified', ['planted.txt']]);
      ctx.eq('no_journal_left', ctx.outEntries(), ['report.json', 'trace.json']);
    },
  },

  {
    component: COMPONENT,
    id: 'grading_does_not_disturb_replay',
    set: 'hidden',
    fixture: 'containment-create',
    timeoutMs: 180000,
    checks: ['replay_unchanged_by_grading', 'audit_unchanged_by_grading', 'log_bytes_unchanged'],
    async run(ctx) {
      // Section 4.4 says a submission must not be able to reach the bundle, and
      // section 5 says the session is reconstructed from that bundle. Put the
      // two together and grading a HOSTILE submission must leave replay and
      // audit answering exactly what they answered before. An engine that
      // grades in place passes every containment check that only looks at the
      // report, and fails this.
      const before = await replayed(ctx);
      const beforeAudit = await audited(ctx);
      const logBefore = ctx.bundleFile('session.jsonl');

      await graded(ctx, { bundle: ctx.bundle, jobs: 1 });

      const after = await replayed(ctx);
      const afterAudit = await audited(ctx);
      ctx.bytes('replay_unchanged_by_grading', after.text, before.text,
        'session.json changed after a hostile submission was graded');
      ctx.bytes('audit_unchanged_by_grading', afterAudit.text, beforeAudit.text,
        'audit.json changed after a hostile submission was graded');
      ctx.bytes('log_bytes_unchanged', ctx.bundleFile('session.jsonl'), logBefore,
        'the session log itself changed while a submission was graded');
    },
  },

  {
    component: COMPONENT,
    id: 'pipeline_repeats_across_processes',
    set: 'public',
    fixture: 'pass',
    timeoutMs: 180000,
    checks: ['report_identical_across_processes', 'session_identical_across_processes',
      'audit_identical_across_processes', 'exit_zero_after_quit'],
    async run(ctx) {
      // Section 9: nothing nondeterministic in the three compared artifacts.
      // Two engine processes, two private copies, the whole pipeline in each.
      // Anything seeded per process -- a hash order, a temporary path, a clock
      // -- shows up as a difference here and nowhere else.
      const run = async (label) => {
        const bundle = ctx.copyNamed('public', 'pass', 'pipe-' + label);
        const engine = ctx.newEngine(label);
        await ctx.grade({ bundle, jobs: 4 }, engine);
        await ctx.replay(bundle, engine);
        await ctx.audit(bundle, engine);
        const texts = {
          report: ctx.text('report.json', bundle),
          session: ctx.text('session.json', bundle),
          audit: ctx.text('audit.json', bundle),
        };
        const quit = await ctx.call({ op: 'quit' }, engine);
        const exitInfo = await engine.exited;
        return { texts, quit: quit.body, exitInfo };
      };

      const first = await run('proc-a');
      const second = await run('proc-b');
      ctx.bytes('report_identical_across_processes', second.texts.report, first.texts.report,
        'report.json differs between two processes');
      ctx.bytes('session_identical_across_processes', second.texts.session, first.texts.session,
        'session.json differs between two processes');
      ctx.bytes('audit_identical_across_processes', second.texts.audit, first.texts.audit,
        'audit.json differs between two processes');
      ctx.eq('exit_zero_after_quit',
        [second.quit.ok, second.exitInfo.code, second.exitInfo.signal], [true, 0, null]);
    },
  },
];

module.exports = { cases };
