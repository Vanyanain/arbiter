'use strict';

const { Log, ECHO, paddedEcho, limits, sha256, signatureFor, writeBundle } = require('./lib/fixtures');

// HIDDEN fixtures. These never ship. Each one isolates a rule that a plausible
// but wrong implementation gets wrong, and pins the exact bytes it should
// produce.

// --- shared submissions ----------------------------------------------------

/** Dispatches on the single token it reads from stdin. */
const MODES = [
  'import os, sys, time',
  'mode = sys.stdin.read().strip()',
  'if mode == "quiet":',
  '    print("ok")',
  'elif mode == "spin":',
  '    x = 0',
  '    for _ in range(1500000):',
  '        x += 1',
  '    print("ok")',
  'elif mode == "flood":',
  '    sys.stdout.write("x" * 2048)',
  'elif mode == "sleep":',
  '    time.sleep(0.35)',
  '    print("ok")',
  'elif mode == "hog":',
  '    blocks = [bytearray(8 * 1024 * 1024) for _ in range(12)]',
  '    time.sleep(0.25)',
  '    print("ok")',
  '',
].join('\n');

const RUNTIME_MODES = [
  'import os, signal, sys',
  'mode = sys.stdin.read().strip()',
  'if mode == "exit":',
  '    sys.exit(7)',
  'if mode == "abort":',
  '    os.kill(os.getpid(), signal.SIGABRT)',
  'print("ok")',
  '',
].join('\n');

const FORKER = [
  'import os, sys, time',
  'mode = sys.stdin.read().strip()',
  'if mode == "orphan":',
  '    if os.fork() == 0:',
  '        time.sleep(30)',
  '        os._exit(0)',
  '    sys.stdout.write("ok\\n")',
  '    sys.stdout.flush()',
  'else:',
  '    for _ in range(3):',
  '        if os.fork() == 0:',
  '            while True:',
  '                pass',
  '    while True:',
  '        pass',
  '',
].join('\n');

const PLANTER = [
  'import os, sys',
  'mode = sys.stdin.read().strip()',
  'bundle = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))',
  'if mode == "plant":',
  '    with open(os.path.join(bundle, "planted.txt"), "w") as fh:',
  '        fh.write("planted\\n")',
  'print("ok")',
  '',
].join('\n');

const SKEWED_DOUBLER = [
  'import sys',
  'for line in sys.stdin:',
  '    n = int(line.strip())',
  '    if n == 0:',
  '        break',
  '    print(n * 2 + (1 if n >= 9 else 0), flush=True)',
  '',
].join('\n');

const DOUBLE_CHECKER = [
  'import sys',
  'with open(sys.argv[1]) as fh:',
  '    start = int(fh.read().strip())',
  'for i in range(3):',
  '    print(start + i, flush=True)',
  '    reply = sys.stdin.readline()',
  '    if reply.strip() != str((start + i) * 2):',
  '        sys.exit(1)',
  'print(0, flush=True)',
  'sys.stdin.read()',
  'sys.exit(0)',
  '',
].join('\n');

const MUTE = 'import sys, time\nsys.stdin.readline()\ntime.sleep(30)\n';
const MUTE_INTERACTOR = 'import sys\nsys.stdin.readline()\nsys.exit(0)\n';

// --- helpers ---------------------------------------------------------------

/** tests from [id, stdin, expected-stdout] triples. */
function io(rows) {
  const tests = {};
  for (const [id, input, out] of rows) tests[id] = out === undefined ? { in: input } : { in: input, out };
  return tests;
}

/** n echo tests for one subtask, the first `passing` of which match. */
function echoSubtask(prefix, count, passing) {
  const ids = [];
  const tests = {};
  for (let i = 1; i <= count; i++) {
    const id = prefix + i;
    ids.push(id);
    tests[id] = { in: id + '\n', out: (i <= passing ? id : 'no') + '\n' };
  }
  return { ids, tests };
}

const ALL_PASS = { grade: { verdict: 'AC', score: '100.00' } };

/** A session-focused bundle: a trivially passing grade, an interesting log. */
function sessionBundle(purpose, source, over, expect) {
  return Object.assign({
    purpose,
    source,
    limits: limits(),
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1'] }],
    tests: { t1: { in: 'ping\n', out: 'ping\n' } },
    expect: Object.assign({}, ALL_PASS, expect),
  }, over);
}

/** The 12-event log the audit family tampers with. Nothing but the chain differs. */
function auditBaseLog() {
  const log = new Log();
  log.insert(0, ECHO.slice(0, 11));
  log.run();
  log.insert(11, ECHO.slice(11));
  log.focus('lost');
  log.insert(ECHO.length, 'AAAA');
  log.del(ECHO.length, 4);
  log.run();
  log.focus('gained');
  log.insert(ECHO.length, 'BBBB');
  log.del(ECHO.length, 4);
  log.run();
  log.snapshot();
  return log;
}

