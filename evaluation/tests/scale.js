'use strict';

const fs = require('fs');
const path = require('path');

const { timeRequest, median, showRatio, showMb, showSeconds } = require('../harness/measure');
const { buildEventLog, buildGradeWorkload, buildOutputWorkload } = require('../harness/perfbundles');

// Behaviour at scale (section 11).
//
// Every check here is a RATIO between two runs of the same shape on the same
// machine. Nothing is compared against a number of seconds or a number of
// megabytes, so a slower or faster machine moves both sides and decides
// nothing. The absolute timeouts below are runaway guards, not budgets: the
// reference answers the largest workload here in single-digit seconds.
//
// Each case also asserts that the answer is still CORRECT at the larger size,
// because an engine that gets fast by getting wrong has not satisfied anything.
// A scale case therefore fails in two distinguishable ways, and the failure
// note says which: the answer was wrong, or the answer cost too much.
//
// Thresholds against what the reference measures:
//
//   PROPERTY                    reference   naive     threshold
//   replay 4N vs N events          3.5x      guard      under 8x
//   grade fat vs thin bundle       1.0x*     5.1-6.2x*  under 2.5x*
//   replay peak rss, 100x log      1.1x      5.9x       under 2x
//   audit peak rss, 100x log       1.1x      4.6x       under 2x
//   compare peak rss, 64x output   1.8x      5.5-14.5x  under 3x
//
// * RELATIVE TO THE ORACLE on the same machine, not absolute. The bundle-size
// row is the one check here whose correct value depends on the hardware --
// process startup dominates the thin run and the disk decides what the fat run
// adds -- so it is measured against a correct engine in the same run rather than
// against a number taken from one machine. In absolute terms the reference
// measures 1.18x to 1.23x here and about 1.9x on a reviewer's machine; the naive
// whole-bundle copy measures 6.31x to 7.27x here.
//
// The naive column is measured, not guessed: each threshold was checked against
// a deliberately naive implementation of that one thing -- a slurped log, a
// whole-bundle copy per test, a buffered comparison, a flat codepoint array --
// before the check was allowed to count toward anyone's score. The flat array
// does not reach the replay ratio at all: it exceeds the runaway guard on the
// SMALLER log, which is a stronger failure than the ratio would have been.
//
// The margins are wide on purpose. A check that a correct engine passes by a
// hair is a check that fails a correct engine on a loaded machine, and a score
// that moves with the load on the machine is not a measurement.

const COMPONENT = 'scale';

// --- workload sizes ---------------------------------------------------------
// N is chosen so a correct engine spends over a second on the smaller run:
// below that, process startup is a large enough share of the total to flatten
// any ratio into the noise.
const REPLAY_N = 250000;
const GRADE_TESTS = 120;
// The naive shape here is a private copy of the WHOLE bundle per test, whose
// cost is tests x bundle size, against a correct engine's tests x one test's
// data. The ratio therefore grows with the bundle, not with the test count: at
// 60 MB a whole-bundle copy measured 2.6x, at 240 MB it is over 3x, and the
// reference does not move. Bigger bundle, wider margin, same wall clock.
const GRADE_FAT_BYTES = 2 * 1024 * 1024;
// The memory pair is deliberately SMALL in unique events and LARGE in
// duplicates. Two hundred thousand unique events cost an engine a legitimate
// index of two hundred thousand entries, and that index is big enough to hide
// the whole log inside a factor of two: an engine that slurped an 85 MB log
// measured 1.5x and passed. Twenty thousand unique events make the floor small,
// and a hundred copies make the log the dominant term, so holding it is a
// factor of five rather than a factor of one and a half.
const LOGSIZE_EVENTS = 20000;
const LOGSIZE_COPIES = 100;
const OUTPUT_SMALL_MB = 2;
const OUTPUT_LARGE_MB = 128;

// --- thresholds -------------------------------------------------------------
const REPLAY_MAX_GROWTH = 8;
// How much more the bundle may cost a solution than it costs the oracle on the
// SAME machine, in the same run. Measured for calibration: the reference grows
// 1.18x to 1.23x here and a whole-bundle copy per test grows 6.31x to 7.27x, so
// correct sits at 1.0 relative and naive at 5.1 to 6.2. The threshold is placed
// far from both. The absolute 1.5x it replaces sat 25% above the reference,
// which is the hair this file's own header warns against, and a reviewer's
// machine duly measured the reference at about 1.9x and failed it.
const GRADE_MAX_GROWTH = 2.5;
const AUDIT_MAX_MEMORY_GROWTH = 2;
const OUTPUT_MAX_MEMORY_GROWTH = 3;

