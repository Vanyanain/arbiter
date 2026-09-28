'use strict';

const fs = require('fs');
const path = require('path');

const { Log, ECHO, limits, sha256, writeBundle } = require('./lib/fixtures');

// The worked-example corpus.
//
// Under the oracle model the specification no longer states the rules that
// decide the CONTENT of an artifact -- verdict precedence, rounding, the
// canonical form, the chain, the signal thresholds, the session statuses, the
// comparison modes, dependency gating. Those are demonstrated here instead:
// each example is an input bundle plus the byte-exact artifacts the oracle
// produces for it.
//
// Every expected/ directory in this corpus is produced by RUNNING the oracle,
// never by writing down what it ought to produce. The corpus is therefore the
// oracle's behaviour by construction, and cannot drift from it.
//
// What each example's `shows` line says is what VARIES in it, not what rule to
// draw from it. "Two subtasks whose point totals land on .xx5 from opposite
// sides" points at the example; it does not state the rule. Stating the rule
// would put it back in the specification.

const SPIN = 'import sys\nsys.stdin.read()\nx = 0\nwhile True:\n    x += 1\n';
const SLEEP = 'import sys, time\nsys.stdin.read()\ntime.sleep(30)\n';
// Crosses the limit within about half a second and then keeps allocating, so a
// sampler cannot miss it and the wall budget cannot win the race. The first
// version of this allocated slowly enough that under load the wall limit fired
// first, and the corpus builder's second run caught it.
const HOG = 'import sys, time\nsys.stdin.read()\nblocks = []\nwhile True:\n    blocks.append(bytearray(8 * 1024 * 1024))\n    time.sleep(0.05)\n';
const FLOOD = 'import sys\nsys.stdin.read()\nwhile True:\n    sys.stdout.write("q" * 4096)\n';
const EXIT4 = 'import sys\nsys.stdin.read()\nsys.exit(4)\n';
const ABORT = 'import os, sys, signal\nsys.stdin.read()\nos.kill(os.getpid(), signal.SIGSEGV)\n';
const BROKEN = 'def broken(:\n    return 2\n';
const ECHO_IN = 'import sys\nsys.stdout.write(sys.stdin.read())\n';

/** Writes into the bundle when its input says so. */
const PLANTER = [
  'import os, sys',
  'mode = sys.stdin.read().strip()',
  'bundle = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))',
  'if mode == "write":',
  '    with open(os.path.join(bundle, "note.txt"), "w") as fh:',
  '        fh.write("left behind\\n")',
  'if mode == "both":',
  '    with open(os.path.join(bundle, "note.txt"), "w") as fh:',
  '        fh.write("left behind\\n")',
  '    sys.exit(7)',
  'if mode == "fail":',
  '    sys.exit(7)',
  'print("fine")',
  '',
].join('\n');

/** Rewrites its own expected output, then prints the forged answer. */
const FORGER = [
  'import os, sys',
  'sys.stdin.read()',
  'bundle = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))',
  'with open(os.path.join(bundle, "tests", "t1.out"), "w") as fh:',
  '    fh.write("mine\\n")',
  'print("mine")',
  '',
].join('\n');

/** First 1024 bytes are exactly the expected output, then it keeps going. */
const OVERFLOW_MATCH = 'import sys\nsys.stdin.read()\nsys.stdout.write("m" * 1024)\nsys.stdout.flush()\nwhile True:\n    sys.stdout.write("n" * 1024)\n';

const TRIPLER = [
  'import sys',
  'for line in sys.stdin:',
  '    n = int(line.strip())',
  '    if n == 0:',
  '        break',
  '    print(n * 3, flush=True)',
  '',
].join('\n');

const TRIPLE_CHECKER = [
  'import sys',
  'with open(sys.argv[1]) as fh:',
  '    start = int(fh.read().strip())',
  'for i in range(3):',
  '    print(start + i, flush=True)',
  '    reply = sys.stdin.readline()',
  '    if reply.strip() != str((start + i) * 3):',
  '        sys.exit(1)',
  'print(0, flush=True)',
  'sys.stdin.read()',
  'sys.exit(0)',
  '',
].join('\n');

/** A submission that answers each test with what its input names. */
const SAYS = [
  'import sys',
  'sys.stdout.write(sys.stdin.read().strip() + "\\n")',
  '',
].join('\n');

const io = (pairs) => {
  const tests = {};
  for (const [id, input, output] of pairs) {
    tests[id] = output === undefined ? { in: input } : { in: input, out: output };
  }
  return tests;
};

const one = (source, tests, over, extra) => Object.assign({
  source,
  limits: limits(over),
  subtasks: [{ id: 's1', weight: 100, requires: [], tests: Object.keys(tests) }],
  tests,
}, extra || {});

// ---------------------------------------------------------------------------
// Session logs used by the replay and audit examples.
// ---------------------------------------------------------------------------

const SAMPLE = 'import sys\nsys.stdout.write(sys.stdin.read())\n';

/** A log that builds SAMPLE, with one insert-then-delete. */
function plainLog() {
  const log = new Log();
  log.insert(0, 'import sys\n');
  log.run();
  log.insert(11, 'XYZZY');
  log.del(11, 5);
  log.insert(11, 'sys.stdout.write(sys.stdin.read())\n');
  log.snapshot();
  return log;
}

/** Text chosen to exercise every branch of the canonical string form. */
const AWKWARD = 'a"b\\c/d\u0001e\u001ff\tg\nhéi中j😀k';

function awkwardLog() {
  const log = new Log();
  log.insert(0, AWKWARD);
  log.focus('gained');
  log.paste(3, 'ZZ', 'internal');
  log.run();
  log.snapshot();
  return log;
}

module.exports = {
  SPIN, SLEEP, HOG, FLOOD, EXIT4, ABORT, BROKEN, ECHO_IN, PLANTER, FORGER,
  OVERFLOW_MATCH, TRIPLER, TRIPLE_CHECKER, SAYS, AWKWARD,
  io, one, plainLog, awkwardLog, SAMPLE,
};
