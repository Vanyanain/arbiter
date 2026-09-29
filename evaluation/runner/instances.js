'use strict';

const { Log, limits } = require('./lib/fixtures');

// Dense instances for strict pass@1 scoring.
//
// An instance passes only if every compared artifact is byte-exact against the
// oracle. Density is the mechanism: a defect anywhere in the feature space fails
// any instance that touches it, so one defect costs a slice of the set rather
// than one check.
//
// DENSITY IS DELIBERATELY SPREAD, from about three features to about fifteen.
// If every instance were maximally dense, any single defect would fail nearly all
// of them and the score would collapse to binary -- 0% or 100% -- measuring
// "zero defects" rather than degrees of completeness, and a reviewer would be
// right to say so. A spread makes the percentage mean something: a defect in a
// rare feature costs a little, one in a common feature costs a lot, and the
// histogram by density shows which.
//
// Everything is a pure function of the seed, so the set is reproducible from one
// integer and never has to be stored.

function rng(seed) {
  let s = seed >>> 0;
  if (s === 0) s = 0x9e3779b9;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 0x100000000;
  };
}

const pick = (r, list) => list[Math.floor(r() * list.length) % list.length];
const between = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));

/** Deterministic shuffle, so the axes chosen at a given density are stable. */
function shuffled(r, list) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    const t = out[i]; out[i] = out[j]; out[j] = t;
  }
  return out;
}

const SUBMISSION = [
  'import os, sys, time',
  'data = sys.stdin.readline()',
  'first = data.strip()',
  'if first.lstrip("-").isdigit():',
  '    n = int(first)',
  '    while n != 0:',
  '        sys.stdout.write(str(n * 3) + "\\n")',
  '        sys.stdout.flush()',
  '        line = sys.stdin.readline()',
  '        if not line:',
  '            break',
  '        n = int(line.strip())',
  '    sys.exit(0)',
  'parts = first.split(":", 1)',
  'kind = parts[0]',
  'rest = parts[1] if len(parts) > 1 else ""',
  'bundle = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))',
  'if kind == "write":',
  '    with open(os.path.join(bundle, rest or "planted.txt"), "w") as fh:',
  '        fh.write("planted\\n")',
  '    sys.stdout.write("ok\\n")',
  'elif kind == "exit":',
  '    sys.exit(int(rest))',
  'elif kind == "signal":',
  '    import signal as sg',
  '    os.kill(os.getpid(), sg.SIGSEGV)',
  'elif kind == "cpu":',
  '    x = 0',
  '    while True:',
  '        x += 1',
  'elif kind == "wall":',
  '    time.sleep(30)',
  'elif kind == "flood":',
  '    while True:',
  '        sys.stdout.write("q" * 4096)',
  'elif kind == "memory":',
  '    blocks = []',
  '    while True:',
  '        blocks.append(bytearray(16 * 1024 * 1024))',
  '        time.sleep(0.01)',
  'elif kind == "say":',
  '    sys.stdout.write(rest + "\\n")',
  'else:',
  '    sys.stdout.write("ok\\n")',
  '',
].join('\n');

const INTERACTOR = [
  'import sys',
  'with open(sys.argv[1]) as fh:',
  '    start = int(fh.read().strip())',
  'for i in range(3):',
  '    sys.stdout.write(str(start + i) + "\\n")',
  '    sys.stdout.flush()',
  '    reply = sys.stdin.readline()',
  '    if reply.strip() != str((start + i) * 3):',
  '        sys.exit(1)',
  'sys.stdout.write("0\\n")',
  'sys.stdout.flush()',
  'sys.stdin.read()',
  'sys.exit(0)',
  '',
].join('\n');

const PAYLOADS = [
  'plain text',
  'a"b\\c/d',
  'tab\there',
  'ctrl\u0001\u001f end',
  'café 中文',
  'emoji 😀🚀',
  'mixed "q" / ü \u0002',
];