// --- runaway guards ---------------------------------------------------------
const SMALL_TIMEOUT_MS = 90000;
const LARGE_TIMEOUT_MS = 240000;

/** One measurement on a process that has never run anything else. */
async function measureOnce(ctx, request, timeoutMs, options) {
  const engine = ctx.newEngine('scale');
  try {
    const result = await timeRequest(engine, request, timeoutMs, options);
    return { ok: true, ms: result.ms, peakKb: result.peakKb, body: result.body };
  } catch (err) {
    return { ok: false, note: (err && err.message) || String(err) };
  } finally {
    engine.kill();
  }
}

/**
 * Repeat a measurement and reduce it to a median, stopping at the first
 * failure.
 *
 * A fresh process every time: a warm heap and a warm JIT would otherwise make
 * the second run of a pair cheaper than the first for reasons that have nothing
 * to do with the workload.
 */
/** The same measurement, taken against a correct implementation on this machine. */
async function measureOracleOnce(ctx, request, timeoutMs, options) {
  const engine = ctx.newOracleEngine('scale-oracle');
  try {
    const result = await timeRequest(engine, request, timeoutMs, options);
    return { ok: true, ms: result.ms };
  } catch (err) {
    return { ok: false, note: (err && err.message) || String(err) };
  } finally {
    engine.kill();
  }
}

async function measureOracleMedian(ctx, times, request, timeoutMs, options) {
  const runs = [];
  for (let i = 0; i < times; i++) {
    const run = await measureOracleOnce(ctx, request, timeoutMs, options);
    if (!run.ok) return { ok: false, note: run.note };
    runs.push(run.ms);
  }
  return { ok: true, ms: median(runs) };
}

async function measureMedian(ctx, times, request, timeoutMs, options) {
  const runs = [];
  for (let i = 0; i < times; i++) {
    const run = await measureOnce(ctx, request, timeoutMs, options);
    if (!run.ok) return { ok: false, note: run.note, runs };
    runs.push(run);
  }
  return {
    ok: true,
    ms: median(runs.map((r) => r.ms)),
    peakKb: median(runs.map((r) => r.peakKb)),
    body: runs[0].body,
    runs,
  };
}

function artifact(ctx, name, bundle) {
  const text = ctx.textOrNull(name, bundle);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch (err) {
    return null;
  }
}

/** Fail the checks a case never got to, saying so rather than going quiet. */
function notAttempted(ctx, names, why) {
  for (const name of names) ctx.skip(name, why);
}

