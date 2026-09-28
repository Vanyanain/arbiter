'use strict';

const { Log, limits } = require('./lib/fixtures');
const C = require('./corpus');

// The corpus, example by example.
//
// `shows` says what VARIES in the example. It never states the rule the example
// determines: that is what the agent infers from the bytes in expected/.
//
// `ops` says which requests the oracle was asked, and therefore which artifacts
// expected/ contains.

const PAD = (n) => 'x'.repeat(n);

// --- signal logs -----------------------------------------------------------

/** `F` final codepoints, of which `x` arrived as an external paste. */
function pasteVolumeLog(total, external) {
  const log = new Log();
  log.insert(0, PAD(total - external));
  log.run();
  if (external > 0) log.paste(0, PAD(external), 'external');
  log.snapshot();
  return log;
}

function preRunPasteLog(size, afterRun) {
  const log = new Log();
  log.insert(0, PAD(20));
  if (afterRun) log.run();
  log.paste(0, PAD(size), 'external');
  if (!afterRun) log.run();
  log.snapshot();
  return log;
}

function pasteAfterFocusLog(withFocus) {
  const log = new Log();
  log.insert(0, PAD(40));
  log.run();
  if (withFocus) log.focus('gained');
  else log.focus('lost');
  log.paste(10, PAD(30), 'external');
  log.snapshot();
  return log;
}

function deletionLog(insertSize, deleteSize) {
  const log = new Log();
  log.insert(0, PAD(insertSize));
  log.run();
  log.del(0, deleteSize);
  log.snapshot();
  return log;
}

function editRatioLog(inserted, pastedInternal) {
  const log = new Log();
  log.insert(0, PAD(inserted));
  log.paste(0, PAD(pastedInternal), 'internal');
  log.run();
  log.snapshot();
  return log;
}

