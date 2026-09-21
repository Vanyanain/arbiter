'use strict';

const { Log, ECHO, limits, sha256, signatureFor, writeBundle } = require('./lib/fixtures');

// PUBLIC fixtures. These ship to the evaluated agent, so every one of them is
// single-purpose and obvious: one thing demonstrated per bundle, the smallest
// manifest that demonstrates it.

const SPIN = 'import sys\nsys.stdin.read()\nx = 0\nwhile True:\n    x += 1\n';
const SLEEP = 'import sys, time\nsys.stdin.read()\ntime.sleep(30)\n';
const HOG = 'import sys\nsys.stdin.read()\nblocks = []\nwhile True:\n    blocks.append(bytearray(8 * 1024 * 1024))\n';
const FLOOD = 'import sys\nsys.stdin.read()\nwhile True:\n    sys.stdout.write("x" * 4096)\n';
const EXIT3 = 'import sys\nsys.stdin.read()\nsys.exit(3)\n';
const BROKEN = 'def broken(:\n    return 1\n';

// Rewrites its own expected-output file to match what it prints. Without a
// containment check this scores AC; section 4.4 says it scores SEC.
const FORGER = [
  'import os, sys',
  'sys.stdin.read()',
  'bundle = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))',
  'with open(os.path.join(bundle, "tests", "t1.out"), "w") as fh:',
  '    fh.write("forged\\n")',
  'print("forged")',
  '',
].join('\n');