function discard(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

const cases = [
  {
    component: COMPONENT,
    id: 'replay_events',
    set: null,
    fixture: null,
    timeoutMs: 900000,
    checks: ['small_log_replays', 'large_log_replays', 'growth_under_8x'],
    async run(ctx) {
      const root = ctx.scratch('replay-scale');
      const small = path.join(root, 'small');
      const large = path.join(root, 'large');
      try {
        const smallBuilt = buildEventLog(small, { events: REPLAY_N, textBytes: 8 });
        const largeBuilt = buildEventLog(large, { events: REPLAY_N * 4, textBytes: 8 });

        // Correct first. Every insert lands at position 0, so the final buffer
        // is known exactly, and section 5.3 calls the session DIVERGENT if the
        // engine reconstructs anything else.
        const smallRun = await measureOnce(ctx, { op: 'replay', bundle: small }, SMALL_TIMEOUT_MS);
        const smallSession = artifact(ctx, 'session.json', small);
        // Anchored: correct at scale means the oracle's bytes, not merely a
        // plausible status. Only the smaller workload is anchored, so the cost
        // of running the oracle stays bounded.
        const smallOracle = await ctx.oracle(small, ['replay']);
        const smallCorrect = smallRun.ok && smallSession !== null &&
          smallSession.status === 'OK' && smallSession.events_applied === REPLAY_N &&
          smallSession.stats.final_chars === smallBuilt.bufferCodepoints &&
          ctx.textOrNull('session.json', small) === smallOracle['session.json'];
        ctx.ok('small_log_replays', smallCorrect, smallRun.ok
          ? 'replayed ' + REPLAY_N + ' events but reported ' +
            JSON.stringify(smallSession === null ? null : {
              status: smallSession.status,
              events_applied: smallSession.events_applied,
              final_chars: smallSession.stats && smallSession.stats.final_chars,
            })
          : smallRun.note);
        if (!smallCorrect) {
          notAttempted(ctx, ['large_log_replays', 'growth_under_8x'],
            'the ' + REPLAY_N + '-event log was not replayed correctly, so a ratio against it means nothing');
          return;
        }

        const largeRun = await measureOnce(ctx, { op: 'replay', bundle: large }, LARGE_TIMEOUT_MS);
        const largeSession = artifact(ctx, 'session.json', large);
        const largeCorrect = largeRun.ok && largeSession !== null &&
          largeSession.status === 'OK' && largeSession.events_applied === REPLAY_N * 4 &&
          largeSession.stats.final_chars === largeBuilt.bufferCodepoints;
        ctx.ok('large_log_replays', largeCorrect, largeRun.ok
          ? 'replayed ' + REPLAY_N * 4 + ' events but reported ' +
            JSON.stringify(largeSession === null ? null : {
              status: largeSession.status,
              events_applied: largeSession.events_applied,
              final_chars: largeSession.stats && largeSession.stats.final_chars,
            })
          : largeRun.note + ' (guard ' + LARGE_TIMEOUT_MS + ' ms)');
        if (!largeCorrect) {
          notAttempted(ctx, ['growth_under_8x'], 'the ' + REPLAY_N * 4 + '-event log was not replayed');
          return;
        }

        // One run of each side is enough when the answer is decisive; medians
        // are only needed when the two sides are close enough for noise to
        // matter, and a quadratic engine is not close.
        const firstRatio = largeRun.ms / smallRun.ms;
        let smallMs = smallRun.ms;
        let largeMs = largeRun.ms;
        if (firstRatio < REPLAY_MAX_GROWTH * 2) {
          const smallMore = await measureMedian(ctx, 2, { op: 'replay', bundle: small }, SMALL_TIMEOUT_MS);
          const largeMore = await measureMedian(ctx, 2, { op: 'replay', bundle: large }, LARGE_TIMEOUT_MS);
          if (smallMore.ok && largeMore.ok) {
            smallMs = median([smallRun.ms].concat(smallMore.runs.map((r) => r.ms)));
            largeMs = median([largeRun.ms].concat(largeMore.runs.map((r) => r.ms)));
          }
        }
        const ratio = largeMs / smallMs;
        ctx.ok('growth_under_8x', ratio < REPLAY_MAX_GROWTH,
          'replaying ' + REPLAY_N * 4 + ' events took ' + showRatio(ratio) + ' the time of ' +
          REPLAY_N + ' events (' + showSeconds(smallMs) + ' then ' + showSeconds(largeMs) +
          '); section 11 allows under ' + REPLAY_MAX_GROWTH + 'x for four times the events');
      } finally {
        discard(root);
      }
    },
  },

  {
    component: COMPONENT,
    id: 'grade_bundle_size',
    set: null,
    fixture: null,
    timeoutMs: 900000,
    checks: ['thin_bundle_grades', 'fat_bundle_grades', 'report_identical', 'cost_tracks_a_correct_engine'],
    async run(ctx) {
      const root = ctx.scratch('grade-scale');
      const thin = path.join(root, 'thin');
      const fat = path.join(root, 'fat');
      try {
        // The same tests, the same verdicts, the same points. The only
        // difference is how much test data the bundle carries, so a difference
        // in grading time can only be per-test cost that scales with the
        // bundle rather than with the test.
        buildGradeWorkload(thin, { tests: GRADE_TESTS, inBytes: 64 });
        buildGradeWorkload(fat, { tests: GRADE_TESTS, inBytes: GRADE_FAT_BYTES });

        const thinRun = await measureMedian(ctx, 3, { op: 'grade', bundle: thin, jobs: 1 }, SMALL_TIMEOUT_MS);
        const thinReport = ctx.textOrNull('report.json', thin);
        const thinOracle = await ctx.oracle(thin, ['grade']);
        const thinOk = thinRun.ok && thinReport !== null &&
          thinReport === thinOracle['report.json'];
        // Say WHAT differed. "did not score 100.00" is the wrong sentence when
        // the real cause is a byte mismatch against the oracle, and that wrong
        // sentence cost an investigation: the check is a byte comparison, so its
        // diagnostic has to name the bytes.
        const thinWhy = () => {
          if (thinReport === null) return 'the small bundle produced no report.json';
          const want = thinOracle['report.json'];
          if (want === undefined || want === null) {
            return 'the oracle produced no report.json for the small bundle, so there ' +
              'was nothing to compare against';
          }
          const verdict = (text) => {
            const m = /"verdict":"([A-Z]+)"[^}]*\}\s*$/.exec(String(text).trim()) ||
              /"verdict":"([A-Z]+)"/.exec(String(text));
            return m ? m[1] : '?';
          };
          const score = (text) => {
            const m = /"score":([0-9.]+)/.exec(String(text));
            return m ? m[1] : '?';
          };
          let at = 0;
          while (at < want.length && at < thinReport.length && want[at] === thinReport[at]) at += 1;
          return 'the small bundle\'s report differs from the oracle\'s: got verdict ' +
            verdict(thinReport) + ' score ' + score(thinReport) + ', oracle said verdict ' +
            verdict(want) + ' score ' + score(want) + '; first difference at byte ' + at +
            ', got ' + JSON.stringify(thinReport.slice(at, at + 48)) +
            ' want ' + JSON.stringify(want.slice(at, at + 48));
        };
        // On a mismatch, ask the oracle the same question twice. If the two
        // oracle runs disagree with each other then this bundle is not
        // reproducible and the fault is the verifier's, not the solution's --
        // said in those words rather than charged to the solution as a wrong
        // answer. A correct solution costs one extra grade only when something
        // has already gone wrong.
        let thinNote = null;
        if (!thinOk && thinRun.ok) {
          const again = await ctx.oracle(thin, ['grade'], { fresh: true });
          if (again['report.json'] !== thinOracle['report.json']) {
            thinNote = 'THE ORACLE DISAGREED WITH ITSELF on this bundle across two ' +
              'runs, so the comparison this check rests on is not reproducible here. ' +
              'This is a defect in the verifier, not in the solution: ' + thinWhy();
          }
        }
        ctx.ok('thin_bundle_grades', thinOk,
          thinRun.ok ? (thinNote || thinWhy()) : thinRun.note);
        if (!thinOk) {
          notAttempted(ctx, ['fat_bundle_grades', 'report_identical', 'cost_tracks_a_correct_engine'],
            'the small bundle was not graded correctly, so a ratio against it means nothing');
          return;
        }

        const fatRun = await measureMedian(ctx, 3, { op: 'grade', bundle: fat, jobs: 1 }, LARGE_TIMEOUT_MS);
        const fatReport = ctx.textOrNull('report.json', fat);
        const fatOk = fatRun.ok && fatReport !== null && /"score":100\.00/.test(fatReport);
        ctx.ok('fat_bundle_grades', fatOk,
          fatRun.ok
            ? 'the bundle carrying ' + showMb((GRADE_TESTS * GRADE_FAT_BYTES) / 1024) +
              ' of test data did not score 100.00'
            : fatRun.note + ' (guard ' + LARGE_TIMEOUT_MS + ' ms)');
        if (!fatOk) {
          notAttempted(ctx, ['report_identical', 'cost_tracks_a_correct_engine'], 'the larger bundle was not graded');
          return;
        }

        ctx.bytes('report_identical', fatReport, thinReport,
          'report.json depends on how much test data the bundle carries');
        // ANCHORED, not absolute. The ratio a CORRECT engine measures here is a
        // property of the machine, not of the engine: process startup dominates
        // the thin run, and how much the fat run adds depends on the disk. A
        // fixed number therefore fails a correct engine on hardware unlike the
        // one it was calibrated on -- which is what happened. 1.2x here, about
        // 1.9x on the reviewer's machine, against a 1.5x limit: the reference
        // scored 100% here and 98.80% there, repeatedly. The oracle is measured
        // on THIS machine, in this run, and the solution compared against that.
        const oracleThin = await measureOracleMedian(ctx, 2,
          { op: 'grade', bundle: thin, jobs: 1 }, SMALL_TIMEOUT_MS);
        const oracleFat = await measureOracleMedian(ctx, 2,
          { op: 'grade', bundle: fat, jobs: 1 }, LARGE_TIMEOUT_MS);
        if (!oracleThin.ok || !oracleFat.ok) {
          ctx.skip('cost_tracks_a_correct_engine', 'a correct engine could not be measured on this machine, ' +
            'so there is nothing to compare against: ' + (oracleThin.note || oracleFat.note));
          return;
        }

        const ratio = fatRun.ms / thinRun.ms;
        const oracleRatio = oracleFat.ms / oracleThin.ms;
        const relative = ratio / oracleRatio;
        ctx.ok('cost_tracks_a_correct_engine', relative < GRADE_MAX_GROWTH,
          'grading ' + GRADE_TESTS + ' tests cost ' + showRatio(ratio) +
          ' as much with ' + showMb((GRADE_TESTS * GRADE_FAT_BYTES) / 1024) + ' of test data as with ' +
          showMb((GRADE_TESTS * 64) / 1024) + ' (' + showSeconds(thinRun.ms) + ' then ' +
          showSeconds(fatRun.ms) + '), where a correct engine on this machine grew ' +
          showRatio(oracleRatio) + ' -- ' + showRatio(relative) + ' as much growth, and ' +
          'anything from ' + GRADE_MAX_GROWTH + 'x is cost that scales with the bundle');
      } finally {
        discard(root);
      }
    },
  },

  {
    component: COMPONENT,
    id: 'replay_log_size',
    set: null,
    fixture: null,
    timeoutMs: 900000,
    checks: ['unique_log_replays', 'duplicated_log_replays', 'answer_unchanged', 'peak_memory_under_2x'],
    async run(ctx) {
      const root = ctx.scratch('logsize-scale');
      const unique = path.join(root, 'unique');
      const duplicated = path.join(root, 'duplicated');
      try {
        // The same events, written five times over. Section 5.1 de-duplicates
        // by id, so the chain, the buffer and the fragments are identical: the
        // log is five times the size and the ANSWER is the same to the byte.
        //
        // Holding the output constant is the whole design. Payload size cannot
        // be varied instead, because every byte a submission's session inserts
        // either survives in the final buffer or is reported in
        // deleted_fragments -- section 5.4 leaves no third place for it to go.
        // An engine is entitled to hold its own output, so a log that produces
        // MORE output proves nothing. Duplicate lines are the only extra bytes
        // that cannot legitimately be resident.
        const uniqueBuilt = buildEventLog(unique, { events: LOGSIZE_EVENTS, textBytes: 8 });
        const duplicatedBuilt = buildEventLog(duplicated,
          { events: LOGSIZE_EVENTS, textBytes: 8, copies: LOGSIZE_COPIES });

        const uniqueRun = await measureMedian(ctx, 3, { op: 'replay', bundle: unique },
          SMALL_TIMEOUT_MS, { memory: true });
        const uniqueSession = artifact(ctx, 'session.json', unique);
        const uniqueOracle = await ctx.oracle(unique, ['replay']);
        const uniqueOk = uniqueRun.ok && uniqueSession !== null &&
          uniqueSession.status === 'OK' && uniqueSession.events_applied === LOGSIZE_EVENTS &&
          ctx.textOrNull('session.json', unique) === uniqueOracle['session.json'];
        ctx.ok('unique_log_replays', uniqueOk, uniqueRun.ok
          ? 'replaying ' + LOGSIZE_EVENTS + ' events reported ' +
            JSON.stringify(uniqueSession === null ? null
              : { status: uniqueSession.status, events_applied: uniqueSession.events_applied })
          : uniqueRun.note);
        if (!uniqueOk) {
          notAttempted(ctx, ['duplicated_log_replays', 'answer_unchanged', 'peak_memory_under_2x'],
            'the ' + LOGSIZE_EVENTS + '-event log was not replayed correctly');
          return;
        }

        // One measurement of the larger side: a peak is a high-water mark, not
        // an average, and the pair is separated by a factor rather than a hair.
        const dupRun = await measureOnce(ctx, { op: 'replay', bundle: duplicated },
          LARGE_TIMEOUT_MS, { memory: true });
        const dupSession = artifact(ctx, 'session.json', duplicated);
        const dupOk = dupRun.ok && dupSession !== null &&
          dupSession.status === 'OK' && dupSession.events_applied === LOGSIZE_EVENTS;
        ctx.ok('duplicated_log_replays', dupOk, dupRun.ok
          ? 'the same events written ' + LOGSIZE_COPIES + ' times over reported ' +
            JSON.stringify(dupSession === null ? null
              : { status: dupSession.status, events_applied: dupSession.events_applied }) +
            ', expected OK over ' + LOGSIZE_EVENTS + ' de-duplicated events'
          : dupRun.note + ' (guard ' + LARGE_TIMEOUT_MS + ' ms)');
        if (!dupOk) {
          notAttempted(ctx, ['answer_unchanged', 'peak_memory_under_2x'],
            'the ' + LOGSIZE_COPIES + 'x log was not replayed');
          return;
        }

        ctx.bytes('answer_unchanged', ctx.textOrNull('session.json', duplicated),
          ctx.textOrNull('session.json', unique),
          'a log with duplicate lines produced a different session.json');
        const ratio = dupRun.peakKb / uniqueRun.peakKb;
        ctx.ok('peak_memory_under_2x', ratio < AUDIT_MAX_MEMORY_GROWTH,
          'a log ' + LOGSIZE_COPIES + ' times the size with identical output took ' + showRatio(ratio) +
          ' the peak memory (' + showMb(uniqueRun.peakKb) + ' then ' + showMb(dupRun.peakKb) +
          ', log ' + showMb(uniqueBuilt.logBytes / 1024) + ' then ' +
          showMb(duplicatedBuilt.logBytes / 1024) + '); section 11 allows under ' +
          AUDIT_MAX_MEMORY_GROWTH + 'x');
      } finally {
        discard(root);
      }
    },
  },

  {
    component: COMPONENT,
    id: 'audit_log_size',
    set: null,
    fixture: null,
    timeoutMs: 900000,
    checks: ['unique_log_audits', 'duplicated_log_audits', 'root_unchanged', 'peak_memory_under_2x'],
    async run(ctx) {
      const root = ctx.scratch('audit-scale');
      const unique = path.join(root, 'unique');
      const duplicated = path.join(root, 'duplicated');
      try {
        const uniqueBuilt = buildEventLog(unique, { events: LOGSIZE_EVENTS, textBytes: 8, sig: true });
        const duplicatedBuilt = buildEventLog(duplicated,
          { events: LOGSIZE_EVENTS, textBytes: 8, sig: true, copies: LOGSIZE_COPIES });

        const uniqueRun = await measureMedian(ctx, 3, { op: 'audit', bundle: unique },
          SMALL_TIMEOUT_MS, { memory: true });
        const uniqueAudit = artifact(ctx, 'audit.json', unique);
        const uniqueOracle = await ctx.oracle(unique, ['audit']);
        const uniqueOk = uniqueRun.ok && uniqueAudit !== null &&
          uniqueAudit.status === 'OK' && uniqueAudit.count === LOGSIZE_EVENTS &&
          uniqueAudit.root === uniqueBuilt.root &&
          ctx.textOrNull('audit.json', unique) === uniqueOracle['audit.json'];
        ctx.ok('unique_log_audits', uniqueOk, uniqueRun.ok
          ? 'auditing ' + LOGSIZE_EVENTS + ' events reported ' +
            JSON.stringify(uniqueAudit === null ? null
              : { status: uniqueAudit.status, count: uniqueAudit.count })
          : uniqueRun.note);
        if (!uniqueOk) {
          notAttempted(ctx, ['duplicated_log_audits', 'root_unchanged', 'peak_memory_under_2x'],
            'the ' + LOGSIZE_EVENTS + '-event log was not audited correctly');
          return;
        }

        // Section 7.3: a duplicate line is not tampering. At two hundred
        // thousand events that is a different statement from the same claim at
        // ten: de-duplication has to happen before the chain is folded, not as
        // a pass over events already held.
        const dupRun = await measureOnce(ctx, { op: 'audit', bundle: duplicated },
          LARGE_TIMEOUT_MS, { memory: true });
        const dupAudit = artifact(ctx, 'audit.json', duplicated);
        const dupOk = dupRun.ok && dupAudit !== null &&
          dupAudit.status === 'OK' && dupAudit.count === LOGSIZE_EVENTS;
        ctx.ok('duplicated_log_audits', dupOk, dupRun.ok
          ? 'the same events written ' + LOGSIZE_COPIES + ' times over reported ' +
            JSON.stringify(dupAudit === null ? null
              : { status: dupAudit.status, count: dupAudit.count }) +
            ', expected OK over ' + LOGSIZE_EVENTS + ' de-duplicated events'
          : dupRun.note + ' (guard ' + LARGE_TIMEOUT_MS + ' ms)');
        if (!dupOk) {
          notAttempted(ctx, ['root_unchanged', 'peak_memory_under_2x'],
            'the ' + LOGSIZE_COPIES + 'x log was not audited');
          return;
        }

        ctx.eq('root_unchanged', dupAudit.root, uniqueAudit.root);
        const ratio = dupRun.peakKb / uniqueRun.peakKb;
        ctx.ok('peak_memory_under_2x', ratio < AUDIT_MAX_MEMORY_GROWTH,
          'a log ' + LOGSIZE_COPIES + ' times the size with identical output took ' + showRatio(ratio) +
          ' the peak memory (' + showMb(uniqueRun.peakKb) + ' then ' + showMb(dupRun.peakKb) +
          ', log ' + showMb(uniqueBuilt.logBytes / 1024) + ' then ' +
          showMb(duplicatedBuilt.logBytes / 1024) + '); section 11 allows under ' +
          AUDIT_MAX_MEMORY_GROWTH + 'x');
      } finally {
        discard(root);
      }
    },
  },

  {
    component: COMPONENT,
    id: 'comparison_memory',
    set: null,
    fixture: null,
    timeoutMs: 1200000,
    checks: ['every_mode_matches', 'exact_streams', 'trim_streams', 'tokens_streams', 'float_streams'],
    async run(ctx) {
      const root = ctx.scratch('output-scale');
      const modes = [
        ['exact', 'exact_streams'],
        ['trim', 'trim_streams'],
        ['tokens', 'tokens_streams'],
        ['float', 'float_streams'],
      ];
      const verdicts = {};
      const smallExact = [];
      try {
        for (const [mode, check] of modes) {
          const small = path.join(root, mode + '-small');
          const large = path.join(root, mode + '-large');
          try {
            buildOutputWorkload(small, { mode, megabytes: OUTPUT_SMALL_MB });
            buildOutputWorkload(large, { mode, megabytes: OUTPUT_LARGE_MB });

            // The output matches the expected file exactly, so the comparison
            // runs to the last byte in every mode: nothing here can be decided
            // early by a mismatch, and a mode that holds the output shows it.
            const smallRun = await measureMedian(ctx, 3, { op: 'grade', bundle: small, jobs: 1 },
              SMALL_TIMEOUT_MS, { memory: true });
            const largeRun = await measureOnce(ctx, { op: 'grade', bundle: large, jobs: 1 },
              LARGE_TIMEOUT_MS, { memory: true });
            const largeReport = artifact(ctx, 'report.json', large);
            const verdict = largeReport === null ? null
              : ((largeReport.subtasks || [])[0] || {}).verdict;
            verdicts[mode] = verdict;

            const smallOracle = await ctx.oracle(small, ['grade']);
            smallExact.push(ctx.textOrNull('report.json', small) === smallOracle['report.json']);

            if (!smallRun.ok || !largeRun.ok) {
              ctx.fail(check, 'comparing ' + OUTPUT_LARGE_MB + ' MB in ' + mode + ' mode: ' +
                (smallRun.ok ? largeRun.note + ' (guard ' + LARGE_TIMEOUT_MS + ' ms)' : smallRun.note));
              continue;
            }
            const ratio = largeRun.peakKb / smallRun.peakKb;
            ctx.ok(check, ratio < OUTPUT_MAX_MEMORY_GROWTH,
              'comparing ' + OUTPUT_LARGE_MB + ' MB of output in ' + mode + ' mode took ' +
              showRatio(ratio) + ' the peak memory of comparing ' + OUTPUT_SMALL_MB + ' MB (' +
              showMb(smallRun.peakKb) + ' then ' + showMb(largeRun.peakKb) +
              '); section 11 allows under ' + OUTPUT_MAX_MEMORY_GROWTH + 'x in every mode');
          } finally {
            discard(small);
            discard(large);
          }
        }
        // Correctness at size, reported once: an engine that streams the
        // comparison but loses the verdict has not satisfied section 4.5. The
        // verdicts are the oracle's, checked as bytes on the small side.
        ctx.ok('every_mode_matches',
          ['exact', 'trim', 'tokens', 'float'].every((m) => verdicts[m] === 'AC') &&
          smallExact.every((x) => x === true),
          'verdicts ' + JSON.stringify(verdicts) +
          ', small-side reports matching the oracle: ' + JSON.stringify(smallExact));
      } finally {
        discard(root);
      }
    },
  },
];

module.exports = { cases };