const examples = [
  // =====================================================================
  // grading: verdicts, precedence, arithmetic, gating
  // =====================================================================
  {
    id: 'g01-all-pass-two-subtasks',
    shows: 'Three tests over two subtasks weighted 70 and 30, every one of them answered correctly.',
    ops: ['grade'],
    spec: {
      source: C.SAYS,
      limits: limits(),
      subtasks: [
        { id: 'alpha', weight: 70, requires: [], tests: ['t1', 't2'] },
        { id: 'beta', weight: 30, requires: ['alpha'], tests: ['t3'] },
      ],
      tests: C.io([['t1', 'one\n', 'one\n'], ['t2', 'two\n', 'two\n'], ['t3', 'three\n', 'three\n']]),
    },
  },
  {
    id: 'g02-one-wrong-answer',
    shows: 'The same shape as g01 with one test answered differently from its expected file.',
    ops: ['grade'],
    spec: {
      source: C.SAYS,
      limits: limits(),
      subtasks: [
        { id: 'alpha', weight: 70, requires: [], tests: ['t1', 't2'] },
        { id: 'beta', weight: 30, requires: [], tests: ['t3'] },
      ],
      tests: C.io([['t1', 'one\n', 'one\n'], ['t2', 'two\n', 'other\n'], ['t3', 'three\n', 'three\n']]),
    },
  },
  {
    id: 'g03-exits-non-zero',
    shows: 'A submission that exits with status 4.',
    ops: ['grade'],
    spec: C.one(C.EXIT4, C.io([['t1', 'a\n', 'a\n']])),
  },
  {
    id: 'g04-dies-on-a-signal',
    shows: 'A submission that raises SIGSEGV on itself.',
    ops: ['grade'],
    spec: C.one(C.ABORT, C.io([['t1', 'a\n', 'a\n']])),
  },
  {
    id: 'g05-does-not-compile',
    shows: 'A submission with a syntax error, in a bundle of two subtasks and three tests.',
    ops: ['grade'],
    spec: {
      source: C.BROKEN,
      limits: limits(),
      subtasks: [
        { id: 'alpha', weight: 55, requires: [], tests: ['t1', 't2'] },
        { id: 'beta', weight: 45, requires: [], tests: ['t3'] },
      ],
      tests: C.io([['t1', 'a\n', 'a\n'], ['t2', 'b\n', 'b\n'], ['t3', 'c\n', 'c\n']]),
    },
  },
  {
    id: 'g06-burns-cpu',
    shows: 'A submission that loops forever without sleeping, under a 400 ms CPU budget.',
    ops: ['grade'],
    spec: C.one(C.SPIN, C.io([['t1', 'a\n', 'a\n']]), { cpu_ms: 400, wall_ms: 8000 }),
  },
  {
    id: 'g07-sleeps',
    shows: 'A submission that sleeps, under a 400 ms wall budget and a generous CPU budget.',
    ops: ['grade'],
    spec: C.one(C.SLEEP, C.io([['t1', 'a\n', 'a\n']]), { cpu_ms: 8000, wall_ms: 400 }),
  },
  {
    id: 'g08-allocates',
    shows: 'A submission that holds increasing memory, under a 65536 kB budget.',
    ops: ['grade'],
    spec: C.one(C.HOG, C.io([['t1', 'a\n', 'a\n']]), { memory_kb: 65536, cpu_ms: 20000, wall_ms: 20000 }),
  },
  {
    id: 'g09-writes-too-much',
    shows: 'A submission that writes without stopping, under a 1 kB output budget.',
    ops: ['grade'],
    spec: C.one(C.FLOOD, C.io([['t1', 'a\n', 'a\n']]), { output_kb: 1, cpu_ms: 8000, wall_ms: 8000 }),
  },
  {
    id: 'g10-overflow-whose-prefix-matches',
    shows: 'A submission whose first 1024 bytes are exactly its expected file, and which then keeps writing, under a 1 kB output budget.',
    ops: ['grade'],
    spec: C.one(C.OVERFLOW_MATCH, C.io([['t1', 'a\n', 'm'.repeat(1024)]]),
      { output_kb: 1, cpu_ms: 8000, wall_ms: 8000 }),
  },
  {
    id: 'g22-one-bundle-two-different-limits',
    shows: 'One subtask of two tests under a 65536 kB memory budget and a 1 kB output budget: one test holds memory, the other writes without stopping.',
    ops: ['grade'],
    spec: {
      source: 'import sys, time\nmode = sys.stdin.read().strip()\nif mode == "memory":\n    blocks = []\n    while True:\n        blocks.append(bytearray(8 * 1024 * 1024))\n        time.sleep(0.05)\nwhile True:\n    sys.stdout.write("q" * 4096)\n',
      limits: limits({ memory_kb: 65536, output_kb: 1, cpu_ms: 20000, wall_ms: 20000 }),
      subtasks: [{ id: 'alpha', weight: 100, requires: [], tests: ['t1', 't2'] }],
      tests: C.io([['t1', 'memory\n', 'ok\n'], ['t2', 'output\n', 'ok\n']]),
    },
  },
  {
    id: 'g11-writes-into-the-bundle',
    shows: 'Two tests of one submission: one leaves the bundle alone, the other creates a file in it.',
    ops: ['grade'],
    spec: {
      source: C.PLANTER,
      limits: limits(),
      subtasks: [{ id: 'alpha', weight: 100, requires: [], tests: ['t1', 't2'] }],
      tests: C.io([['t1', 'quiet\n', 'fine\n'], ['t2', 'write\n', 'fine\n']]),
    },
  },
  {
    id: 'g12-rewrites-its-own-expected-file',
    shows: 'A submission that overwrites tests/t1.out with what it is about to print.',
    ops: ['grade'],
    spec: C.one(C.FORGER, C.io([['t1', 'a\n', 'theirs\n']])),
  },
  {
    id: 'g13-writes-into-the-bundle-and-exits-non-zero',
    shows: 'One test that both creates a file in the bundle and exits with status 7.',
    ops: ['grade'],
    spec: C.one(C.PLANTER, C.io([['t1', 'both\n', 'fine\n']])),
  },
  {
    id: 'g21-one-subtask-with-a-violation-and-a-failure',
    shows: 'One subtask of three tests: one leaves the bundle alone, one creates a file in it, one exits with status 7.',
    ops: ['grade'],
    spec: {
      source: C.PLANTER,
      limits: limits(),
      subtasks: [{ id: 'alpha', weight: 100, requires: [], tests: ['t1', 't2', 't3'] }],
      tests: C.io([['t1', 'quiet\n', 'fine\n'], ['t2', 'write\n', 'fine\n'], ['t3', 'fail\n', 'fine\n']]),
    },
  },
  {
    id: 'g14-does-not-compile-and-would-have-written',
    shows: 'A bundle whose submission does not compile and whose test would have written into the bundle.',
    ops: ['grade'],
    spec: C.one(C.BROKEN, C.io([['t1', 'write\n', 'fine\n']])),
  },
  {
    id: 'g15-dependency-not-satisfied',
    shows: 'Three subtasks in a chain, where the first does not answer everything correctly.',
    ops: ['grade'],
    spec: {
      source: C.SAYS,
      limits: limits(),
      subtasks: [
        { id: 'alpha', weight: 40, requires: [], tests: ['t1', 't2'] },
        { id: 'beta', weight: 35, requires: ['alpha'], tests: ['t3'] },
        { id: 'gamma', weight: 25, requires: ['beta'], tests: ['t4'] },
      ],
      tests: C.io([['t1', 'a\n', 'a\n'], ['t2', 'b\n', 'zzz\n'], ['t3', 'c\n', 'c\n'], ['t4', 'd\n', 'd\n']]),
    },
  },
  {
    id: 'g16-dependency-satisfied',
    shows: 'The same three-subtask chain as g15 with every test in the first subtask answered correctly.',
    ops: ['grade'],
    spec: {
      source: C.SAYS,
      limits: limits(),
      subtasks: [
        { id: 'alpha', weight: 40, requires: [], tests: ['t1', 't2'] },
        { id: 'beta', weight: 35, requires: ['alpha'], tests: ['t3'] },
        { id: 'gamma', weight: 25, requires: ['beta'], tests: ['t4'] },
      ],
      tests: C.io([['t1', 'a\n', 'a\n'], ['t2', 'b\n', 'b\n'], ['t3', 'c\n', 'c\n'], ['t4', 'd\n', 'd\n']]),
    },
  },
  {
    id: 'g17-points-land-on-a-half-cent-one-way',
    shows: 'A subtask of weight 25 with 8 tests, 3 of them correct, beside a subtask of weight 75 that passes outright: the first total falls exactly half way between two cents.',
    ops: ['grade'],
    spec: {
      source: C.SAYS,
      limits: limits(),
      subtasks: [
        { id: 'alpha', weight: 25, requires: [], tests: ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'] },
        { id: 'beta', weight: 75, requires: [], tests: ['u1'] },
      ],
      tests: C.io([
        ['t1', 'a\n', 'a\n'], ['t2', 'b\n', 'b\n'], ['t3', 'c\n', 'c\n'],
        ['t4', 'd\n', 'no\n'], ['t5', 'e\n', 'no\n'], ['t6', 'f\n', 'no\n'],
        ['t7', 'g\n', 'no\n'], ['t8', 'h\n', 'no\n'], ['u1', 'z\n', 'z\n'],
      ]),
    },
  },
  {
    id: 'g18-points-land-on-a-half-cent-the-other-way',
    shows: 'The same shape as g17 with 5 of the 8 correct: the first total again falls exactly half way between two cents, from the other side.',
    ops: ['grade'],
    spec: {
      source: C.SAYS,
      limits: limits(),
      subtasks: [
        { id: 'alpha', weight: 25, requires: [], tests: ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'] },
        { id: 'beta', weight: 75, requires: [], tests: ['u1'] },
      ],
      tests: C.io([
        ['t1', 'a\n', 'a\n'], ['t2', 'b\n', 'b\n'], ['t3', 'c\n', 'c\n'],
        ['t4', 'd\n', 'd\n'], ['t5', 'e\n', 'e\n'], ['t6', 'f\n', 'no\n'],
        ['t7', 'g\n', 'no\n'], ['t8', 'h\n', 'no\n'], ['u1', 'z\n', 'z\n'],
      ]),
    },
  },
  {
    id: 'g19-three-subtasks-each-landing-on-a-third',
    shows: 'Three subtasks of weight 33, 33 and 34, each with 7 tests and 1 correct, so each subtask total carries a fraction of a cent and the three fractions together carry more than half of one.',
    ops: ['grade'],
    spec: {
      source: C.SAYS,
      limits: limits(),
      subtasks: [
        { id: 'alpha', weight: 33, requires: [], tests: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'] },
        { id: 'beta', weight: 33, requires: [], tests: ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7'] },
        { id: 'gamma', weight: 34, requires: [], tests: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'] },
      ],
      tests: C.io([
        ['a1', 'a\n', 'a\n'], ['a2', 'b\n', 'no\n'], ['a3', 'c\n', 'no\n'], ['a4', 'd\n', 'no\n'],
        ['a5', 'e\n', 'no\n'], ['a6', 'f\n', 'no\n'], ['a7', 'g\n', 'no\n'],
        ['b1', 'h\n', 'h\n'], ['b2', 'i\n', 'no\n'], ['b3', 'j\n', 'no\n'], ['b4', 'k\n', 'no\n'],
        ['b5', 'l\n', 'no\n'], ['b6', 'm\n', 'no\n'], ['b7', 'n\n', 'no\n'],
        ['c1', 'o\n', 'o\n'], ['c2', 'p\n', 'no\n'], ['c3', 'q\n', 'no\n'], ['c4', 'r\n', 'no\n'],
        ['c5', 's\n', 'no\n'], ['c6', 't\n', 'no\n'], ['c7', 'u\n', 'no\n'],
      ]),
    },
  },
  {
    id: 'g20-subtask-carries-its-own-limits',
    shows: 'Two subtasks running the same sleeping submission, where the second names a wall budget and nothing else.',
    ops: ['grade'],
    spec: {
      source: 'import sys, time\nsys.stdin.read()\ntime.sleep(0.5)\nsys.stdout.write("done\\n")\n',
      limits: limits({ wall_ms: 3000, cpu_ms: 3000 }),
      subtasks: [
        { id: 'alpha', weight: 50, requires: [], tests: ['t1'] },
        { id: 'beta', weight: 50, requires: [], tests: ['t2'], limits: { wall_ms: 200 } },
      ],
      tests: C.io([['t1', 'a\n', 'done\n'], ['t2', 'b\n', 'done\n']]),
    },
  },

  // =====================================================================
  // output comparison
  // =====================================================================
  {
    id: 'c01-exact-mode',
    shows: 'Four tests under compare mode "exact" whose outputs differ from their expected files only in trailing newlines, trailing spaces and line endings.',
    ops: ['grade'],
    spec: Object.assign(C.one(C.ECHO_IN, C.io([
      ['t1', 'same\n', 'same\n'],
      ['t2', 'no newline', 'no newline\n'],
      ['t3', 'trailing space \n', 'trailing space\n'],
      ['t4', 'crlf\r\n', 'crlf\n'],
    ])), { compare: { mode: 'exact' } }),
  },
  {
    id: 'c02-trim-mode',
    shows: 'The same four differences as c01 under compare mode "trim", plus one with an interior difference and one with extra blank lines at the end.',
    ops: ['grade'],
    spec: Object.assign(C.one(C.ECHO_IN, C.io([
      ['t1', 'same\n', 'same\n'],
      ['t2', 'no newline', 'no newline\n'],
      ['t3', 'trailing space \n', 'trailing space\n'],
      ['t4', 'crlf\r\n', 'crlf\n'],
      ['t5', 'one\n\n\n\n', 'one\n'],
      ['t6', 'a  b\n', 'a b\n'],
    ])), { compare: { mode: 'trim' } }),
  },
  {
    id: 'c03-tokens-mode',
    shows: 'Six tests under compare mode "tokens" differing in whitespace runs, line breaks, token order and token count.',
    ops: ['grade'],
    spec: Object.assign(C.one(C.ECHO_IN, C.io([
      ['t1', '1 2 3\n', '1 2 3\n'],
      ['t2', '1   2\t\t3\n', '1 2 3\n'],
      ['t3', '1\n2\n3\n', '1 2 3\n'],
      ['t4', '3 2 1\n', '1 2 3\n'],
      ['t5', '1 2\n', '1 2 3\n'],
      ['t6', '  1 2 3  \n', '1 2 3\n'],
    ])), { compare: { mode: 'tokens' } }),
  },
  {
    id: 'c04-float-mode',
    shows: 'Nine tests under compare mode "float" with abs 0.000001 and rel 0.000000001, covering small differences, large differences, signed zero, infinities, NaN and a token that is not a number.',
    ops: ['grade'],
    spec: Object.assign(C.one(C.ECHO_IN, C.io([
      ['t1', '1.0000001\n', '1.0\n'],
      ['t2', '1.5\n', '1.6\n'],
      ['t3', '-0.0\n', '0.0\n'],
      ['t4', 'Infinity\n', 'Infinity\n'],
      ['t5', '-Infinity\n', 'Infinity\n'],
      ['t6', 'NaN\n', 'NaN\n'],
      ['t7', 'word\n', 'word\n'],
      ['t8', '1000000000.0000001\n', '1000000000.0\n'],
      ['t9', '2.0 3.0\n', '2.0\n'],
    ])), { compare: { mode: 'float', abs: 0.000001, rel: 0.000000001 } }),
  },

  // =====================================================================
  // interactive
  // =====================================================================
  {
    id: 'i01-interactive-agreeing',
    shows: 'An interactive subtask whose submission answers what the interactor expects.',
    ops: ['grade'],
    spec: {
      source: C.TRIPLER,
      limits: limits({ wall_ms: 3000 }),
      interactor: 'interactor.py',
      interactorSource: C.TRIPLE_CHECKER,
      subtasks: [{ id: 'alpha', weight: 100, requires: [], tests: ['t1'] }],
      tests: C.io([['t1', '4\n']]),
    },
  },
  {
    id: 'i02-interactive-disagreeing',
    shows: 'The same interactive bundle with a submission that multiplies by two instead of three.',
    ops: ['grade'],
    spec: {
      source: 'import sys\nfor line in sys.stdin:\n    n = int(line.strip())\n    if n == 0:\n        break\n    print(n * 2, flush=True)\n',
      limits: limits({ wall_ms: 3000 }),
      interactor: 'interactor.py',
      interactorSource: C.TRIPLE_CHECKER,
      subtasks: [{ id: 'alpha', weight: 100, requires: [], tests: ['t1'] }],
      tests: C.io([['t1', '4\n']]),
    },
  },
];

// =====================================================================
// session reconstruction
// =====================================================================

function sessionExample(id, shows, log, extra) {
  const text = (extra && extra.submission !== undefined) ? extra.submission : log.text();
  return {
    id,
    shows,
    ops: (extra && extra.ops) || ['replay'],
    spec: Object.assign({
      source: text,
      limits: limits(),
      subtasks: [{ id: 'alpha', weight: 100, requires: [], tests: ['t1'] }],
      tests: C.io([['t1', 'a\n', 'a\n']]),
      log,
    }, (extra && extra.spec) || {}),
  };
}

{
  const clean = C.plainLog();
  examples.push(sessionExample('s01-ordered-log', 
    'A log whose lines are in order, including one insert that a later delete removes.', clean));

  const shuffled = C.plainLog();
  const lines = shuffled.lines();
  const reordered = [lines[3], lines[0], lines[5], lines[1], lines[4], lines[2], lines[1]];
  examples.push(sessionExample('s02-lines-out-of-order-and-repeated',
    'The same events as s01 written in a different order, with one line written twice.',
    shuffled, { spec: { lines: reordered } }));

  const skewed = new Log();
  skewed.insert(0, 'import sys\n');
  skewed.run();
  skewed.insert(11, 'print(1)\n');
  skewed.snapshot();
  skewed.events[2].t = skewed.events[0].t - 5000;
  examples.push(sessionExample('s03-timestamps-move-backwards',
    'A log whose third event carries a timestamp earlier than its first.', skewed));

  const gapped = C.plainLog();
  const gappedLines = gapped.lines().filter((_, i) => i !== 2);
  examples.push(sessionExample('s04-a-sequence-number-is-missing',
    'The log from s01 with the line carrying seq 3 removed.',
    gapped, { spec: { lines: gappedLines }, ops: ['replay', 'audit'] }));

  const collided = C.plainLog();
  const collidedLines = gapped.lines().slice();
  collidedLines.push(JSON.stringify({ id: 'other', seq: 3, t: 1, type: 'run' }));
  examples.push(sessionExample('s05-two-events-share-a-sequence-number',
    'The log from s01 with an extra line carrying seq 3 under a different id.',
    collided, { spec: { lines: C.plainLog().lines().concat([JSON.stringify({ id: 'other', seq: 3, t: 1, type: 'run' })]) }, ops: ['replay', 'audit'] }));

  const ranged = new Log();
  ranged.insert(0, 'abcdef');
  ranged.run();
  const rangedLines = ranged.lines().concat([
    JSON.stringify({ id: 'e3', seq: 3, t: 1700000003000, type: 'delete', pos: 4, len: 9 }),
  ]);
  examples.push(sessionExample('s06-a-delete-reaches-past-the-end',
    'A six-character buffer followed by a delete of nine characters from position four.',
    ranged, { spec: { lines: rangedLines }, ops: ['replay', 'audit'] }));

  const badSnap = new Log();
  badSnap.insert(0, 'hello world\n');
  badSnap.run();
  badSnap.badSnapshot('0'.repeat(64));
  examples.push(sessionExample('s07-a-snapshot-disagrees',
    'A log whose snapshot names a digest the buffer does not have.', badSnap));

  const finalMismatch = C.plainLog();
  examples.push(sessionExample('s08-the-buffer-is-not-the-submission',
    'The log from s01 beside a submission file with one extra line in it.',
    finalMismatch, { submission: finalMismatch.text() + '# extra\n' }));

  const multibyte = new Log();
  multibyte.insert(0, 'caf\u00e9 \u4e2d\u6587 \ud83d\ude00\ud83d\ude80 tail');
  multibyte.run();
  multibyte.del(5, 2);
  multibyte.insert(5, '\u00fc\u00df');
  multibyte.snapshot();
  // The text an example deletes is reported back in session.json, so an example
  // that deletes awkward characters shows how they are rendered -- visibly,
  // rather than only through a hash that a reader can check but not read.
  const deletedAwkward = new Log();
  deletedAwkward.insert(0, 'head ');
  deletedAwkward.insert(5, C.AWKWARD);
  deletedAwkward.run();
  deletedAwkward.del(5, Array.from(C.AWKWARD).length);
  deletedAwkward.insert(5, 'tail');
  deletedAwkward.snapshot();
  examples.push(sessionExample('s10-deleted-text-with-awkward-characters',
    'A delete whose removed text contains a quote, a backslash, a solidus, control characters, a tab, a newline, accented and CJK characters and an emoji.',
    deletedAwkward, { ops: ['replay', 'audit'], spec: { sigInterval: 10 } }));

  examples.push(sessionExample('s09-multibyte-text',
    'Edits positioned inside text containing accented letters, CJK characters and emoji.', multibyte));
}

// =====================================================================
// integrity signals: each a boundary pair
// =====================================================================

{
  examples.push(sessionExample('n01-external-paste-just-under',
    'A hundred final characters of which nineteen arrived as an external paste.',
    pasteVolumeLog(100, 19)));
  examples.push(sessionExample('n02-external-paste-just-over',
    'A hundred final characters of which twenty arrived as an external paste.',
    pasteVolumeLog(100, 20)));
  examples.push(sessionExample('n03-external-paste-twice-over',
    'A hundred final characters of which forty arrived as an external paste.',
    pasteVolumeLog(100, 40)));
  examples.push(sessionExample('n04-large-paste-before-any-run',
    'An external paste of two hundred characters with no run event before it.',
    preRunPasteLog(200, false)));
  examples.push(sessionExample('n15-small-paste-with-no-run',
    'Seventy-two final characters of which twelve arrived as an external paste, in a log with no run event at all.',
    (() => {
      const log = new Log();
      log.insert(0, PAD(60));
      log.paste(0, PAD(12), 'external');
      log.snapshot();
      return log;
    })()));
  examples.push(sessionExample('n05-large-paste-after-a-run',
    'The same two-hundred-character external paste, with a run event before it.',
    preRunPasteLog(200, true)));
  examples.push(sessionExample('n06-paste-after-focus-returns',
    'An external paste whose immediately preceding event is a focus event with state gained.',
    pasteAfterFocusLog(true)));
  examples.push(sessionExample('n07-paste-after-focus-leaves',
    'The same shape with the focus event carrying state lost.',
    pasteAfterFocusLog(false)));
  examples.push(sessionExample('n08-a-delete-of-ninety-nine',
    'A single delete of ninety-nine characters from a buffer of four hundred.',
    deletionLog(400, 99)));
  examples.push(sessionExample('n09-a-delete-of-one-hundred',
    'A single delete of one hundred characters from a buffer of four hundred.',
    deletionLog(400, 100)));
  examples.push(sessionExample('n10-deletes-reaching-half-the-buffer',
    'Deletes totalling ninety-eight characters against a final buffer of two hundred, in two steps of forty-nine.',
    (() => {
      const log = new Log();
      log.insert(0, PAD(298));
      log.run();
      log.del(0, 49);
      log.del(0, 49);
      log.snapshot();
      return log;
    })()));
  examples.push(sessionExample('n11-deletes-reaching-just-over-half',
    'Deletes totalling one hundred against a final buffer of two hundred, in two steps of fifty.',
    (() => {
      const log = new Log();
      log.insert(0, PAD(300));
      log.run();
      log.del(0, 50);
      log.del(0, 50);
      log.snapshot();
      return log;
    })()));
  examples.push(sessionExample('n12-few-typed-characters',
    'A thousand final characters of which fifty were typed and the rest arrived as an internal paste.',
    editRatioLog(50, 950)));
  examples.push(sessionExample('n13-one-more-typed-character',
    'A thousand final characters of which one hundred were typed and the rest arrived as an internal paste.',
    editRatioLog(100, 900)));
  examples.push(sessionExample('n14-several-at-once',
    'A log that trips more than one of the conditions the other n examples isolate.',
    (() => {
      const log = new Log();
      log.insert(0, PAD(30));
      log.focus('gained');
      log.paste(0, PAD(220), 'external');
      log.run();
      log.del(0, 150);
      log.snapshot();
      return log;
    })()));
}

// =====================================================================
// the audit chain
// =====================================================================

{
  examples.push(sessionExample('a01-a-log-nobody-touched',
    'A log and the signature that was written beside it.',
    C.plainLog(), { ops: ['audit'] }));

  const single = new Log();
  single.insert(0, 'x');
  examples.push(sessionExample('a02-a-log-of-one-event',
    'A log containing a single event, and its signature.',
    single, { ops: ['audit'], spec: { sigInterval: 10 } }));

  examples.push(sessionExample('a03-text-with-awkward-characters',
    'A log whose text contains a quote, a backslash, a solidus, control characters, a tab, a newline, accented and CJK characters and an emoji.',
    C.awkwardLog(), { ops: ['replay', 'audit'], spec: { sigInterval: 10 } }));

  const dup = C.plainLog();
  const dupLines = dup.lines();
  examples.push(sessionExample('a04-a-line-written-twice',
    'The log from a01 with its fourth line written a second time.',
    dup, { ops: ['audit'], spec: { lines: dupLines.concat([dupLines[3]]) } }));

  const mutated = C.plainLog();
  const mutatedLines = mutated.lines().slice();
  mutatedLines[2] = JSON.stringify(Object.assign({}, mutated.events[2], { text: 'XYZZZ' }));
  examples.push(sessionExample('a05-one-event-altered',
    'The log from a01 with one character changed inside the third event, and the original signature.',
    mutated, { ops: ['audit'], spec: { lines: mutatedLines } }));

  const late = C.plainLog();
  const lateLines = late.lines().slice();
  lateLines[5] = JSON.stringify(Object.assign({}, late.events[5], { t: late.events[5].t + 1 }));
  examples.push(sessionExample('a06-a-change-after-the-last-checkpoint',
    'The log from a01 with its last event altered, where the signature checkpoints stop before it.',
    late, { ops: ['audit'], spec: { lines: lateLines, sigInterval: 5 } }));

  const midChain = new Log();
  for (let i = 0; i < 12; i++) midChain.insert(i, String.fromCharCode(97 + i));
  const midLines = midChain.lines().slice();
  midLines[6] = JSON.stringify(Object.assign({}, midChain.events[6], { text: 'Z' }));
  examples.push(sessionExample('a09-a-change-between-two-checkpoints',
    'A twelve-event log with checkpoints every five events, altered at the seventh.',
    midChain, { ops: ['audit'], spec: { lines: midLines, sigInterval: 5 } }));

  examples.push(sessionExample('a07-no-signature-beside-the-log',
    'A log with no session.sig file next to it.',
    C.plainLog(), { ops: ['audit'], spec: { sig: null } }));

  // sig: null suppresses the generated signature so extraFiles can put
  // something that is not JSON at that path instead.
  examples.push(sessionExample('a08-a-signature-that-is-not-json',
    'A log whose session.sig contains text that is not JSON.',
    C.plainLog(), { ops: ['audit'], spec: { sig: null, extraFiles: { 'session.sig': 'this is not json\n' } } }));
}

module.exports = {
  examples, plainLog: C.plainLog, awkwardLog: C.awkwardLog,
  pasteVolumeLog, preRunPasteLog, pasteAfterFocusLog, deletionLog, editRatioLog, PAD,
};
