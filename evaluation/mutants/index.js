'use strict';

// Mutants: single, realistic bugs applied to the reference as patches.
//
// Each one models a mistake a competent engineer could actually make, not a
// deliberate act of sabotage. Their purpose is to prove the verifier detects
// failure rather than passing everything, so each mutant declares:
//
//   fixture   the bundle that can tell it apart from the reference, and why
//   maxScore  the score it must fall below
//   kills     the checks that MUST flip -- a mutant that lowers the score by
//             flipping something unrelated is not evidence of anything
//
// A patch anchor that no longer matches is a hard error rather than a silent
// no-op, so a refactor of the reference cannot quietly disarm a mutant.

const mutants = [
  {
    id: 'M01-limit-verdicts-collapse',
    title: 'Every enforced-limit kill is reported as TLE',
    rationale:
      'Treating the whole limit enforcer as "the timeout killer" is the natural shape when one ' +
      'sampling loop handles cpu, wall, memory and output together.',
    fixture:
      'public/mle and public/ole: the only fixtures where a limit other than time is what was ' +
      'exceeded, so the MLE and OLE verdicts are observable in isolation.',
    maxScore: 99.0,
    kills: [
      'resource-limits.memory.test',
      'resource-limits.output.test',
      'resource-limits.subtask_overrides.memory_override',
      'resource-limits.subtask_overrides.output_override',
    ],
    patches: [{
      file: 'src/grade.js',
      find: "const KILL_VERDICT = { rss: ['MLE', 'rss'], cpu: ['TLE', 'cpu'], wall: ['TLE', 'wall'], stdout: ['OLE', 'stdout'] };",
      replace: "const KILL_VERDICT = { rss: ['TLE', 'rss'], cpu: ['TLE', 'cpu'], wall: ['TLE', 'wall'], stdout: ['TLE', 'stdout'] };",
    }],
  },

  {
    id: 'M02-reason-dropped',
    title: 'A terminated test reports a null reason',
    rationale:
      'The reason field is easy to leave out: the verdict already says what happened, and the ' +
      'field is null for most tests.',
    fixture:
      'public/tle-cpu, public/mle and hidden/interactive-deadlock: every terminated test pins a ' +
      'specific reason string, and a null there is the difference between cpu and wall.',
    maxScore: 99.0,
    kills: [
      'resource-limits.cpu.test',
      'resource-limits.memory.test',
      'resource-limits.subtask_overrides.cpu_override',
      'interactive.deadlock.test',
    ],
    patches: [{
      file: 'src/grade.js',
      find: '    entry.reason = reason;',
      replace: '    entry.reason = null;',
    }],
  },

  {
    id: 'M03-ole-output-compared',
    title: 'Output that overflowed is truncated and then compared',
    rationale:
      'Having gone to the trouble of truncating stdout to exactly output_kb, comparing it feels ' +
      'like the helpful thing to do rather than discarding the work.',
    fixture:
      'hidden/ole-matching: its first 1024 bytes are exactly the expected output, so comparing ' +
      'the truncated capture scores AC where the specification says OLE. No other fixture can ' +
      'separate "compared and failed" from "not compared".',
    maxScore: 99.0,
    kills: [
      'resource-limits.output.test',
      'resource-limits.output_not_compared.test',
      'resource-limits.output_not_compared.overall',
      'resource-limits.subtask_overrides.output_override',
    ],
    patches: [{
      file: 'src/grade.js',
      find: '  if (result.killedFor !== null) {',
      replace: "  if (result.killedFor !== null && result.killedFor !== 'stdout') {",
    }],
  },

  {
    id: 'M04-round-half-up',
    title: 'Subtask points round half-up instead of half-to-even',
    rationale:
      'Half-up is what Math.round and most naive rounding helpers do, and it agrees with ' +
      'half-to-even on every value that is not an exact half.',
    fixture:
      'hidden/rounding-half-even: four subtasks land on exact halves at once (3.125, 9.375, ' +
      '15.625, 21.875), two of which round in different directions under the two rules.',
    maxScore: 99.0,
    kills: [
      'grading-scoring.rounding_half_even.tie_down_to_even',
      'grading-scoring.rounding_half_even.tie_down_again',
      'grading-scoring.rounding_half_even.score',
    ],
    patches: [{
      file: 'src/grade.js',
      find: '  return quotient % 2 === 0 ? quotient : quotient + 1;',
      replace: '  return quotient + 1;',
    }],
  },

  {
    id: 'M05-round-sum-once',
    title: 'Raw subtask points are summed and the total rounded once',
    rationale:
      'Carrying full precision and rounding at the end is ordinarily the more accurate choice, ' +
      'and it agrees with per-subtask rounding on most weight splits.',
    fixture:
      'hidden/rounding-sum-order: weights 34/31/25/10 over 3/3/3/1 tests make three subtasks ' +
      'each truncate by a third of a cent while the raw sum is exactly 4000 cents, so the two ' +
      'orders give 39.99 and 40.00. Every other scoring fixture agrees under both.',
    maxScore: 99.9,
    revised:
      'The mutant, and it is now WEAKER. The first version rounded the total only where the ' +
      'report renders it, missing the second path that renders the same score into the protocol ' +
      'response. That left an unrounded float going through the two-decimal renderer, which ' +
      'emitted malformed JSON such as 33.33.333333333333485 and broke 24 checks across four ' +
      'components by making responses unparseable. That is a crash, not the arithmetic mistake ' +
      'this mutant is supposed to model. The revision rounds the accumulated total once, at the ' +
      'point both renderers read it, so the engine stays well-formed and differs from the ' +
      'reference in exactly one thing: the order of rounding and summing. It now flips only the ' +
      'check built to catch it.',
    kills: [
      'grading-scoring.rounding_sum_order.score',
      'byte-determinism.canonical_report.two_decimal_points',
    ],
    patches: [
      {
        file: 'src/grade.js',
        find: '    const pointsCents = roundHalfEven(subtask.weight * 100 * passing, subtask.tests.length);',
        replace: '    const pointsCents = (subtask.weight * 100 * passing) / subtask.tests.length;',
      },
      {
        file: 'src/grade.js',
        find: '      points: fixed2(outcome.pointsCents),',
        replace: '      points: fixed2(roundHalfEven(outcome.pointsCents * 100, 100)),',
      },
      {
        file: 'src/grade.js',
        find: "  const nonSkipped = subtaskEntries.filter((s) => s.verdict !== 'SKIPPED').map((s) => s.verdict);",
        replace: '  scoreCents = roundHalfEven(scoreCents * 100, 100);\n' +
          "  const nonSkipped = subtaskEntries.filter((s) => s.verdict !== 'SKIPPED').map((s) => s.verdict);",
      },
    ],
  },

  {
    id: 'M06-gated-tests-run',
    // Not demonstrable by a worked example: its effect is not in the compared
    // bytes. The specification states it instead, and this names the sentence so
    // the claim is checked rather than asserted.
    taughtBySpec: "A test that a subtask's dependencies prevented from running never appears in",
    title: 'A gated subtask still runs its tests, then is zeroed',
    rationale:
      'Running everything and applying the dependency rule afterwards is simpler to write than ' +
      'a scheduler that has to decide what to skip before it starts.',
    fixture:
      'hidden/gating-blocks: s2 and s3 are SKIPPED, and trace.json must not list their tests. ' +
      'The report is identical either way, so only the trace can see this.',
    maxScore: 99.5,
    kills: [
      'grading-scoring.gating_blocks.gated_tests_not_executed',
      'concurrency-determinism.gated_subtasks.skipped_tests_never_run',
    ],
    patches: [{
      file: 'src/grade.js',
      find: "        decided.set(subtask.id, { verdict: 'SKIPPED', pointsCents: 0, tests: [] });",
      replace:
        '        for (const id of subtask.tests) await executeTest(ctx, manifest.tests.get(id));\n' +
        "        decided.set(subtask.id, { verdict: 'SKIPPED', pointsCents: 0, tests: [] });",
    }],
  },

  {
    id: 'M07-replay-orders-by-timestamp',
    title: 'Session replay applies events in timestamp order',
    rationale:
      'A timestamp is the obvious thing to order an event log by, and in a log recorded without ' +
      'incident it agrees with the sequence number everywhere.',
    fixture:
      'hidden/session-clock-skew: its timestamps move backwards and repeat, so ordering by t ' +
      'applies an insert at position 46 to an empty buffer. The clean and out-of-order fixtures ' +
      'have monotonic timestamps and cannot see this at all.',
    maxScore: 99.0,
    kills: [
      'session-reconstruction.clock_skew.status',
      'session-reconstruction.clock_skew.events_applied',
      'session-reconstruction.clock_skew.stats',
      'session-reconstruction.clock_skew.deleted_fragments',
    ],
    patches: [{
      file: 'src/session.js',
      find: '  for (const ev of chain) {',
      replace: '  for (const ev of [...chain].sort((a, b) => a.t - b.t)) {',
    }],
  },

  {
    id: 'M08-duplicate-id-is-a-collision',
    title: 'A repeated event id is treated as a malformed log',
    rationale:
      'Section 5.1 describes a seq collision as malformed in the same breath as it describes ' +
      'duplicate ids, and conflating the two reads as defensive rather than wrong.',
    fixture:
      'public/session-duplicated and hidden/audit-duplicated: both carry repeated lines that must ' +
      'still reconstruct and still verify OK.',
    maxScore: 98.5,
    revised:
      'Threshold only. First run scored 98.03 against a declared bound of 98.00, while all six ' +
      'declared killers flipped. The bound was wrong by 0.03; the patch and the checks are ' +
      'unchanged.',
    kills: [
      'session-reconstruction.duplicated.status',
      'session-reconstruction.duplicated.events_applied',
      'session-reconstruction.duplicated.stats_not_double_counted',
      'audit-chain.duplicates_still_verify.status',
      'audit-chain.duplicates_still_verify.count',
      'audit-chain.duplicates_still_verify.root',
    ],
    patches: [{
      file: 'src/session.js',
      find: '    if (prior === undefined || ev.seq < prior.seq) {',
      replace:
        '    if (prior !== undefined) offenders.push({ seq: ev.seq, index });\n' +
        '    if (prior === undefined || ev.seq < prior.seq) {',
    }],
  },

  {
    id: 'M09-utf16-positions',
    title: 'Buffer positions are indexed by UTF-16 unit',
    rationale:
      'String.prototype.split, indexing and .length all work in UTF-16 units in JavaScript, so ' +
      'this is what you get by writing the obvious code. It is correct for everything in the ' +
      'Basic Multilingual Plane.',
    fixture:
      'hidden/session-multibyte: it deletes two astral characters with len 2, which is four ' +
      'UTF-16 units. Every other session fixture is ASCII and cannot tell the two apart.',
    maxScore: 99.0,
    kills: [
      'session-reconstruction.multibyte.status',
      'session-reconstruction.multibyte.final_sha256',
      'session-reconstruction.multibyte.deleted_fragments',
      'session-reconstruction.multibyte.codepoint_counts',
    ],
    // Re-anchored after the buffer was rewritten as a treap: the flat
    // codepoint array this used to target no longer exists, so the same
    // mistake is expressed where run lengths are now measured -- failing to
    // pair surrogates makes every length and position a UTF-16 unit count.
    patches: [{
      file: 'src/textbuffer.js',
      find: '    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {\n      const next = text.charCodeAt(i + 1);\n      if (next >= 0xdc00 && next <= 0xdfff) i++;\n    }\n    count++;\n  }\n  return count;',
      replace: '    count++;\n  }\n  return count;',
    }, {
      // An implementation that thinks in UTF-16 does so everywhere, not in
      // half its helpers: slicing by unit as well as counting by unit is what
      // actually corrupts the buffer rather than only the statistics.
      file: 'src/textbuffer.js',
      find: "  if (offset <= 0) return ['', text];",
      replace: "  if (offset <= 0) return ['', text];\n  return [text.slice(0, offset), text.slice(offset)];",
    }],
  },

  {
    id: 'M10-canonical-insertion-order',
    title: 'Canonical JSON keeps keys in insertion order',
    rationale:
      'Object key order in JavaScript is already stable and insertion-ordered, so the output ' +
      'looks deterministic and reads correctly; the sort is easy to believe is redundant.',
    fixture:
      'hidden/audit-canonical-stress and hidden/rounding-sum-order: the first feeds the canonical ' +
      'form into the chain root, which the harness recomputes independently from the event log; ' +
      'the second is re-encoded canonically by the verifier and compared byte for byte.',
    maxScore: 90.0,
    kills: [
      'byte-determinism.canonical_report.canonical_form',
      'byte-determinism.canonical_session.canonical_form',
      'byte-determinism.canonical_audit.canonical_form',
      'audit-chain.clean.root',
      'audit-chain.canonical_form.root',
      'audit-chain.single_event.root',
    ],
    patches: [{
      file: 'src/canonical.js',
      find: '    if (sortKeys) keys = keys.sort(compareByBytes);',
      replace: '    // keys are already in insertion order',
    }],
  },

  {
    id: 'M11-chain-hashes-raw-digest',
    title: 'The chain concatenates the raw digest bytes, not the hex string',
    rationale:
      'Feeding the previous digest forward as bytes is the more natural hash-chain construction, ' +
      'and it is what you write unless you notice the specification insists on the hex string.',
    fixture:
      'hidden/audit-single-event: a one event log whose root is h[1] alone, so nothing else can ' +
      'absorb the difference. The harness recomputes the expected root from the spec.',
    maxScore: 95.0,
    kills: [
      'audit-chain.single_event.root',
      'audit-chain.single_event.status',
      'audit-chain.clean.root',
      'audit-chain.canonical_form.root',
    ],
    patches: [{
      file: 'src/audit.js',
      find: "      Buffer.from(h, 'ascii'),",
      replace: "      Buffer.from(h, 'hex'),",
    }],
  },

  {
    id: 'M12-journal-before-running',
    // Not demonstrable by a worked example: its effect is not in the compared
    // bytes. The specification states it instead, and this names the sentence so
    // the claim is checked rather than asserted.
    taughtBySpec: "A test counts as complete only once its result has been",
    title: 'A test is journalled as complete before it runs',
    rationale:
      'Recording intent up front is the ordinary way to make a job queue idempotent, and it is ' +
      'invisible unless the process dies between the record and the run.',
    fixture:
      'hidden/resume-slow: four slow tests of which t2 is WA and t3 is RE. A placeholder journal ' +
      'entry reproduces the default verdict, so a resume fixture whose tests all pass would let ' +
      'this through.',
    maxScore: 99.0,
    kills: [
      'crash-resume.mid_grade.report_byte_identical',
      'crash-resume.mid_grade.wrong_answer_survives',
      'crash-resume.mid_grade.score_survives',
    ],
    patches: [{
      file: 'src/grade.js',
      find: '  const { entry, timing } = await runOneTest(ctx, test);',
      replace:
        "  journal.recordTest(test.id, { id: test.id, verdict: 'AC', reason: null, exit_code: 0, signal: null });\n" +
        '  const { entry, timing } = await runOneTest(ctx, test);',
    }],
  },

  {
    id: 'M13-containment-as-runtime-error',
    title: 'A containment violation is reported as a runtime error',
    rationale:
      'A submission caught writing outside its scratch directory has misbehaved, and RE is the ' +
      'verdict already reserved for a misbehaving process.',
    fixture:
      'public/containment and hidden/containment-create: one modifies a file and one creates ' +
      'another, and both pin SEC together with the affected paths.',
    maxScore: 99.0,
    revised:
      'The verifier, not the mutant. The patch changes only the verdict, so the entry comes out ' +
      'as RE while still carrying the SEC-only paths array -- and nothing asserted that paths ' +
      'belongs to a SEC test and nowhere else, which section 9 says it does. Two checks named ' +
      'paths_only_on_sec were added to close that hole, and the two declared killers that named ' +
      'the paths values were replaced with them: those values are genuinely untouched by this ' +
      'patch, so predicting them was simply wrong. The patch itself is byte-identical.',
    kills: [
      'grading-scoring.containment_modify.test',
      'grading-scoring.containment_modify.paths_only_on_sec',
      'grading-scoring.containment_create.paths_only_on_sec',
      'concurrency-determinism.containment_attribution.violation_still_attributed',
    ],
    patches: [{
      file: 'src/grade.js',
      find: "    entry.verdict = 'SEC';",
      replace: "    entry.verdict = 'RE';",
    }],
  },

  {
    id: 'M14-executed-in-completion-order',
    // Not demonstrable by a worked example: its effect is not in the compared
    // bytes. The specification states it instead, and this names the sentence so
    // the claim is checked rather than asserted.
    taughtBySpec: "`executed` lists the tests that actually ran, sorted ascending by byte value,",
    title: 'trace.executed lists tests in the order they finished',
    rationale:
      'Appending each test id as it completes is the obvious way to build the list, and it comes ' +
      'out sorted whenever the manifest happens to list its tests in sorted order.',
    fixture:
      'hidden/trace-order: its tests are listed t10, t9, t2, t1, so completion order and byte ' +
      'order differ. Added in this phase precisely because no other fixture could see it -- every ' +
      'other manifest lists ids that are already in sorted order.',
    maxScore: 99.9,
    kills: ['concurrency-determinism.unsorted_ids.executed_is_byte_sorted'],
    patches: [{
      file: 'src/grade.js',
      find: '    executed: sortByBytes(executed),',
      replace: '    executed: executed.slice(),',
    }],
  },

  {
    id: 'M15-log-slurped',
    // Not demonstrable by a worked example: its effect is not in the compared
    // bytes. The specification states it instead, and this names the sentence so
    // the claim is checked rather than asserted.
    taughtBySpec: "It may not hold the log.",
    title: 'The session log is read whole before anything is indexed',
    rationale:
      'readFileSync then split is how everyone writes this the first time, and it is correct -- it ' +
      'passes every check that looks at the answer. Streaming the file in windows is extra work ' +
      'with no visible payoff until something measures memory.',
    fixture:
      'scale/replay_log_size and scale/audit_log_size: twenty thousand events whose lines are ' +
      'duplicated a hundred times, so the log is a hundred times larger while the answer is ' +
      'identical to the byte. No other fixture separates holding the log from holding the output, ' +
      'because every byte a log inserts either survives in the final buffer or is reported in ' +
      'deleted_fragments, and an engine is entitled to hold its own output.',
    maxScore: 99.5,
    kills: [
      'scale.replay_log_size.peak_memory_under_2x',
      'scale.audit_log_size.peak_memory_under_2x',
    ],
    patches: [{
      file: 'src/session.js',
      find:
        "    let pending = Buffer.alloc(0);\n" +
        "    let absolute = 0; // file offset of pending[0]\n" +
        "    for (;;) {\n" +
        "      const read = fs.readSync(fd, window, 0, CHUNK, null);\n" +
        "      if (read === 0) break;\n" +
        "      const combined = pending.length > 0\n" +
        "        ? Buffer.concat([pending, window.subarray(0, read)])\n" +
        "        : Buffer.from(window.subarray(0, read));\n" +
        "      let from = 0;\n" +
        "      for (;;) {\n" +
        "        const nl = combined.indexOf(0x0a, from);\n" +
        "        if (nl === -1) break;\n" +
        "        consider(combined.subarray(from, nl), absolute + from);\n" +
        "        from = nl + 1;\n" +
        "      }\n" +
        "      pending = combined.subarray(from);\n" +
        "      absolute += from;\n" +
        "    }\n" +
        "    if (pending.length > 0) consider(pending, absolute);",
      replace:
        "    const whole = fs.readFileSync(logPath, 'utf8');\n" +
        "    const lines = whole.split('\\n');\n" +
        "    let absolute = 0;\n" +
        "    for (const line of lines) {\n" +
        "      if (line !== '') consider(Buffer.from(line, 'utf8'), absolute);\n" +
        "      absolute += Buffer.byteLength(line, 'utf8') + 1;\n" +
        "    }",
    }],
  },

  {
    id: 'M16-whole-bundle-per-test',
    // Not demonstrable by a worked example: its effect is not in the compared
    // bytes. The specification states it instead, and this names the sentence so
    // the claim is checked rather than asserted.
    taughtBySpec: "**Grading cost does not depend on bundle size.**",
    title: 'Each test gets a private copy of the entire bundle',
    rationale:
      'Section 4.4 wants a submission that writes outside its own directory to be caught, and the ' +
      'safest-looking way to get there is to give every test a complete private bundle and diff it ' +
      'afterwards. It is correct, it is simple, and its cost is the number of tests times the size ' +
      'of the bundle.',
    fixture:
      'scale/grade_bundle_size: a hundred and twenty tests carrying two megabytes of input each, ' +
      'against the same hundred and twenty tests carrying sixty-four bytes each. The verdicts, the ' +
      'points and report.json are identical, so the only thing the clock can be measuring is ' +
      'per-test cost that scales with the bundle.',
    maxScore: 99.8,
    kills: ['scale.grade_bundle_size.cost_tracks_a_correct_engine'],
    patches: [{
      file: 'src/grade.js',
      find:
        "  copyTree(path.join(bundle, 'submission'), path.join(root, 'submission'), new Set());\n" +
        "  fs.mkdirSync(path.join(root, 'tests'), { recursive: true });\n" +
        "  fs.copyFileSync(\n" +
        "    path.join(bundle, 'tests', test.id + '.in'),\n" +
        "    path.join(root, 'tests', test.id + '.in'),\n" +
        "  );",
      replace: "  copyTree(bundle, root, new Set(['out']));",
    }],
  },
];

module.exports = { mutants };
