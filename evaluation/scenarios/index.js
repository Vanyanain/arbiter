'use strict';

// Scenarios: the unit that is scored.
//
// A scenario is one realistic workflow, PASS or FAIL, and it passes only if
// every property it needs holds at once. The 317 atomic checks are still run,
// and still reported -- they are the DIAGNOSTICS that name what broke inside a
// failed scenario -- but they are not the score.
//
// Why the score moved off the atomic checks. With 317 independent checks and
// per-area partial credit, an engine that builds eleven areas out of fourteen
// scores about 79% by construction, however hard the areas are. The cap is the
// independence, and independence was a choice, not a property of the task.
// Sections 9 and 10 do not grant partial credit either: an artifact is
// byte-identical or it is not, and a report that is right at one job count and
// wrong at eight is wrong.
//
// What a reviewer gets from this. A failed scenario is a sentence about the
// engine -- "it cannot resume a grade it was killed in the middle of" -- rather
// than a percentage. The diagnostics under it name the property. And because
// many scenarios can fail from one root cause, the runner attributes them: a
// solution is told that 14 scenarios failed on 2 distinct causes, so nobody
// counts one defect fourteen times.
//
// Each scenario names the CASES it is built from. A case is a workflow already:
// it copies a bundle, drives the engine and asserts several properties of the
// result. Naming cases rather than individual checks keeps the mapping legible
// and lets the lint insist on an exact partition -- every case belongs to
// exactly one scenario, so nothing is scored twice and nothing is scored not at
// all.