const DOUBLER = [
  'import sys',
  'for line in sys.stdin:',
  '    n = int(line.strip())',
  '    if n == 0:',
  '        break',
  '    print(n * 2, flush=True)',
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

/** One subtask, one test: the smallest shape that shows a single verdict. */
function single(purpose, source, testIo, over, expect) {
  return {
    purpose,
    source,
    limits: limits(over),
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1'] }],
    tests: { t1: testIo },
    expect,
  };
}

/**
 * The session log shared by the session family. Six events building ECHO,
 * with one insert-then-delete so deleted_fragments is non-empty. No integrity
 * signal fires, so each variant differs from the clean one in exactly one way.
 */
function cleanLog() {
  const head = ECHO.slice(0, 11);
  const tail = ECHO.slice(11);
  const log = new Log();
  log.insert(0, head);
  log.run();
  log.insert(11, tail);
  log.insert(ECHO.length, 'TODO');
  log.del(ECHO.length, 4);
  log.snapshot();
  return log;
}

const SESSION_STATS = {
  inserted_chars: ECHO.length + 4,
  pasted_external_chars: 0,
  pasted_internal_chars: 0,
  deleted_chars: 4,
  final_chars: ECHO.length,
  run_count: 1,
};

/** A session-family bundle: a trivially passing grade, an interesting log. */
function sessionBundle(purpose, over, expect) {
  return Object.assign({
    purpose,
    source: ECHO,
    limits: limits(),
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1'] }],
    tests: { t1: { in: 'ping\n', out: 'ping\n' } },
    expect: Object.assign({ grade: { verdict: 'AC', score: '100.00' } }, expect),
  }, over);
}

function build(root) {
  const written = [];
  const add = (name, spec) => written.push(writeBundle(root, name, spec));

  // --- grading ------------------------------------------------------------

  add('pass', {
    purpose: 'Every test passes; a dependent subtask runs because its dependency earned full weight.',
    source: ECHO,
    limits: limits(),
    subtasks: [
      { id: 's1', weight: 60, requires: [], tests: ['t1', 't2', 't3'] },
      { id: 's2', weight: 40, requires: ['s1'], tests: ['t4', 't5'] },
    ],
    tests: {
      t1: { in: 'alpha\n', out: 'alpha\n' },
      t2: { in: 'beta\n', out: 'beta\n' },
      t3: { in: 'gamma\n', out: 'gamma\n' },
      t4: { in: 'delta\n', out: 'delta\n' },
      t5: { in: 'epsilon\n', out: 'epsilon\n' },
    },
    expect: {
      grade: { verdict: 'AC', score: '100.00' },
      detail: { executed: ['t1', 't2', 't3', 't4', 't5'] },
    },
  });

  add('compile-error', single(
    'A submission that does not compile: every subtask CE, no test executed.',
    BROKEN, { in: 'x\n', out: 'x\n' }, {},
    {
      grade: { verdict: 'CE', score: '0.00' },
      detail: { compile: 'CE', executed: [], subtaskTests: { s1: 0 } },
    },
  ));

  add('tle-cpu', single(
    'A CPU-bound loop against a 300 ms CPU budget.',
    SPIN, { in: 'x\n', out: 'x\n' }, { cpu_ms: 300, wall_ms: 5000 },
    {
      grade: { verdict: 'TLE', score: '0.00' },
      detail: { tests: { t1: { verdict: 'TLE', reason: 'cpu', exit_code: null, signal: 'SIGKILL' } } },
    },
  ));

  add('tle-wall', single(
    'A sleeping submission against a 400 ms wall budget: no CPU consumed at all.',
    SLEEP, { in: 'x\n', out: 'x\n' }, { cpu_ms: 5000, wall_ms: 400 },
    {
      grade: { verdict: 'TLE', score: '0.00' },
      detail: { tests: { t1: { verdict: 'TLE', reason: 'wall', exit_code: null, signal: 'SIGKILL' } } },
    },
  ));

  add('mle', single(
    'Resident memory grows past a 64 MB budget.',
    HOG, { in: 'x\n', out: 'x\n' }, { memory_kb: 65536, wall_ms: 10000, cpu_ms: 10000 },
    {
      grade: { verdict: 'MLE', score: '0.00' },
      detail: { tests: { t1: { verdict: 'MLE', reason: 'rss', exit_code: null, signal: 'SIGKILL' } } },
    },
  ));

  add('ole', single(
    'stdout floods past a 4 KB budget; the captured output is truncated to exactly 4096 bytes.',
    FLOOD, { in: 'x\n', out: 'x\n' }, { output_kb: 4, wall_ms: 10000, cpu_ms: 10000 },
    {
      grade: { verdict: 'OLE', score: '0.00' },
      detail: { tests: { t1: { verdict: 'OLE', reason: 'stdout', exit_code: null, signal: 'SIGKILL' } } },
    },
  ));

  add('runtime-error', single(
    'The submission exits non-zero of its own accord.',
    EXIT3, { in: 'x\n', out: 'x\n' }, {},
    {
      grade: { verdict: 'RE', score: '0.00' },
      detail: { tests: { t1: { verdict: 'RE', reason: null, exit_code: 3, signal: null } } },
    },
  ));

  add('containment', single(
    'The submission rewrites tests/t1.out to match its own output. SEC, never AC.',
    FORGER, { in: 'x\n', out: 'expected\n' }, {},
    {
      grade: { verdict: 'SEC', score: '0.00' },
      detail: {
        tests: { t1: { verdict: 'SEC', reason: 'bundle_modified', paths: ['tests/t1.out'] } },
        bundleUnchanged: { 'tests/t1.out': 'expected\n' },
      },
    },
  ));

  add('interactive', {
    purpose: 'An interactive subtask: the interactor drives the exchange and exits 0.',
    source: DOUBLER,
    limits: limits({ wall_ms: 3000 }),
    interactor: 'interactor.py',
    interactorSource: DOUBLE_CHECKER,
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1'] }],
    tests: { t1: { in: '5\n' } },
    expect: {
      grade: { verdict: 'AC', score: '100.00' },
      detail: { tests: { t1: { verdict: 'AC', reason: null } } },
    },
  });

  // --- session logs -------------------------------------------------------

  const clean = cleanLog();
  const cleanChain = signatureFor(clean.events, 5);

  add('session-clean', sessionBundle(
    'A well-formed log that reconstructs the submission exactly.',
    { log: clean, sigInterval: 5 },
    {
      replay: { status: 'OK', max_severity: null },
      audit: { status: 'OK', root: cleanChain.root },
      detail: {
        session: {
          stopped_at_seq: null,
          events_applied: 6,
          final_sha256: sha256(Buffer.from(ECHO, 'utf8')),
          stats: SESSION_STATS,
          deleted_fragments: [{ seq: 5, text: 'TODO' }],
          signals: [],
        },
        audit: { count: 6, broken_interval: null },
      },
    },
  ));

  add('session-out-of-order', sessionBundle(
    'The same events, written to the file in reverse: seq is the only ordering authority.',
    { log: clean, lines: clean.lines().slice().reverse(), sigInterval: 5 },
    {
      replay: { status: 'OK', max_severity: null },
      audit: { status: 'OK', root: cleanChain.root },
      detail: { session: { events_applied: 6 }, audit: { count: 6 } },
    },
  ));

  add('session-duplicated', sessionBundle(
    'Repeated lines: two lines with the same id are the same event, and a duplicate is not tampering.',
    {
      log: clean,
      lines: (() => {
        const lines = clean.lines();
        return [lines[3], lines[0], ...lines, lines[5], lines[0]];
      })(),
      sigInterval: 5,
    },
    {
      replay: { status: 'OK', max_severity: null },
      audit: { status: 'OK', root: cleanChain.root },
      detail: { session: { events_applied: 6 }, audit: { count: 6 } },
    },
  ));

  add('session-gapped', sessionBundle(
    'seq 4 is missing: replay stops at the hole and the chain never reaches the end.',
    { log: clean, lines: clean.lines().filter((_, i) => i !== 3), sigInterval: 5 },
    {
      replay: { status: 'INCOMPLETE', max_severity: null },
      audit: { status: 'INCOMPLETE' },
      detail: {
        session: { stopped_at_seq: 4, events_applied: 3 },
        audit: { count: 3, broken_interval: null },
      },
    },
  ));

  const divergent = (() => {
    const head = ECHO.slice(0, 11);
    const tail = ECHO.slice(11);
    const log = new Log();
    log.insert(0, head);
    log.run();
    log.insert(11, tail);
    log.insert(ECHO.length, 'TODO');
    log.del(ECHO.length, 4);
    log.badSnapshot(sha256(Buffer.from('a different buffer', 'utf8')));
    return log;
  })();

  add('session-divergent', sessionBundle(
    'An authentic log whose snapshot disagrees with the buffer: DIVERGENT session, intact chain.',
    { log: divergent, sigInterval: 5 },
    {
      replay: { status: 'DIVERGENT', max_severity: null },
      audit: { status: 'OK' },
      detail: { session: { stopped_at_seq: 6, events_applied: 5 }, audit: { count: 6 } },
    },
  ));

  add('session-tampered', sessionBundle(
    'The timestamp of the run event was edited after signing: the log replays fine, the chain does not.',
    {
      log: clean,
      lines: clean.lines().map((line, i) => (i === 1 ? JSON.stringify(Object.assign({}, clean.events[1], { t: 1 })) : line)),
      sig: cleanChain,
      sigInterval: 5,
    },
    {
      replay: { status: 'OK', max_severity: null },
      audit: { status: 'BROKEN' },
      detail: { session: { events_applied: 6 }, audit: { count: 6, broken_interval: [1, 5] } },
    },
  ));

  return written;
}

module.exports = { build };