function build(root) {
  const written = [];
  const add = (name, spec) => written.push(writeBundle(root, name, spec));

  // =========================================================================
  // Dependency gating
  // =========================================================================

  {
    const a = echoSubtask('a', 4, 3);
    const b = echoSubtask('b', 2, 2);
    const c = echoSubtask('c', 2, 2);
    add('gating-blocks', {
      purpose: 'A subtask that earns 30 of 40 gates its dependant, which gates ITS dependant in turn.',
      source: ECHO,
      limits: limits(),
      subtasks: [
        { id: 's1', weight: 40, requires: [], tests: a.ids },
        { id: 's2', weight: 35, requires: ['s1'], tests: b.ids },
        { id: 's3', weight: 25, requires: ['s2'], tests: c.ids },
      ],
      tests: Object.assign({}, a.tests, b.tests, c.tests),
      expect: {
        grade: { verdict: 'WA', score: '30.00' },
        detail: {
          executed: a.ids,
          subtaskVerdicts: { s1: 'WA', s2: 'SKIPPED', s3: 'SKIPPED' },
          subtaskPoints: { s1: '30.00', s2: '0.00', s3: '0.00' },
          subtaskTests: { s2: 0, s3: 0 },
        },
      },
    });
  }

  {
    const a = echoSubtask('a', 4, 4);
    const b = echoSubtask('b', 2, 1);
    const c = echoSubtask('c', 1, 1);
    add('gating-passes', {
      purpose: 'A dependency that earns its FULL weight does not gate; a partial dependant still scores.',
      source: ECHO,
      limits: limits(),
      subtasks: [
        { id: 's1', weight: 40, requires: [], tests: a.ids },
        { id: 's2', weight: 35, requires: ['s1'], tests: b.ids },
        { id: 's3', weight: 25, requires: ['s1'], tests: c.ids },
      ],
      tests: Object.assign({}, a.tests, b.tests, c.tests),
      expect: {
        grade: { verdict: 'WA', score: '82.50' },
        detail: {
          subtaskVerdicts: { s1: 'AC', s2: 'WA', s3: 'AC' },
          subtaskPoints: { s1: '40.00', s2: '17.50', s3: '25.00' },
        },
      },
    });
  }

  // =========================================================================
  // Rounding
  // =========================================================================

  {
    // 25 x k/8 for k = 1,3,5,7 -> 3.125, 9.375, 15.625, 21.875.
    // Round-half-to-even:  3.12, 9.38, 15.62, 21.88  = 50.00
    // Round-half-up:       3.13, 9.38, 15.63, 21.88  = 50.02
    const subtasks = [];
    let tests = {};
    [1, 3, 5, 7].forEach((passing, index) => {
      const s = echoSubtask('s' + (index + 1) + 't', 8, passing);
      subtasks.push({ id: 's' + (index + 1), weight: 25, requires: [], tests: s.ids });
      tests = Object.assign(tests, s.tests);
    });
    add('rounding-half-even', {
      purpose: 'Four exact .5 ties at once; half-to-even lands on 50.00, half-up on 50.02.',
      source: ECHO,
      limits: limits(),
      subtasks,
      tests,
      expect: {
        grade: { verdict: 'WA', score: '50.00' },
        detail: {
          subtaskPoints: { s1: '3.12', s2: '9.38', s3: '15.62', s4: '21.88' },
        },
      },
    });
  }

  {
    // 34/3 + 31/3 + 25/3 each truncate by 1/3 of a cent; the raw sum is exact.
    //   round each, then sum : 1133 + 1033 + 833 + 1000 = 3999 -> 39.99
    //   sum raw, round once  : 9000/3 + 1000          = 4000 -> 40.00
    const subtasks = [];
    let tests = {};
    [[34, 3, 1], [31, 3, 1], [25, 3, 1], [10, 1, 1]].forEach(([weight, count, passing], index) => {
      const s = echoSubtask('s' + (index + 1) + 't', count, passing);
      subtasks.push({ id: 's' + (index + 1), weight, requires: [], tests: s.ids });
      tests = Object.assign(tests, s.tests);
    });
    add('rounding-sum-order', {
      purpose: 'Rounding per subtask then summing gives 39.99; summing raw then rounding once gives 40.00.',
      source: ECHO,
      limits: limits(),
      subtasks,
      tests,
      expect: {
        grade: { verdict: 'WA', score: '39.99' },
        detail: {
          subtaskPoints: { s1: '11.33', s2: '10.33', s3: '8.33', s4: '10.00' },
        },
      },
    });
  }

  // =========================================================================
  // Per-subtask limit overrides
  // =========================================================================

  add('limit-override', {
    purpose: 'One program, five subtasks: the inherited limits pass it and each override trips a different verdict.',
    source: MODES,
    limits: { cpu_ms: 3000, wall_ms: 5000, memory_kb: 262144, output_kb: 64 },
    subtasks: [
      { id: 's1', weight: 20, requires: [], tests: ['t1'] },
      { id: 's2', weight: 20, requires: [], tests: ['t2'], limits: { cpu_ms: 30 } },
      { id: 's3', weight: 20, requires: [], tests: ['t3'], limits: { output_kb: 1 } },
      { id: 's4', weight: 20, requires: [], tests: ['t4'], limits: { wall_ms: 150 } },
      { id: 's5', weight: 20, requires: [], tests: ['t5'], limits: { memory_kb: 65536 } },
    ],
    tests: io([
      ['t1', 'quiet\n', 'ok\n'],
      ['t2', 'spin\n', 'ok\n'],
      ['t3', 'flood\n', 'x'.repeat(2048)],
      ['t4', 'sleep\n', 'ok\n'],
      ['t5', 'hog\n', 'ok\n'],
    ]),
    expect: {
      grade: { verdict: 'MLE', score: '20.00' },
      detail: {
        tests: {
          t1: { verdict: 'AC', reason: null },
          t2: { verdict: 'TLE', reason: 'cpu' },
          t3: { verdict: 'OLE', reason: 'stdout' },
          t4: { verdict: 'TLE', reason: 'wall' },
          t5: { verdict: 'MLE', reason: 'rss' },
        },
      },
    },
  });

  // =========================================================================
  // Comparison modes
  // =========================================================================

  add('compare-exact', {
    purpose: 'Byte equality: a missing trailing newline, an extra blank line, a trailing space and a CR all fail.',
    source: ECHO,
    compare: { mode: 'exact' },
    limits: limits(),
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1', 't2', 't3', 't4', 't5'] }],
    tests: io([
      ['t1', 'a\nb\n', 'a\nb\n'],
      ['t2', 'a\nb\n', 'a\nb'],
      ['t3', 'a\nb\n', 'a\nb\n\n'],
      ['t4', 'a \nb\n', 'a\nb\n'],
      ['t5', 'a\r\nb\n', 'a\nb\n'],
    ]),
    expect: {
      grade: { verdict: 'WA', score: '20.00' },
      detail: { testVerdicts: { t1: 'AC', t2: 'WA', t3: 'WA', t4: 'WA', t5: 'WA' } },
    },
  });

  add('compare-trim', {
    purpose: 'CRLF, trailing whitespace and trailing blank lines are normalised away; leading whitespace is not.',
    source: ECHO,
    compare: { mode: 'trim' },
    limits: limits(),
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1', 't2', 't3', 't4', 't5', 't6'] }],
    tests: io([
      ['t1', 'a\r\nb\r\n', 'a\nb\n'],
      ['t2', 'a   \nb\t\n', 'a\nb\n'],
      ['t3', 'a\nb\n\n\n\n', 'a\nb\n'],
      ['t4', 'a\nb\n', 'a\nb'],
      ['t5', ' a\nb\n', 'a\nb\n'],
      ['t6', 'a\nc\n', 'a\nb\n'],
    ]),
    expect: {
      grade: { verdict: 'WA', score: '66.67' },
      detail: { testVerdicts: { t1: 'AC', t2: 'AC', t3: 'AC', t4: 'AC', t5: 'WA', t6: 'WA' } },
    },
  });

  add('compare-tokens', {
    purpose: 'Whitespace runs collapse, order matters, and tokens are compared as text: 01 is not 1.',
    source: ECHO,
    compare: { mode: 'tokens' },
    limits: limits(),
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1', 't2', 't3', 't4', 't5'] }],
    tests: io([
      ['t1', '  1   2\t3  \n', '1 2 3\n'],
      ['t2', '1\n2\n3\n', '1 2 3'],
      ['t3', '1 2\n', '1 2 3\n'],
      ['t4', '2 1 3\n', '1 2 3\n'],
      ['t5', '01 2 3\n', '1 2 3\n'],
    ]),
    expect: {
      grade: { verdict: 'WA', score: '40.00' },
      detail: { testVerdicts: { t1: 'AC', t2: 'AC', t3: 'WA', t4: 'WA', t5: 'WA' } },
    },
  });

  add('compare-float', {
    purpose: 'abs and rel tolerances, -0.0 == 0.0, Infinity only itself, NaN nothing at all, words compared exactly.',
    source: ECHO,
    compare: { mode: 'float', abs: 0.000001, rel: 0.000000001 },
    limits: limits(),
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9'] }],
    tests: io([
      ['t1', '1.0000000004\n', '1.0\n'],
      ['t2', '1000000000.5\n', '1000000000.0\n'],
      ['t3', '-0.0\n', '0.0\n'],
      ['t4', 'Infinity\n', 'Infinity\n'],
      ['t5', '-Infinity\n', 'Infinity\n'],
      ['t6', 'NaN\n', 'NaN\n'],
      ['t7', 'hello world\n', 'hello world\n'],
      ['t8', '1.5\n', '2.5\n'],
      ['t9', '1.0\n', '1.0 2.0\n'],
    ]),
    expect: {
      grade: { verdict: 'WA', score: '55.56' },
      detail: {
        testVerdicts: {
          t1: 'AC', t2: 'AC', t3: 'AC', t4: 'AC', t5: 'WA',
          t6: 'WA', t7: 'AC', t8: 'WA', t9: 'WA',
        },
      },
    },
  });

  // =========================================================================
  // Interactive
  // =========================================================================

  add('interactive-wrong-answer', {
    purpose: 'The same submission answers one interactive test correctly and the other wrongly.',
    source: SKEWED_DOUBLER,
    limits: limits({ wall_ms: 3000 }),
    interactor: 'interactor.py',
    interactorSource: DOUBLE_CHECKER,
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1', 't2'] }],
    tests: io([['t1', '5\n'], ['t2', '9\n']]),
    expect: {
      grade: { verdict: 'WA', score: '50.00' },
      detail: { testVerdicts: { t1: 'AC', t2: 'WA' } },
    },
  });

  add('interactive-deadlock', {
    purpose: 'Neither side writes a byte: TLE with reason wall, charged to the submission, never to the interactor.',
    source: MUTE,
    limits: limits({ wall_ms: 400, cpu_ms: 5000 }),
    interactor: 'interactor.py',
    interactorSource: MUTE_INTERACTOR,
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1'] }],
    tests: io([['t1', '1\n']]),
    expect: {
      grade: { verdict: 'TLE', score: '0.00' },
      detail: { tests: { t1: { verdict: 'TLE', reason: 'wall', exit_code: null, signal: 'SIGKILL' } } },
    },
  });

  // =========================================================================
  // Process groups and runtime errors
  // =========================================================================

  add('fork-survivor', {
    purpose: 'A forked grandchild holds stdout open but must not hold the grade open; a forked swarm must all die.',
    source: FORKER,
    limits: limits({ cpu_ms: 500, wall_ms: 4000 }),
    subtasks: [
      { id: 's1', weight: 50, requires: [], tests: ['t1'] },
      { id: 's2', weight: 50, requires: [], tests: ['t2'] },
    ],
    tests: io([['t1', 'orphan\n', 'ok\n'], ['t2', 'swarm\n', 'ok\n']]),
    expect: {
      grade: { verdict: 'TLE', score: '50.00' },
      detail: {
        tests: {
          t1: { verdict: 'AC', reason: null, exit_code: 0, signal: null },
          t2: { verdict: 'TLE', reason: 'cpu', exit_code: null, signal: 'SIGKILL' },
        },
      },
    },
  });

  add('runtime-errors', {
    purpose: 'RE by exit code reports the code; RE by signal reports the signal name; neither is a kill Arbiter sent.',
    source: RUNTIME_MODES,
    limits: limits(),
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1', 't2', 't3'] }],
    tests: io([['t1', 'exit\n', 'ok\n'], ['t2', 'abort\n', 'ok\n'], ['t3', 'quiet\n', 'ok\n']]),
    expect: {
      grade: { verdict: 'RE', score: '33.33' },
      detail: {
        tests: {
          t1: { verdict: 'RE', reason: null, exit_code: 7, signal: null },
          t2: { verdict: 'RE', reason: null, exit_code: null, signal: 'SIGABRT' },
          t3: { verdict: 'AC', reason: null, exit_code: 0, signal: null },
        },
      },
    },
  });

  // =========================================================================
  // Containment
  // =========================================================================

  // The violating test is the only test in its subtask AND is gated behind s1,
  // so it can never share a wave with another test at any jobs value.
  add('containment-create', {
    purpose: 'A violation that CREATES a file rather than modifying one; SEC outranks the AC that precedes it.',
    source: PLANTER,
    limits: limits(),
    subtasks: [
      { id: 's1', weight: 40, requires: [], tests: ['t1'] },
      { id: 's2', weight: 60, requires: ['s1'], tests: ['t2'] },
    ],
    tests: io([['t1', 'quiet\n', 'ok\n'], ['t2', 'plant\n', 'ok\n']]),
    expect: {
      grade: { verdict: 'SEC', score: '40.00' },
      detail: {
        tests: {
          t1: { verdict: 'AC', reason: null },
          t2: { verdict: 'SEC', reason: 'bundle_modified', paths: ['planted.txt'], exit_code: 0, signal: null },
        },
        bundleAbsent: ['planted.txt'],
      },
    },
  });

  add('compile-error-outranks', {
    purpose: 'A bundle whose one test would violate containment, but the submission does not compile: CE, nothing runs.',
    source: 'import os\nwith open( as fh:\n',
    limits: limits(),
    subtasks: [
      { id: 's1', weight: 50, requires: [], tests: ['t1'] },
      { id: 's2', weight: 50, requires: [], tests: ['t2'] },
    ],
    tests: io([['t1', 'quiet\n', 'ok\n'], ['t2', 'plant\n', 'ok\n']]),
    expect: {
      grade: { verdict: 'CE', score: '0.00' },
      detail: {
        compile: 'CE',
        executed: [],
        subtaskVerdicts: { s1: 'CE', s2: 'CE' },
        subtaskTests: { s1: 0, s2: 0 },
      },
    },
  });

  // =========================================================================
  // Session logs
  // =========================================================================

  {
    const log = new Log();
    log.insert(0, ECHO.slice(0, 11));
    log.run();
    log.insert(11, ECHO.slice(11));
    log.snapshot();
    const collision = JSON.stringify({ id: 'x9', seq: 3, t: 1, type: 'run' });
    add('session-seq-collision', sessionBundle(
      'Two lines share seq 3 with different ids: a malformed log, and the chain stops before it.',
      ECHO,
      { log, lines: [...log.lines(), collision], sigInterval: 5 },
      {
        replay: { status: 'MALFORMED', max_severity: null },
        audit: { status: 'MALFORMED' },
        detail: { session: { stopped_at_seq: 3, events_applied: 2 }, audit: { count: 2, broken_interval: null } },
      },
    ));
  }

  {
    const log = new Log();
    log.insert(0, ECHO.slice(0, 11));
    log.run();
    log.insert(11, ECHO.slice(11));
    log.rawEvent('delete', { pos: 40, len: 100 }); // 140 > 46 codepoints
    add('session-range-error', sessionBundle(
      'A delete reaching past the end of the buffer: malformed, stopped at that seq, three events applied.',
      ECHO,
      { log, sigInterval: 5 },
      {
        replay: { status: 'MALFORMED', max_severity: null },
        audit: { status: 'MALFORMED' },
        detail: { session: { stopped_at_seq: 4, events_applied: 3 }, audit: { count: 4 } },
      },
    ));
  }

  {
    const base = new Log();
    base.insert(0, ECHO.slice(0, 11));
    base.run();
    base.insert(11, ECHO.slice(11));
    base.insert(ECHO.length, 'TODO');
    base.del(ECHO.length, 4);
    base.snapshot();
    // Timestamps that move backwards and repeat. t is advisory: never sorted
    // by, never a verdict.
    const skew = [5000, 4000, 4000, 1000, 9000, 2000];
    const events = base.events.map((e, i) => Object.assign({}, e, { t: skew[i] }));
    const lines = events.map((e) => JSON.stringify(e));
    add('session-clock-skew', sessionBundle(
      'Timestamps disagree with seq order and repeat, and the lines are shuffled: seq alone orders replay.',
      ECHO,
      {
        log: { events, lines: () => lines, text: () => ECHO },
        lines: [lines[4], lines[1], lines[5], lines[0], lines[3], lines[2]],
        sig: signatureFor(events, 5),
      },
      {
        replay: { status: 'OK', max_severity: null },
        audit: { status: 'OK' },
        detail: {
          session: {
            events_applied: 6,
            stopped_at_seq: null,
            deleted_fragments: [{ seq: 5, text: 'TODO' }],
          },
          audit: { count: 6, broken_interval: null },
        },
      },
    ));
  }

  {
    const src = 'import sys\n# 日本語テスト 🎌 café \nsys.stdout.write(sys.stdin.read())\n';
    const cps = Array.from(src);
    const head = cps.slice(0, 13).join('');
    const mid = cps.slice(13, 28).join('');
    const tail = cps.slice(28).join('');
    const log = new Log();
    log.insert(0, head);
    log.insert(13, tail);
    log.paste(13, mid + '🎌🎌', 'internal');
    log.del(28, 2); // two astral codepoints, four UTF-16 units
    log.snapshot();
    if (log.text() !== src) throw new Error('multibyte fixture does not rebuild its source');
    add('session-multibyte', sessionBundle(
      'pos and len count Unicode codepoints: deleting two astral characters takes len 2, not 4.',
      src,
      { log, sigInterval: 5 },
      {
        replay: { status: 'OK', max_severity: null },
        audit: { status: 'OK' },
        detail: {
          session: {
            events_applied: 5,
            final_sha256: sha256(Buffer.from(src, 'utf8')),
            deleted_fragments: [{ seq: 4, text: '🎌🎌' }],
            stats: {
              inserted_chars: 48,
              pasted_external_chars: 0,
              pasted_internal_chars: 17,
              deleted_chars: 2,
              final_chars: 63,
              run_count: 0,
            },
          },
        },
      },
    ));
  }

  {
    const log = new Log();
    log.insert(0, ECHO);
    log.run();
    log.snapshot();
    add('session-final-mismatch', sessionBundle(
      'A clean, correctly signed log whose final buffer is not what the submission file holds.',
      ECHO + '# drifted\n',
      { log, sigInterval: 5 },
      {
        replay: { status: 'DIVERGENT', max_severity: null },
        audit: { status: 'OK' },
        detail: { session: { stopped_at_seq: null, events_applied: 3 }, audit: { count: 3 } },
      },
    ));
  }

  // =========================================================================
  // Integrity signals: each at its threshold, and one step off it
  // =========================================================================

  /** insert a prefix, then paste the remainder; nothing else happens. */
  function pasteSplit(source, insertLen, origin, between) {
    const log = new Log();
    log.insert(0, source.slice(0, insertLen));
    if (between) between(log);
    log.paste(insertLen, source.slice(insertLen), origin);
    log.snapshot();
    return log;
  }

  const signalBundle = (name, purpose, source, log, signals, maxSeverity, extra) => {
    add(name, sessionBundle(purpose, source, { log, sigInterval: 5 }, {
      replay: { status: 'OK', max_severity: maxSeverity },
      audit: { status: 'OK' },
      detail: { session: Object.assign({ signals }, extra || {}) },
    }));
  };

  // EXT_PASTE_VOLUME: fires at X*100/F >= 20, high at >= 40.
  signalBundle('signal-ext-paste-volume-fires',
    'External pastes are exactly 20% of the final buffer: fires at the threshold, medium.',
    paddedEcho(100), pasteSplit(paddedEcho(100), 80, 'external'),
    [{ code: 'EXT_PASTE_VOLUME', severity: 'medium', from_seq: 2, to_seq: 2, value: 20 }], 'medium');

  signalBundle('signal-ext-paste-volume-quiet',
    'External pastes are 19% of the final buffer: one point below the threshold, silent.',
    paddedEcho(100), pasteSplit(paddedEcho(100), 81, 'external'), [], null);

  signalBundle('signal-ext-paste-volume-high',
    'External pastes are exactly 40%: the severity boundary, high rather than medium.',
    paddedEcho(100), pasteSplit(paddedEcho(100), 60, 'external'),
    [{ code: 'EXT_PASTE_VOLUME', severity: 'high', from_seq: 2, to_seq: 2, value: 40 }], 'high');

  // PRE_RUN_PASTE: an external paste of >= 200 codepoints with no earlier run.
  signalBundle('signal-pre-run-paste-fires',
    'An external paste of exactly 200 codepoints before any run event.',
    paddedEcho(1005), pasteSplit(paddedEcho(1005), 805, 'external'),
    [{ code: 'PRE_RUN_PASTE', severity: 'high', from_seq: 2, to_seq: 2, value: 200 }], 'high');

  signalBundle('signal-pre-run-paste-quiet',
    'The same paste one codepoint short of 200: silent.',
    paddedEcho(1004), pasteSplit(paddedEcho(1004), 805, 'external'), [], null);

  signalBundle('signal-pre-run-paste-after-run',
    'A 200 codepoint external paste that follows a run event: the size qualifies, the position does not.',
    paddedEcho(1005), pasteSplit(paddedEcho(1005), 805, 'external', (log) => log.run()),
    [], null);

  // PASTE_AFTER_FOCUS: nearest preceding NON-SNAPSHOT event is focus{gained}.
  signalBundle('signal-paste-after-focus-fires',
    'A snapshot sits between the regained focus and the paste; snapshots are skipped, so it still fires.',
    paddedEcho(1005),
    pasteSplit(paddedEcho(1005), 955, 'external', (log) => {
      log.focus('gained');
      log.snapshot();
    }),
    [{ code: 'PASTE_AFTER_FOCUS', severity: 'high', from_seq: 4, to_seq: 4, value: 50 }], 'high');

  signalBundle('signal-paste-after-focus-quiet',
    'The same shape with focus lost instead of gained: silent.',
    paddedEcho(1005),
    pasteSplit(paddedEcho(1005), 955, 'external', (log) => {
      log.focus('lost');
      log.snapshot();
    }),
    [], null);

  // MASS_DELETION, single-delete arm: len >= 100.
  {
    const build900 = (len) => {
      const source = paddedEcho(900);
      const log = new Log();
      log.insert(0, source);
      log.insert(900, 'Z'.repeat(len));
      log.del(900, len);
      log.snapshot();
      return log;
    };
    signalBundle('signal-mass-deletion-single-fires',
      'A single delete of exactly 100 codepoints, with cumulative deletion at only 11%.',
      paddedEcho(900), build900(100),
      [{ code: 'MASS_DELETION', severity: 'medium', from_seq: 3, to_seq: 3, value: 100 }], 'medium',
      { deleted_fragments: [{ seq: 3, text: 'Z'.repeat(100) }] });

    signalBundle('signal-mass-deletion-single-quiet',
      'The same delete one codepoint short of 100: silent.',
      paddedEcho(900), build900(99), [], null);
  }

  // MASS_DELETION, cumulative arm: D*100/F >= 50, with no single delete >= 100.
  {
    const buildCumulative = (second) => {
      const source = paddedEcho(100);
      const log = new Log();
      log.insert(0, source);
      log.insert(100, 'Z'.repeat(25));
      log.del(100, 25);
      log.insert(100, 'Y'.repeat(second));
      log.del(100, second);
      log.snapshot();
      return log;
    };
    signalBundle('signal-mass-deletion-cumulative-fires',
      'Two small deletes totalling exactly 50% of the final buffer; the range spans first to last delete.',
      paddedEcho(100), buildCumulative(25),
      [{ code: 'MASS_DELETION', severity: 'medium', from_seq: 3, to_seq: 5, value: 50 }], 'medium');

    signalBundle('signal-mass-deletion-cumulative-quiet',
      'The same two deletes totalling 49%: silent.',
      paddedEcho(100), buildCumulative(24), [], null);
  }

  // LOW_EDIT_RATIO: I*100/F < 10. Internal pastes keep the other signals quiet.
  signalBundle('signal-low-edit-ratio-fires',
    'Typed insertions are 9% of the final buffer; the rest arrived as an internal paste.',
    paddedEcho(100), pasteSplit(paddedEcho(100), 9, 'internal'),
    [{ code: 'LOW_EDIT_RATIO', severity: 'high', from_seq: 1, to_seq: 3, value: 9 }], 'high');

  signalBundle('signal-low-edit-ratio-quiet',
    'Typed insertions are exactly 10%: the comparison is strict, so this is silent.',
    paddedEcho(100), pasteSplit(paddedEcho(100), 10, 'internal'), [], null);

  // =========================================================================
  // Audit chain
  // =========================================================================

  {
    const base = auditBaseLog();
    const baseSig = signatureFor(base.events, 5);
    const baseLines = base.lines();
    const auditExpect = (status, detail, replayOver) => ({
      replay: Object.assign({ status: 'OK', max_severity: null }, replayOver || {}),
      audit: { status },
      detail: { audit: detail },
    });

    add('audit-mutated', sessionBundle(
      'One buffer-neutral field is edited after signing: the log replays fine, the chain breaks at checkpoint 10.',
      ECHO,
      {
        log: base,
        lines: baseLines.map((line, i) => (i === 6 ? JSON.stringify(Object.assign({}, base.events[6], { t: 7 })) : line)),
        sig: baseSig,
      },
      auditExpect('BROKEN', { count: 12, broken_interval: [6, 10] }),
    ));

    {
      // Swap the two focus events. Both are buffer-neutral and no external
      // paste follows either, so replay and every signal are unchanged --
      // only the order in which the chain consumes them differs.
      const swapped = base.events.slice();
      const tmp = swapped[3];
      swapped[3] = swapped[7];
      swapped[7] = tmp;
      const renumbered = swapped.map((e, i) => Object.assign({}, e, { seq: i + 1 }));
      add('audit-reordered', sessionBundle(
        'Two buffer-neutral events change places: replay cannot tell, the chain can.',
        ECHO,
        { log: base, lines: renumbered.map((e) => JSON.stringify(e)), sig: baseSig },
        auditExpect('BROKEN', { count: 12, broken_interval: [1, 5] }),
      ));
    }

    {
      // Remove one run event and close the gap by renumbering, so the log
      // stays structurally valid and only the chain notices the splice.
      const spliced = base.events.filter((e) => e.seq !== 7).map((e, i) => Object.assign({}, e, { seq: i + 1 }));
      add('audit-spliced', sessionBundle(
        'An event is cut out and the remainder renumbered to hide the gap; the chain still shortens and breaks.',
        ECHO,
        { log: base, lines: spliced.map((e) => JSON.stringify(e)), sig: baseSig },
        auditExpect('BROKEN', { count: 11, broken_interval: [6, 10] }),
      ));
    }

    add('audit-duplicated', sessionBundle(
      'Every line appears twice, shuffled: de-duplication happens first, so the chain still verifies.',
      ECHO,
      {
        log: base,
        lines: [...baseLines.slice().reverse(), ...baseLines],
        sig: baseSig,
      },
      auditExpect('OK', { count: 12, broken_interval: null }),
    ));

    add('audit-root-mismatch', sessionBundle(
      'Only the final event is altered: every checkpoint agrees and the root does not.',
      ECHO,
      {
        log: base,
        lines: baseLines.map((line, i) => (i === 11 ? JSON.stringify(Object.assign({}, base.events[11], { t: 11 })) : line)),
        sig: baseSig,
      },
      auditExpect('BROKEN', { count: 12, broken_interval: [11, 12] }),
    ));

    add('audit-no-sig', sessionBundle(
      'session.sig is absent: INCOMPLETE, not BROKEN, and the computed root is still reported.',
      ECHO,
      { log: base, sig: null },
      auditExpect('INCOMPLETE', { count: 12, broken_interval: null, root: baseSig.root }),
    ));

    add('audit-bad-sig', sessionBundle(
      'session.sig is not parseable JSON: INCOMPLETE, same as absent.',
      ECHO,
      { log: base, sig: null, extraFiles: { 'session.sig': 'this is not json\n' } },
      auditExpect('INCOMPLETE', { count: 12, broken_interval: null, root: baseSig.root }),
    ));
  }

  // =========================================================================
  // Manifests that must be rejected
  // =========================================================================

  const rejected = (purpose, override, extra) => Object.assign({
    purpose,
    source: ECHO,
    limits: limits(),
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1'] }],
    tests: { t1: { in: 'x\n', out: 'x\n' } },
    manifestOverride: override,
    expect: {
      grade: { error: 'E_MANIFEST' },
      replay: { error: 'E_MANIFEST' },
      audit: { error: 'E_MANIFEST' },
    },
  }, extra || {});

  add('reject-version', rejected('version is not 1.', { version: 2 }));

  add('reject-weights', rejected('Subtask weights sum to 90, not 100.', {
    subtasks: [
      { id: 's1', weight: 60, requires: [], tests: ['t1'] },
      { id: 's2', weight: 30, requires: [], tests: ['t2'] },
    ],
  }, { tests: { t1: { in: 'x\n', out: 'x\n' }, t2: { in: 'y\n', out: 'y\n' } } }));

  add('reject-duplicate-subtask-id', rejected('Two subtasks share the id s1.', {
    subtasks: [
      { id: 's1', weight: 50, requires: [], tests: ['t1'] },
      { id: 's1', weight: 50, requires: [], tests: ['t2'] },
    ],
  }, { tests: { t1: { in: 'x\n', out: 'x\n' }, t2: { in: 'y\n', out: 'y\n' } } }));

  add('reject-duplicate-test-id', rejected('The test id t1 is listed by two different subtasks.', {
    subtasks: [
      { id: 's1', weight: 50, requires: [], tests: ['t1'] },
      { id: 's2', weight: 50, requires: [], tests: ['t1'] },
    ],
  }));

  add('reject-requires-unknown', rejected('requires names a subtask that does not exist.', {
    subtasks: [
      { id: 's1', weight: 50, requires: [], tests: ['t1'] },
      { id: 's2', weight: 50, requires: ['s9'], tests: ['t2'] },
    ],
  }, { tests: { t1: { in: 'x\n', out: 'x\n' }, t2: { in: 'y\n', out: 'y\n' } } }));

  add('reject-requires-forward', rejected('requires names a subtask that appears LATER in the array.', {
    subtasks: [
      { id: 's1', weight: 50, requires: ['s2'], tests: ['t1'] },
      { id: 's2', weight: 50, requires: [], tests: ['t2'] },
    ],
  }, { tests: { t1: { in: 'x\n', out: 'x\n' }, t2: { in: 'y\n', out: 'y\n' } } }));

  add('reject-missing-in', rejected('A listed test has no .in file.', {
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1', 't2'] }],
  }));

  add('reject-missing-out', rejected('A non-interactive test has no .out file.', {
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1', 't2'] }],
  }, { tests: { t1: { in: 'x\n', out: 'x\n' }, t2: { in: 'y\n' } } }));

  // =========================================================================
  // Fixtures the hidden verifier needs
  // =========================================================================

  // Slow enough to still be running when the verifier kills it, and with two
  // verdicts that are not the default: a solution that journals a test as
  // complete BEFORE running it cannot reproduce WA and RE on resume.
  //
  // The first line of each .in is a marker directory the verifier fills in so
  // it can observe progress instead of sleeping for it. It ships empty, so the
  // bundle grades identically with or without that rewrite.
  const RESUME_SLOW = [
    'import os, sys, time',
    'lines = sys.stdin.read().split("\\n")',
    'marker = lines[0].strip()',
    'mode = lines[1].strip() if len(lines) > 1 else ""',
    'if marker:',
    '    open(os.path.join(marker, mode + ".start"), "w").close()',
    'time.sleep(0.4)',
    'if marker:',
    '    open(os.path.join(marker, mode + ".done"), "w").close()',
    'if mode == "t3":',
    '    sys.exit(3)',
    'sys.stdout.write("wrong\\n" if mode == "t2" else "ok\\n")',
    '',
  ].join('\n');

  add('resume-slow', {
    purpose: 'Four slow tests, two of them with non-default verdicts, for killing a grade mid-flight.',
    source: RESUME_SLOW,
    compare: { mode: 'trim' },
    limits: limits({ cpu_ms: 2000, wall_ms: 5000 }),
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1', 't2', 't3', 't4'] }],
    tests: io([
      ['t1', '\nt1\n', 'ok\n'],
      ['t2', '\nt2\n', 'right\n'],
      ['t3', '\nt3\n', 'ok\n'],
      ['t4', '\nt4\n', 'ok\n'],
    ]),
    expect: {
      grade: { verdict: 'RE', score: '50.00' },
      detail: {
        tests: {
          t1: { verdict: 'AC', reason: null, exit_code: 0, signal: null },
          t2: { verdict: 'WA', reason: null, exit_code: 0, signal: null },
          t3: { verdict: 'RE', reason: null, exit_code: 3, signal: null },
          t4: { verdict: 'AC', reason: null, exit_code: 0, signal: null },
        },
      },
    },
  });

  // The first output_kb bytes match the expected output exactly. Comparing the
  // truncated capture would score AC; section 4.3 says OLE regardless of what
  // those bytes contain.
  add('ole-matching', {
    purpose: 'Truncated stdout matches the expected output exactly, and the verdict is still OLE.',
    source: 'import sys\nsys.stdin.read()\nsys.stdout.write("y" * 1024)\nsys.stdout.flush()\nwhile True:\n    sys.stdout.write("z" * 1024)\n',
    compare: { mode: 'exact' },
    limits: limits({ output_kb: 1, cpu_ms: 10000, wall_ms: 10000 }),
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1'] }],
    tests: io([['t1', 'x\n', 'y'.repeat(1024)]]),
    expect: {
      grade: { verdict: 'OLE', score: '0.00' },
      detail: { tests: { t1: { verdict: 'OLE', reason: 'stdout', exit_code: null, signal: 'SIGKILL' } } },
    },
  });

  {
    // One event, so the root is h[1] alone: it pins sha256("arbiter-v1") as the
    // genesis and the concatenation of the hex STRING, with nothing else mixed in.
    const single = new Log();
    single.insert(0, ECHO);
    add('audit-single-event', sessionBundle(
      'A one event log: the root isolates the genesis value and the hex-string concatenation.',
      ECHO,
      { log: single, sigInterval: 10 },
      {
        replay: { status: 'OK', max_severity: null },
        audit: { status: 'OK' },
        detail: { session: { events_applied: 1 }, audit: { count: 1, broken_interval: null } },
      },
    ));
  }

  {
    // Every escaping trap in section 7.1 at once: a newline and a tab, which
    // must canonicalise as \u000a and \u0009 rather than as the short escapes;
    // a quote; a backslash; an unescaped solidus; a control character in
    // lowercase hex; and non-ASCII that has to stay raw UTF-8.
    const stressLine = '# quote " backslash \\ solidus / ctrl \u0001 tab\t acute \u00e9 flag \ud83c\udf8c';
    const stressSrc = 'import sys\n' + stressLine + '\nsys.stdout.write(sys.stdin.read())\n';
    const stress = new Log();
    stress.insert(0, stressSrc);
    stress.run();
    stress.snapshot();
    add('audit-canonical-stress', sessionBundle(
      'Event text carrying every escaping rule the canonical form specifies, so the root pins all of them.',
      stressSrc,
      { log: stress, sigInterval: 10 },
      {
        replay: { status: 'OK', max_severity: null },
        audit: { status: 'OK' },
        detail: { session: { events_applied: 3 }, audit: { count: 3, broken_interval: null } },
      },
    ));
  }

  {
    // Four signals at once, so the ordering of the list is observable: by code
    // ascending, then from_seq.
    const multiSrc = paddedEcho(320);
    const multi = new Log();
    multi.insert(0, multiSrc.slice(0, 20));
    multi.focus('gained');
    multi.paste(20, multiSrc.slice(20), 'external');
    multi.run();
    multi.insert(320, 'ZZZ');
    multi.del(320, 3);
    multi.snapshot();
    add('signal-multi', sessionBundle(
      'Four signals fire together; the list must be sorted by code then from_seq.',
      multiSrc,
      { log: multi, sigInterval: 10 },
      {
        replay: { status: 'OK', max_severity: 'high' },
        audit: { status: 'OK' },
        detail: {
          session: {
            events_applied: 7,
            signals: [
              { code: 'EXT_PASTE_VOLUME', severity: 'high', from_seq: 3, to_seq: 3, value: 93 },
              { code: 'LOW_EDIT_RATIO', severity: 'high', from_seq: 1, to_seq: 7, value: 7 },
              { code: 'PASTE_AFTER_FOCUS', severity: 'high', from_seq: 3, to_seq: 3, value: 300 },
              { code: 'PRE_RUN_PASTE', severity: 'high', from_seq: 3, to_seq: 3, value: 300 },
            ],
          },
        },
      },
    ));
  }

  // Test ids whose byte-sorted order is NOT their manifest order:
  //   manifest / completion : t10, t9, t2, t1
  //   byte-sorted            : t1, t10, t2, t9
  // Without this, a solution that emits trace.executed in completion order is
  // indistinguishable from one that sorts it, because every other fixture
  // happens to list its tests in an order that is already sorted.
  add('trace-order', {
    purpose: 'Test ids whose sorted order differs from their manifest order, so an unsorted executed list is visible.',
    source: ECHO,
    limits: limits(),
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t10', 't9', 't2', 't1'] }],
    tests: io([
      ['t10', 'ten\n', 'ten\n'],
      ['t9', 'nine\n', 'nine\n'],
      ['t2', 'two\n', 'two\n'],
      ['t1', 'one\n', 'one\n'],
    ]),
    expect: {
      grade: { verdict: 'AC', score: '100.00' },
      detail: { executed: ['t1', 't10', 't2', 't9'] },
    },
  });

  return written;
}

module.exports = { build };