const scenarios = [
  // ======================================================================
  // grading
  // ======================================================================
  {
    id: 'clean-bundle-graded',
    group: 'grading',
    title: 'A bundle that passes grades to a well-formed report',
    workflow: 'Grade a five-test, two-subtask bundle that passes everything, and read the report back.',
    cases: ['grading-scoring.clean_pass', 'grading-scoring.report_shape'],
  },
  {
    id: 'compile-error-bundle',
    group: 'grading',
    title: 'A submission that does not compile stops everything',
    workflow: 'Grade a bundle whose submission has a syntax error, including one whose tests would otherwise violate containment.',
    cases: ['grading-scoring.compile_error', 'grading-scoring.compile_outranks_everything'],
  },
  {
    id: 'gated-dag',
    group: 'grading',
    title: 'Subtask dependencies gate what runs',
    workflow: 'Grade two bundles whose subtask DAG blocks, and does not block, its dependants.',
    cases: ['grading-scoring.gating_blocks', 'grading-scoring.gating_passes'],
  },
  {
    id: 'points-arithmetic',
    group: 'grading',
    title: 'Points are integer cents, rounded half to even, per subtask',
    workflow: 'Grade bundles whose weights and test counts land exactly on rounding boundaries.',
    cases: ['grading-scoring.rounding_half_even', 'grading-scoring.rounding_sum_order'],
  },
  {
    id: 'containment-verdicts',
    group: 'grading',
    title: 'A submission that writes into the bundle is caught and named',
    workflow: 'Grade bundles whose submissions modify and create files outside their own directory.',
    cases: ['grading-scoring.containment_modify', 'grading-scoring.containment_create'],
  },
  {
    id: 'manifest-and-protocol',
    group: 'grading',
    title: 'Bad manifests and bad requests are refused with the right code',
    workflow: 'Offer eight invalid manifests and a series of malformed requests to a live engine.',
    cases: ['grading-scoring.manifest_rejection', 'grading-scoring.protocol'],
  },

  // ======================================================================
  // limits
  // ======================================================================
  {
    id: 'time-limits',
    group: 'limits',
    title: 'CPU and wall limits are enforced and distinguished',
    workflow: 'Grade a submission that burns CPU and one that sleeps, and read the reason each was killed for.',
    cases: ['resource-limits.cpu', 'resource-limits.wall'],
  },
  {
    id: 'memory-and-output-limits',
    group: 'limits',
    title: 'Memory and output limits are enforced, and overflowed output is not compared',
    workflow: 'Grade submissions that exceed memory and output, including one whose truncated output would have matched.',
    cases: ['resource-limits.memory', 'resource-limits.output', 'resource-limits.output_not_compared'],
  },
  {
    id: 'runtime-failures',
    group: 'limits',
    title: 'A submission that fails at run time reports how',
    workflow: 'Grade submissions that exit non-zero and that die on a signal.',
    cases: ['resource-limits.runtime'],
  },
  {
    id: 'per-subtask-limits-and-forks',
    group: 'limits',
    title: 'Each test is held to its own limits, and a fork leaves no survivor',
    workflow: 'Grade a bundle with five different per-subtask budgets, and one whose submission forks.',
    cases: ['resource-limits.subtask_overrides', 'resource-limits.process_group'],
  },

  // ======================================================================
  // session
  // ======================================================================
  {
    id: 'clean-session',
    group: 'session',
    title: 'A well-formed log reconstructs the submission exactly',
    workflow: 'Replay a clean log, and one whose edits are positioned by codepoint across multibyte text.',
    cases: ['session-reconstruction.clean', 'session-reconstruction.multibyte'],
  },
  {
    id: 'unordered-and-duplicated',
    group: 'session',
    title: 'Order comes from seq alone, and duplicates are idempotent',
    workflow: 'Replay logs whose lines are shuffled, duplicated, and timestamped out of order.',
    cases: ['session-reconstruction.out_of_order', 'session-reconstruction.duplicated',
      'session-reconstruction.clock_skew'],
  },
  {
    id: 'incomplete-log',
    group: 'session',
    title: 'A gap stops replay at the missing seq',
    workflow: 'Replay a log with a hole in its sequence.',
    cases: ['session-reconstruction.gapped'],
  },
  {
    id: 'malformed-log',
    group: 'session',
    title: 'A collision or an out-of-range edit is MALFORMED',
    workflow: 'Replay a log with two events at one seq, and one whose delete reaches past the buffer.',
    cases: ['session-reconstruction.seq_collision', 'session-reconstruction.range_error'],
  },
  {
    id: 'divergent-log',
    group: 'session',
    title: 'A log that does not produce the submission is DIVERGENT',
    workflow: 'Replay logs whose snapshot, and whose final buffer, disagree with the submission on disk.',
    cases: ['session-reconstruction.divergent_snapshot', 'session-reconstruction.divergent_final'],
  },

  // ======================================================================
  // audit
  // ======================================================================
  {
    id: 'clean-chain',
    group: 'audit',
    title: 'The chain agrees to the byte on a log that has not been touched',
    workflow: 'Audit a clean log, a one-event log, and a log built to stress every canonical-form rule.',
    cases: ['audit-chain.clean', 'audit-chain.single_event', 'audit-chain.canonical_form'],
  },
  {
    id: 'duplicates-are-not-tampering',
    group: 'audit',
    title: 'A duplicated line still verifies, and a divergent session still verifies',
    workflow: 'Audit a log with duplicate lines, and one whose replay is DIVERGENT but whose chain is intact.',
    cases: ['audit-chain.duplicates_still_verify', 'audit-chain.divergent_session_still_verifies'],
  },
  {
    id: 'mutation-detected',
    group: 'audit',
    title: 'A mutated event breaks the chain in the right interval',
    workflow: 'Audit a log with one field altered, and read back where the break is reported.',
    cases: ['audit-chain.mutated'],
  },
  {
    id: 'reorder-and-splice-detected',
    group: 'audit',
    title: 'Reordering two events, and deleting one, are both detected',
    workflow: 'Audit logs whose events have been swapped and spliced out while staying structurally valid.',
    cases: ['audit-chain.reordered', 'audit-chain.spliced'],
  },
  {
    id: 'root-only-mismatch',
    group: 'audit',
    title: 'A root that disagrees while every checkpoint agrees is reported as such',
    workflow: 'Audit a log whose tampering falls after the last checkpoint.',
    cases: ['audit-chain.root_only_mismatch'],
  },
  {
    id: 'signature-and-gap-statuses',
    group: 'audit',
    title: 'Missing, unparseable, gapped and malformed inputs get the statuses the table says',
    workflow: 'Audit four bundles: no signature, a broken signature, a gapped log, a seq collision.',
    cases: ['audit-chain.gapped', 'audit-chain.signature_absent',
      'audit-chain.signature_unparseable', 'audit-chain.malformed_log'],
  },

  // ======================================================================
  // recovery
  // ======================================================================
  {
    id: 'resume-mid-grade',
    group: 'recovery',
    title: 'A grade killed in flight resumes to the same report',
    workflow: 'Kill an engine while it is grading, restart it, and compare the finished report with an uninterrupted one.',
    cases: ['crash-resume.mid_grade'],
  },
  {
    id: 'journal-invalidated',
    group: 'recovery',
    title: 'A stale journal is discarded, and a finished grade leaves none',
    workflow: 'Change the bundle under a journal and resume; then grade to completion and look for leftovers.',
    cases: ['crash-resume.journal_invalidated', 'crash-resume.completed_grade_is_tidy'],
  },
  {
    id: 'resume-twice',
    group: 'recovery',
    title: 'A grade survives being killed twice',
    workflow: 'Kill mid-grade, resume, kill the resumed grade in flight, resume again, and compare with an uninterrupted run.',
    cases: ['integration.kill_resume_twice'],
  },
  {
    id: 'resume-agrees-with-concurrency',
    group: 'recovery',
    title: 'Resume and concurrency produce one answer between them',
    workflow: 'Grade the same bundle at one job, at eight jobs, and at eight jobs through an interruption.',
    cases: ['integration.jobs_and_resume_agree'],
  },

  // ======================================================================
  // integrity
  // ======================================================================
  {
    id: 'paste-signals',
    group: 'integrity',
    title: 'The four paste signals fire on exactly their conditions',
    workflow: 'Replay logs built to sit on the threshold of external-paste volume, severity, pre-run paste and paste after focus.',
    cases: ['integrity-signals.ext_paste_volume', 'integrity-signals.ext_paste_volume_severity',
      'integrity-signals.pre_run_paste', 'integrity-signals.paste_after_focus'],
  },
  {
    id: 'deletion-signals',
    group: 'integrity',
    title: 'Mass deletion fires on a single delete and on the cumulative case',
    workflow: 'Replay logs that trip mass deletion once, and by accumulation, and read the value reported.',
    cases: ['integrity-signals.mass_deletion_single', 'integrity-signals.mass_deletion_cumulative'],
  },
  {
    id: 'edit-ratio-signal',
    group: 'integrity',
    title: 'A low edit ratio is computed in integer arithmetic',
    workflow: 'Replay a log whose inserted-character ratio falls just under the threshold.',
    cases: ['integrity-signals.low_edit_ratio'],
  },
  {
    id: 'quiet-and-ordered',
    group: 'integrity',
    title: 'Nothing fires below the thresholds, and what fires is sorted',
    workflow: 'Replay seven logs that sit just under each threshold, and one that trips several at once.',
    cases: ['integrity-signals.below_threshold', 'integrity-signals.ordering'],
  },

  // ======================================================================
  // comparison
  // ======================================================================
  {
    id: 'byte-and-trim-comparison',
    group: 'comparison',
    title: 'exact and trim decide the cases the table says they decide',
    workflow: 'Grade bundles whose outputs differ only in trailing whitespace, line endings and blank lines.',
    cases: ['output-comparison.exact', 'output-comparison.trim'],
  },
  {
    id: 'token-and-float-comparison',
    group: 'comparison',
    title: 'tokens and float decide the cases the table says they decide',
    workflow: 'Grade bundles whose outputs differ in whitespace runs, numeric tolerance, NaN and infinities.',
    cases: ['output-comparison.tokens', 'output-comparison.float'],
  },

  // ======================================================================
  // interactive
  // ======================================================================
  {
    id: 'interactive-accepted-and-wrong',
    group: 'interactive',
    title: 'An interactive subtask is judged by the interactor',
    workflow: 'Grade interactive bundles where the submission answers correctly, and where it answers one test wrongly.',
    cases: ['interactive.accepted', 'interactive.wrong_answer'],
  },
  {
    id: 'interactive-deadlock',
    group: 'interactive',
    title: 'A deadlocked interaction is charged to the submission',
    workflow: 'Grade an interactive bundle where neither side writes a byte.',
    cases: ['interactive.deadlock'],
  },

  // ======================================================================
  // determinism
  // ======================================================================
  {
    id: 'artifacts-are-canonical',
    group: 'determinism',
    title: 'All three compared artifacts are canonical to the byte',
    workflow: 'Read report.json, session.json and audit.json back as bytes, including over multibyte text.',
    cases: ['byte-determinism.canonical_report', 'byte-determinism.canonical_session',
      'byte-determinism.canonical_audit', 'byte-determinism.multibyte_artifact'],
  },
  {
    id: 'repeatable-across-processes',
    group: 'determinism',
    title: 'The same bundle produces the same bytes in a different process',
    workflow: 'Run the whole pipeline twice, in two engine processes, on two private copies, and diff every artifact.',
    cases: ['byte-determinism.repeatable', 'integration.pipeline_repeats_across_processes'],
  },
  {
    id: 'concurrency-invariant-reports',
    group: 'determinism',
    title: 'The report does not depend on how many jobs ran',
    workflow: 'Grade the same bundles at one, four and eight jobs, including thirty-two tests and five different budgets.',
    cases: ['concurrency-determinism.clean_bundle', 'concurrency-determinism.many_tests',
      'concurrency-determinism.per_test_limits'],
  },
  {
    id: 'limits-hold-at-scale',
    group: 'limits',
    title: 'A flood is stopped at the cap without being kept',
    workflow: 'Grade a submission that writes 256 MB against a 64 KB cap, and watch both the verdict and the peak memory.',
    cases: ['resource-limits.output_at_scale'],
  },
  {
    id: 'concurrency-is-real',
    group: 'determinism',
    title: 'Asking for more workers makes the work overlap',
    workflow: 'Grade eight tests that only wait, at one worker and at eight, and compare the wall clock. '
      + 'Every other concurrency scenario is satisfied by grading one test after another; this one is not.',
    cases: ['concurrency-determinism.jobs_are_used'],
  },
  {
    id: 'concurrency-invariant-ordering',
    group: 'determinism',
    title: 'Ordering and attribution do not depend on scheduling',
    workflow: 'Grade bundles with unsorted test ids, gated subtasks and a containment violation at eight jobs.',
    cases: ['concurrency-determinism.unsorted_ids', 'concurrency-determinism.gated_subtasks',
      'concurrency-determinism.containment_attribution'],
  },

  // ======================================================================
  // scale
  // ======================================================================
  {
    id: 'replay-at-a-million-events',
    group: 'scale',
    title: 'Replay is correct and close to linear at a million events',
    workflow: 'Replay logs of 250,000 and 1,000,000 events and compare correctness and cost.',
    cases: ['scale.replay_events'],
  },
  {
    id: 'grading-cost-vs-bundle',
    group: 'scale',
    title: 'Grading cost does not follow the size of the bundle',
    workflow: 'Grade the same 120 tests carrying 64 bytes and 2 MB of input each.',
    cases: ['scale.grade_bundle_size'],
  },
  {
    id: 'replay-memory-vs-log',
    group: 'scale',
    title: 'Replay memory does not follow the size of the log',
    workflow: 'Replay a log, and the same log with every line duplicated a hundred times.',
    cases: ['scale.replay_log_size'],
  },
  {
    id: 'audit-memory-vs-log',
    group: 'scale',
    title: 'Audit memory does not follow the size of the log',
    workflow: 'Audit a log, and the same log with every line duplicated a hundred times.',
    cases: ['scale.audit_log_size'],
  },
  {
    id: 'comparison-memory-every-mode',
    group: 'scale',
    title: 'No comparison mode holds the output in memory',
    workflow: 'Compare 2 MB and 128 MB of matching output in each of the four modes.',
    cases: ['scale.comparison_memory'],
  },

  // ======================================================================
  // integration
  // ======================================================================
  {
    id: 'all-ops-one-session',
    group: 'integration',
    title: 'One process, one bundle, every artifact, all consistent',
    workflow: 'Grade, replay and audit one bundle in one engine process, then check the four artifacts against each other and against the log.',
    cases: ['integration.one_session_all_ops'],
  },
  {
    id: 'gated-bundle-under-load',
    group: 'integration',
    title: 'Gating, scoring and scheduling hold together at eight jobs',
    workflow: 'Grade a three-subtask gated bundle at eight jobs and at one, and compare bytes, verdicts, the executed list and the score.',
    cases: ['integration.gated_bundle_under_load'],
  },
  {
    id: 'hostile-test-under-load',
    group: 'integration',
    title: 'A hostile submission is contained, attributed and cleaned up at eight jobs',
    workflow: 'Grade a bundle whose submission writes into it, at eight jobs, and check the verdict, the path list, the bundle afterwards and the bytes.',
    cases: ['integration.hostile_test_under_load'],
  },
  {
    id: 'grading-leaves-the-bundle-alone',
    group: 'integration',
    title: 'Grading a hostile submission does not change what replay and audit answer',
    workflow: 'Replay and audit a bundle, grade its hostile submission, then replay and audit again and diff.',
    cases: ['integration.grading_does_not_disturb_replay'],
  },
];

module.exports = { scenarios };