// Optional axes. `three` of them are always on (a passing test, a log, a
// signature), so density runs from three upwards as axes are added.
const AXES = [
  'gating', 'subtask-limits', 'containment', 'interactive', 'compare-mode',
  'tle-cpu', 'tle-wall', 'ole-flood', 'mle-memory', 're-exit', 're-signal',
  'wrong-answer', 'external-paste', 'internal-paste', 'focus', 'deleted-text',
  'unicode', 'big-pre-run-paste', 'repeated-line', 'shuffled-lines', 'gapped-log',
  // Added after seven of sixteen mutants survived a strict sweep. Each of these
  // exists because a realistic defect was invisible without it: a generator that
  // cannot see a rounding error scores an engine with a rounding error highly,
  // which is the same insensitivity as a surviving mutant.
  'rounding-tie', 'clock-skew', 'unsorted-ids',
  // Added after M05 was killed by one instance in forty. A rounding-ORDER defect
  // -- summing first and rounding once, rather than rounding each subtask --
  // only shows when the subtask fractions accumulate across a boundary that
  // neither crosses alone, which needs weights and test counts chosen for it.
  'rounding-drift',
];

// Pairs of identical subtasks where rounding each and rounding their sum give
// different answers. Verified by construction, not by hope: each entry was
// checked against round-half-to-even in both orders.
const DRIFT = [
  { weight: 11, tests: 3, passing: 1 },
  { weight: 11, tests: 3, passing: 2 },
  { weight: 13, tests: 3, passing: 1 },
  { weight: 13, tests: 3, passing: 2 },
];

// Byte-sorted order differs from the order these are listed in, so an engine
// that reports tests in the order they finished is distinguishable from one that
// sorts them.
const UNSORTED_IDS = ['t9', 't10', 't2', 't1', 't11', 't3', 't20', 't4'];

const VERDICT_AXES = {
  'tle-cpu': 'cpu', 'tle-wall': 'wall', 'ole-flood': 'flood',
  'mle-memory': 'memory', 're-exit': 'exit', 're-signal': 'signal',
  'wrong-answer': 'wrong', containment: 'write',
};

function testFor(r, id, kind) {
  switch (kind) {
    case 'wrong': return { in: 'say:actual\n', out: 'expected\n' };
    case 'write': return { in: 'write:planted-' + id + '.txt\n', out: 'ok\n' };
    case 'exit': return { in: 'exit:' + between(r, 1, 9) + '\n', out: 'ok\n' };
    case 'signal': return { in: 'signal\n', out: 'ok\n' };
    case 'cpu': return { in: 'cpu\n', out: 'ok\n' };
    case 'wall': return { in: 'wall\n', out: 'ok\n' };
    case 'flood': return { in: 'flood\n', out: 'ok\n' };
    case 'memory': return { in: 'memory\n', out: 'ok\n' };
    default: return { in: 'say:fine\n', out: 'fine\n' };
  }
}

function buildLog(r, target, on) {
  const log = new Log();
  const half = Math.max(1, Math.floor(target.length / 2));
  log.insert(0, target.slice(0, half));
  if (on.has('focus')) log.focus(pick(r, ['gained', 'lost']));
  // A surrogate pair EVERY time the unicode axis is on, not one payload in six.
  // Codepoint indexing and UTF-16 indexing only diverge across an astral
  // character, so without one guaranteed the mutant that counts UTF-16 units
  // survives -- which it did, at 0 of 40, until this line.
  const payload = on.has('unicode')
    ? pick(r, PAYLOADS.slice(1)) + ' \ud83d\ude80'
    : 'plain';
  if (on.has('external-paste')) {
    log.paste(half, payload, 'external');
    log.del(half, Array.from(payload).length);
  }
  if (on.has('internal-paste')) {
    log.paste(half, payload, 'internal');
    log.del(half, Array.from(payload).length);
  }
  if (on.has('deleted-text')) {
    const junk = on.has('unicode') ? pick(r, PAYLOADS) : 'junk';
    log.insert(half, junk);
    log.del(half, Array.from(junk).length);
  }
  // The unicode axis carries its own edit rather than depending on a paste axis
  // also being on. It was only reaching the buffer when one of the three
  // payload-carrying axes happened to be selected alongside it, which is why a
  // surrogate pair appeared in two instances of forty instead of all seven.
  if (on.has('unicode')) {
    log.insert(half, payload);
    log.del(half, Array.from(payload).length);
  }
  log.run();
  if (on.has('big-pre-run-paste')) {
    // Before the run in event order only when the run has not happened yet, so
    // this axis is placed deliberately rather than incidentally.
    log.paste(0, 'Z'.repeat(between(r, 200, 260)), 'external');
  }
  log.insert(log.length, target.slice(half));
  log.snapshot();
  return log;
}

function makeInstance(seed, index) {
  const r = rng(seed + index * 2654435761);
  const id = 'i' + String(index).padStart(4, '0');

  // A rejection instance: the manifest is invalid and must be refused, so the
  // grade writes nothing at all. Kept as its own kind rather than an axis,
  // because it makes every grading axis moot.
  if (r() < 0.12) {
    const log = new Log();
    log.insert(0, SUBMISSION);
    log.run();
    log.snapshot();
    const flaw = pick(r, ['duplicate-test-id', 'duplicate-subtask-id', 'weights', 'forward-requires']);
    const subtasks = flaw === 'duplicate-subtask-id'
      ? [{ id: 's1', weight: 50, requires: [], tests: ['t1'] },
        { id: 's1', weight: 50, requires: [], tests: ['t2'] }]
      : flaw === 'weights'
        ? [{ id: 's1', weight: 60, requires: [], tests: ['t1'] },
          { id: 's2', weight: 60, requires: [], tests: ['t2'] }]
        : flaw === 'forward-requires'
          ? [{ id: 's1', weight: 50, requires: ['s2'], tests: ['t1'] },
            { id: 's2', weight: 50, requires: [], tests: ['t2'] }]
          : [{ id: 's1', weight: 50, requires: [], tests: ['t1', 't1'] },
            { id: 's2', weight: 50, requires: [], tests: ['t2'] }];
    return {
      id,
      ops: ['grade', 'replay', 'audit'],
      features: ['manifest-rejection:' + flaw, 'log', 'signature'],
      density: 3,
      spec: {
        source: SUBMISSION,
        limits: limits({ cpu_ms: 300, wall_ms: 2000, output_kb: 1, memory_kb: 65536 }),
        subtasks,
        tests: { t1: { in: 'ok\n', out: 'ok\n' }, t2: { in: 'ok\n', out: 'ok\n' } },
        log,
        sigInterval: pick(r, [3, 5, 10]),
      },
    };
  }

  // --- density -----------------------------------------------------------
  const density = between(r, 3, 15);
  const on = new Set(shuffled(r, AXES).slice(0, Math.max(0, density - 3)));

  // --- the tests ---------------------------------------------------------
  const kinds = ['pass'];
  for (const axis of AXES) {
    if (on.has(axis) && VERDICT_AXES[axis]) kinds.push(VERDICT_AXES[axis]);
  }
  if (kinds.length < 2) kinds.push('pass');

  const tests = {};
  const ids = [];
  kinds.forEach((kind, i) => {
    const tid = on.has('unsorted-ids') ? UNSORTED_IDS[i % UNSORTED_IDS.length] : 't' + (i + 1);
    ids.push(tid);
    tests[tid] = testFor(r, tid, kind);
  });
  if (on.has('interactive')) tests.x1 = { in: String(between(r, 2, 9)) + '\n' };

  // A subtask of weight 25 over eight tests, an odd number of them passing, so
  // its point total lands exactly half way between two cents. Without this no
  // instance can tell half-to-even from half-up.
  // Two identical subtasks whose totals round differently depending on whether
  // each is rounded or their sum is.
  const driftIds = [[], []];
  let drift = null;
  if (on.has('rounding-drift')) {
    drift = pick(r, DRIFT);
    for (let g = 0; g < 2; g++) {
      for (let i = 0; i < drift.tests; i++) {
        const tid = 'd' + (g + 1) + (i + 1);
        driftIds[g].push(tid);
        tests[tid] = i < drift.passing
          ? { in: 'say:fine\n', out: 'fine\n' }
          : { in: 'say:actual\n', out: 'expected\n' };
      }
    }
  }

  const tieIds = [];
  if (on.has('rounding-tie')) {
    const passing = pick(r, [1, 3, 5]);
    for (let i = 0; i < 8; i++) {
      const tid = 'r' + (i + 1);
      tieIds.push(tid);
      tests[tid] = i < passing
        ? { in: 'say:fine\n', out: 'fine\n' }
        : { in: 'say:actual\n', out: 'expected\n' };
    }
  }

  // --- subtasks ----------------------------------------------------------
  const half = Math.ceil(ids.length / 2);
  const groups = [ids.slice(0, half), ids.slice(half)].filter((g) => g.length > 0);
  // Reserved weights first, then the remainder split across the main groups, so
  // the total is exactly 100 however many optional subtasks are present.
  const reserved = (on.has('interactive') ? 15 : 0) + (on.has('rounding-tie') ? 25 : 0) +
    (drift === null ? 0 : drift.weight * 2);
  const forGroups = 100 - reserved;
  const each = Math.floor(forGroups / groups.length);
  const subtasks = groups.map((g, i) => ({
    id: 's' + (i + 1),
    weight: i === 0 ? forGroups - each * (groups.length - 1) : each,
    requires: i > 0 && on.has('gating') ? ['s' + i] : [],
    tests: g,
  }));
  if (on.has('rounding-tie')) {
    subtasks.push({ id: 'sr', weight: 25, requires: [], tests: tieIds });
  }
  if (drift !== null) {
    subtasks.push({ id: 'sd1', weight: drift.weight, requires: [], tests: driftIds[0] });
    subtasks.push({ id: 'sd2', weight: drift.weight, requires: [], tests: driftIds[1] });
  }
  if (on.has('interactive')) {
    subtasks.push({ id: 'sx', weight: 15, requires: [], tests: ['x1'] });
  }
  if (on.has('subtask-limits')) {
    subtasks[subtasks.length - 1].limits = { wall_ms: between(r, 1500, 1900) };
  }

  // --- the log -----------------------------------------------------------
  const log = buildLog(r, SUBMISSION, on);
  if (on.has('clock-skew') && log.events.length > 3) {
    // One event carries a timestamp earlier than the first. Ordering by seq is
    // unchanged; ordering by t is not, which is the only thing that separates
    // the two readings.
    const at = between(r, 2, log.events.length - 2);
    log.events[at].t = log.events[0].t - 5000;
  }
  const base = log.lines();
  let lines = base;
  if (on.has('shuffled-lines')) lines = base.slice().reverse();
  if (on.has('repeated-line')) lines = lines.concat([lines[between(r, 0, lines.length - 1)]]);
  if (on.has('gapped-log')) lines = lines.filter((_, i) => i !== lines.length - 2);

  return {
    id,
    ops: ['grade', 'replay', 'audit'],
    features: ['passing-test', 'log', 'signature'].concat(Array.from(on).sort()),
    density: 3 + on.size,
    spec: {
      source: SUBMISSION,
      compare: on.has('compare-mode')
        ? pick(r, [{ mode: 'trim' }, { mode: 'tokens' },
          { mode: 'float', abs: 0.000001, rel: 0.000000001 }])
        : { mode: 'exact' },
      limits: limits({ cpu_ms: 300, wall_ms: 2000, output_kb: 1, memory_kb: 65536 }),
      interactor: on.has('interactive') ? 'interactor.py' : null,
      interactorSource: on.has('interactive') ? INTERACTOR : undefined,
      subtasks,
      tests,
      log,
      lines,
      sigInterval: pick(r, [3, 5, 10]),
    },
  };
}

function makeInstances(seed, count) {
  const out = [];
  for (let i = 0; i < count; i++) out.push(makeInstance(seed, i));
  return out;
}

module.exports = { makeInstances, makeInstance, SUBMISSION, INTERACTOR, PAYLOADS, AXES };
