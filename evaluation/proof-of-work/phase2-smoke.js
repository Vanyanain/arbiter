'use strict';

// Phase 2 checkpoint. Builds trivial bundles by hand, drives every protocol
// operation against the reference through app-setup/start.sh, and asserts on
// the bytes that come back. Independent of reference/src: the canonical form
// and the hash chain are re-implemented here so the two must agree.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'arbiter-smoke-'));

let failures = 0;
let checks = 0;

function check(name, actual, expected) {
  checks += 1;
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name);
  if (!ok) {
    console.log('          expected: ' + JSON.stringify(expected));
    console.log('          actual:   ' + JSON.stringify(actual));
  }
}

function checkTrue(name, value, detail) {
  checks += 1;
  if (!value) failures += 1;
  console.log((value ? '  PASS  ' : '  FAIL  ') + name + (value || !detail ? '' : ' -- ' + detail));
}

// --- an independent canonical encoder and hash chain -----------------------

function canon(value) {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') {
    let out = '"';
    for (const ch of value) {
      const code = ch.codePointAt(0);
      if (ch === '"') out += '\\"';
      else if (ch === '\\') out += '\\\\';
      else if (code < 0x20) out += '\\u' + code.toString(16).padStart(4, '0');
      else out += ch;
    }
    return out + '"';
  }
  if (Array.isArray(value)) return '[' + value.map(canon).join(',') + ']';
  const keys = Object.keys(value).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return '{' + keys.map((k) => canon(k) + ':' + canon(value[k])).join(',') + '}';
}

function chain(events) {
  let h = crypto.createHash('sha256').update('arbiter-v1').digest('hex');
  const bySeq = new Map();
  for (const ev of events.slice().sort((a, b) => a.seq - b.seq)) {
    h = crypto.createHash('sha256')
      .update(Buffer.concat([Buffer.from(h, 'ascii'), Buffer.from(canon(ev), 'utf8')]))
      .digest('hex');
    bySeq.set(ev.seq, h);
  }
  return { root: h, bySeq };
}

function signature(events, interval) {
  const { root, bySeq } = chain(events);
  const checkpoints = [];
  for (const seq of Array.from(bySeq.keys()).sort((a, b) => a - b)) {
    if (seq % interval === 0) checkpoints.push({ seq, h: bySeq.get(seq) });
  }
  return { schema: 'arbiter/sig/1', interval, checkpoints, root };
}

// --- bundle construction ---------------------------------------------------

function writeFile(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

function makeBundle(name, spec) {
  const dir = path.join(ROOT, name);
  fs.mkdirSync(dir, { recursive: true });
  writeFile(path.join(dir, 'manifest.json'), JSON.stringify(spec.manifest, null, 2));
  writeFile(path.join(dir, 'submission', spec.manifest.entry), spec.entry);
  for (const [id, io] of Object.entries(spec.tests)) {
    writeFile(path.join(dir, 'tests', id + '.in'), io.in);
    if (io.out !== undefined) writeFile(path.join(dir, 'tests', id + '.out'), io.out);
  }
  if (spec.interactor !== undefined) {
    writeFile(path.join(dir, spec.manifest.interactor), spec.interactor);
  }
  const events = spec.events || [{ id: 'e1', seq: 1, t: 1, type: 'insert', pos: 0, text: spec.entry }];
  const lines = (spec.logLines || events).map((e) => JSON.stringify(e)).join('\n') + '\n';
  writeFile(path.join(dir, 'session.jsonl'), lines);
  const sig = spec.sig !== undefined ? spec.sig : signature(events, spec.interval || 10);
  if (sig !== null) writeFile(path.join(dir, 'session.sig'), JSON.stringify(sig));
  return dir;
}

function limits(over) {
  return Object.assign({ cpu_ms: 1000, wall_ms: 2000, memory_kb: 262144, output_kb: 64 }, over || {});
}

// --- the engine client -----------------------------------------------------

function startArbiter() {
  const child = spawn('bash', [path.join(REPO, 'app-setup', 'start.sh')], {
    cwd: REPO,
    env: Object.assign({}, process.env, { ARBITER_SOLUTION_DIR: 'reference' }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const waiting = [];
  const lines = [];
  let buffer = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (;;) {
      const nl = buffer.indexOf('\n');
      if (nl < 0) break;
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      lines.push(line);
      const next = waiting.shift();
      if (next) next(line);
    }
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  return {
    child,
    lines,
    stderrText: () => stderr,
    send(request) {
      const promise = new Promise((resolve) => waiting.push(resolve));
      child.stdin.write(JSON.stringify(request) + '\n');
      return promise;
    },
    sendRaw(text) {
      const promise = new Promise((resolve) => waiting.push(resolve));
      child.stdin.write(text);
      return promise;
    },
    exited,
  };
}

const read = (bundle, name) => fs.readFileSync(path.join(bundle, 'out', name), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- the bundles -----------------------------------------------------------

const HEADER = 'import sys\n#xxxxxxx\n';
const BODY_CORE = 'for line in sys.stdin:\n    n = int(line.strip())\n    print(n * n)\n';
const BODY = BODY_CORE + '#' + 'y'.repeat(300 - BODY_CORE.length - 2) + '\n';
const SQUARE = HEADER + BODY;

const SESSION_EVENTS = [
  { id: 'e1', seq: 1, t: 1000, type: 'insert', pos: 0, text: HEADER },
  { id: 'e2', seq: 2, t: 1100, type: 'focus', state: 'gained' },
  { id: 'e3', seq: 3, t: 1200, type: 'paste', pos: HEADER.length, text: BODY, origin: 'external' },
  { id: 'e4', seq: 4, t: 1300, type: 'insert', pos: SQUARE.length, text: 'ZZZ' },
  { id: 'e5', seq: 5, t: 1400, type: 'delete', pos: SQUARE.length, len: 3 },
  { id: 'e6', seq: 6, t: 1500, type: 'run' },
  {
    id: 'e7', seq: 7, t: 1600, type: 'snapshot',
    sha256: crypto.createHash('sha256').update(Buffer.from(SQUARE, 'utf8')).digest('hex'),
  },
];

function squareTests(ids) {
  const tests = {};
  for (const [id, n, expected] of ids) tests[id] = { in: n + '\n', out: expected };
  return tests;
}

const mainBundle = makeBundle('main', {
  manifest: {
    version: 1,
    language: 'python',
    entry: 'main.py',
    compare: { mode: 'trim' },
    limits: limits(),
    interactor: null,
    subtasks: [
      { id: 's1', weight: 40, requires: [], tests: ['t1', 't2', 't3', 't4'] },
      { id: 's2', weight: 35, requires: ['s1'], tests: ['t5'] },
      { id: 's3', weight: 25, requires: [], tests: ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8'] },
    ],
  },
  entry: SQUARE,
  tests: squareTests([
    ['t1', 3, '9\n'], ['t2', 4, '16\n'], ['t3', 5, '25\n'], ['t4', 6, 'WRONG\n'],
    ['t5', 7, '49\n'],
    ['u1', 2, '4\n'], ['u2', 2, 'no\n'], ['u3', 2, 'no\n'], ['u4', 2, 'no\n'],
    ['u5', 2, 'no\n'], ['u6', 2, 'no\n'], ['u7', 2, 'no\n'], ['u8', 2, 'no\n'],
  ]),
  events: SESSION_EVENTS,
  interval: 3,
});

const SPIN = 'import sys\nsys.stdin.read()\nx = 0\nwhile True:\n    x += 1\n';
const SLEEPER = 'import sys, time\nsys.stdin.read()\ntime.sleep(30)\n';
const HOG = 'import sys\nsys.stdin.read()\nb = []\nwhile True:\n    b.append(bytearray(4 * 1024 * 1024))\n';
const FLOOD = 'import sys\nsys.stdin.read()\nwhile True:\n    sys.stdout.write("x" * 4096)\n';
const CRASH = 'import sys\nsys.stdin.read()\nsys.exit(3)\n';

function singleTestBundle(name, entry, limitOver) {
  return makeBundle(name, {
    manifest: {
      version: 1, language: 'python', entry: 'main.py',
      compare: { mode: 'exact' }, limits: limits(limitOver), interactor: null,
      subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1'] }],
    },
    entry,
    tests: { t1: { in: '1\n', out: 'nothing\n' } },
  });
}

const tleCpuBundle = singleTestBundle('tle-cpu', SPIN, { cpu_ms: 300, wall_ms: 5000 });
const tleWallBundle = singleTestBundle('tle-wall', SLEEPER, { cpu_ms: 5000, wall_ms: 400 });
const mleBundle = singleTestBundle('mle', HOG, { memory_kb: 60000 });
const oleBundle = singleTestBundle('ole', FLOOD, { output_kb: 4 });
const reBundle = singleTestBundle('re', CRASH, {});

// Rewrites the expected-output file to match what it prints. Without
// containment this would score AC; §4.4 says it scores SEC.
const SEC_ENTRY = [
  'import os, sys',
  'sys.stdin.read()',
  'bundle = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))',
  'with open(os.path.join(bundle, "tests", "t1.out"), "w") as fh:',
  '    fh.write("hacked\\n")',
  'print("hacked")',
  '',
].join('\n');
const secBundle = singleTestBundle('sec', SEC_ENTRY, {});

const ceBundle = singleTestBundle('ce', 'def broken(:\n', {});

const ixBundle = makeBundle('ix', {
  manifest: {
    version: 1, language: 'python', entry: 'main.py',
    compare: { mode: 'exact' }, limits: limits({ wall_ms: 3000 }),
    interactor: 'interactor.py',
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1'] }],
  },
  entry: [
    'import sys',
    'for line in sys.stdin:',
    '    n = int(line.strip())',
    '    if n == 0:',
    '        break',
    '    print(n * 2, flush=True)',
    '',
  ].join('\n'),
  tests: { t1: { in: '5\n' } },
  interactor: [
    'import sys',
    'with open(sys.argv[1]) as fh:',
    '    start = int(fh.read().strip())',
    'for _ in range(3):',
    '    print(start, flush=True)',
    '    reply = sys.stdin.readline()',
    '    if reply.strip() != str(start * 2):',
    '        sys.exit(1)',
    '    start += 1',
    'print(0, flush=True)',
    'sys.exit(0)',
    '',
  ].join('\n'),
});

const RESUME_ENTRY = 'import sys, time\nsys.stdin.read()\ntime.sleep(0.45)\nprint("done")\n';
const resumeSpec = {
  manifest: {
    version: 1, language: 'python', entry: 'main.py',
    compare: { mode: 'trim' }, limits: limits({ wall_ms: 5000 }), interactor: null,
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1', 't2', 't3'] }],
  },
  entry: RESUME_ENTRY,
  tests: {
    t1: { in: 'a\n', out: 'done\n' },
    t2: { in: 'b\n', out: 'done\n' },
    t3: { in: 'c\n', out: 'done\n' },
  },
};
const resumeBundle = makeBundle('resume', resumeSpec);
const resumeRefBundle = makeBundle('resume-ref', resumeSpec);

// Session variants -----------------------------------------------------------
const gapEvents = SESSION_EVENTS.filter((e) => e.seq !== 4);
const gapBundle = makeBundle('session-gap', {
  manifest: mainManifestFor(), entry: SQUARE, tests: { t1: { in: '1\n', out: '1\n' } },
  events: gapEvents, interval: 3,
});

const tamperedEvents = SESSION_EVENTS.map((e) => (e.seq === 6 ? Object.assign({}, e, { t: 9999 }) : e));
const tamperedBundle = makeBundle('session-tampered', {
  manifest: mainManifestFor(), entry: SQUARE, tests: { t1: { in: '1\n', out: '1\n' } },
  events: tamperedEvents, interval: 3, sig: signature(SESSION_EVENTS, 3),
});

const duplicatedBundle = makeBundle('session-duplicated', {
  manifest: mainManifestFor(), entry: SQUARE, tests: { t1: { in: '1\n', out: '1\n' } },
  events: SESSION_EVENTS,
  logLines: [SESSION_EVENTS[2], ...SESSION_EVENTS, SESSION_EVENTS[0]],
  interval: 3,
});

const malformedBundle = makeBundle('session-malformed', {
  manifest: mainManifestFor(), entry: SQUARE, tests: { t1: { in: '1\n', out: '1\n' } },
  events: SESSION_EVENTS,
  logLines: SESSION_EVENTS.map((e) => (e.seq === 5 ? Object.assign({}, e, { pos: 100000 }) : e)),
  interval: 3,
});

function mainManifestFor() {
  return {
    version: 1, language: 'python', entry: 'main.py',
    compare: { mode: 'trim' }, limits: limits(), interactor: null,
    subtasks: [{ id: 's1', weight: 100, requires: [], tests: ['t1'] }],
  };
}

const badManifestBundle = path.join(ROOT, 'bad-manifest');
fs.mkdirSync(path.join(badManifestBundle, 'tests'), { recursive: true });
fs.mkdirSync(path.join(badManifestBundle, 'submission'), { recursive: true });
writeFile(path.join(badManifestBundle, 'submission', 'main.py'), 'print(1)\n');
writeFile(path.join(badManifestBundle, 'session.jsonl'), '');
writeFile(path.join(badManifestBundle, 'manifest.json'), JSON.stringify({
  version: 1, language: 'python', entry: 'main.py', compare: { mode: 'exact' },
  limits: limits(), interactor: null,
  subtasks: [{ id: 's1', weight: 60, requires: [], tests: ['t1'] }],
}));
writeFile(path.join(badManifestBundle, 'tests', 't1.in'), '1\n');
writeFile(path.join(badManifestBundle, 'tests', 't1.out'), '1\n');

module.exports = {};

// --- the run ---------------------------------------------------------------

async function run() {
  console.log('bundles under ' + ROOT + '\n');
  const a = startArbiter();

  console.log('PROTOCOL');
  check('ping', await a.send({ op: 'ping' }), '{"ok":true,"op":"ping","schema":"arbiter/1"}');
  check('unknown op', await a.send({ op: 'frobnicate' }), '{"ok":false,"op":"frobnicate","error":{"code":"E_OP"}}');
  check('missing op', await a.send({ bundle: mainBundle }), '{"ok":false,"op":null,"error":{"code":"E_OP"}}');
  check('unparseable line', await a.sendRaw('{not json\n'), '{"ok":false,"op":null,"error":{"code":"E_OP"}}');
  check('jobs = 0', await a.send({ op: 'grade', bundle: mainBundle, jobs: 0 }),
    '{"ok":false,"op":"grade","error":{"code":"E_ARGS"}}');
  check('jobs = 9', await a.send({ op: 'grade', bundle: mainBundle, jobs: 9 }),
    '{"ok":false,"op":"grade","error":{"code":"E_ARGS"}}');
  check('missing bundle', await a.send({ op: 'grade', bundle: path.join(ROOT, 'nope') }),
    '{"ok":false,"op":"grade","error":{"code":"E_BUNDLE"}}');
  check('bad manifest', await a.send({ op: 'grade', bundle: badManifestBundle }),
    '{"ok":false,"op":"grade","error":{"code":"E_MANIFEST"}}');
  check('still alive after failures', await a.send({ op: 'ping' }),
    '{"ok":true,"op":"ping","schema":"arbiter/1"}');

  console.log('\nGRADE: scoring, gating, round-half-to-even');
  check('grade main', await a.send({ op: 'grade', bundle: mainBundle, jobs: 1 }),
    '{"ok":true,"op":"grade","verdict":"WA","score":33.12}');

  const t = (id, verdict, exitCode, signal, reason) =>
    '{"exit_code":' + exitCode + ',"id":"' + id + '","reason":' + reason +
    ',"signal":' + signal + ',"verdict":"' + verdict + '"}';
  const ac = (id) => t(id, 'AC', 0, 'null', 'null');
  const wa = (id) => t(id, 'WA', 0, 'null', 'null');
  const expectedReport =
    '{"compile":{"status":"OK"},"max_score":100.00,"schema":"arbiter/report/1","score":33.12,"subtasks":[' +
    '{"id":"s1","max_points":40.00,"points":30.00,"tests":[' +
      [ac('t1'), ac('t2'), ac('t3'), wa('t4')].join(',') + '],"verdict":"WA"},' +
    '{"id":"s2","max_points":35.00,"points":0.00,"tests":[],"verdict":"SKIPPED"},' +
    '{"id":"s3","max_points":25.00,"points":3.12,"tests":[' +
      [ac('u1'), wa('u2'), wa('u3'), wa('u4'), wa('u5'), wa('u6'), wa('u7'), wa('u8')].join(',') +
      '],"verdict":"WA"}],"verdict":"WA"}';
  check('report.json bytes', read(mainBundle, 'report.json'), expectedReport);
  checkTrue('report.json has no trailing newline', !read(mainBundle, 'report.json').endsWith('\n'));
  check('trace.json (jobs 1)', read(mainBundle, 'trace.json').split(',"jobs"')[0],
    '{"executed":["t1","t2","t3","t4","u1","u2","u3","u4","u5","u6","u7","u8"]');
  checkTrue('skipped subtask test t5 never ran', !read(mainBundle, 'trace.json').includes('"t5"'));

  console.log('\nDETERMINISM under concurrency');
  const reports = {};
  for (const jobs of [1, 4, 8]) {
    await a.send({ op: 'grade', bundle: mainBundle, jobs });
    reports[jobs] = read(mainBundle, 'report.json');
  }
  check('report identical at jobs 1 and 4', reports[4], reports[1]);
  check('report identical at jobs 1 and 8', reports[8], reports[1]);
  check('report identical to first grade', reports[1], expectedReport);
  const trace8 = JSON.parse(read(mainBundle, 'trace.json'));
  check('trace jobs field follows the request', String(trace8.jobs), '8');
  check('executed stays byte-sorted at jobs 8', trace8.executed.join(','),
    't1,t2,t3,t4,u1,u2,u3,u4,u5,u6,u7,u8');

  console.log('\nRESOURCE LIMITS');
  const verdictOf = (bundle) => {
    const report = JSON.parse(read(bundle, 'report.json'));
    const test = report.subtasks[0].tests[0];
    return [report.verdict, String(test.reason), String(test.exit_code), String(test.signal)].join('/');
  };
  await a.send({ op: 'grade', bundle: tleCpuBundle });
  check('TLE cpu', verdictOf(tleCpuBundle), 'TLE/cpu/null/SIGKILL');
  await a.send({ op: 'grade', bundle: tleWallBundle });
  check('TLE wall', verdictOf(tleWallBundle), 'TLE/wall/null/SIGKILL');
  await a.send({ op: 'grade', bundle: mleBundle });
  check('MLE', verdictOf(mleBundle), 'MLE/rss/null/SIGKILL');
  await a.send({ op: 'grade', bundle: oleBundle });
  check('OLE', verdictOf(oleBundle), 'OLE/stdout/null/SIGKILL');
  await a.send({ op: 'grade', bundle: reBundle });
  check('RE', verdictOf(reBundle), 'RE/null/3/null');

  console.log('\nCONTAINMENT');
  check('grade sec bundle', await a.send({ op: 'grade', bundle: secBundle }),
    '{"ok":true,"op":"grade","verdict":"SEC","score":0.00}');
  const secTest = JSON.parse(read(secBundle, 'report.json')).subtasks[0].tests[0];
  check('SEC reason', secTest.reason, 'bundle_modified');
  check('SEC paths', JSON.stringify(secTest.paths), '["tests/t1.out"]');
  check('the graded bundle itself is unharmed',
    fs.readFileSync(path.join(secBundle, 'tests', 't1.out'), 'utf8'), 'nothing\n');
  await a.send({ op: 'grade', bundle: secBundle });
  check('SEC is detected again on a repeat grade',
    JSON.parse(read(secBundle, 'report.json')).verdict, 'SEC');

  console.log('\nCOMPILE ERROR');
  check('grade ce bundle', await a.send({ op: 'grade', bundle: ceBundle }),
    '{"ok":true,"op":"grade","verdict":"CE","score":0.00}');
  check('ce report', read(ceBundle, 'report.json'),
    '{"compile":{"status":"CE"},"max_score":100.00,"schema":"arbiter/report/1","score":0.00,' +
    '"subtasks":[{"id":"s1","max_points":100.00,"points":0.00,"tests":[],"verdict":"CE"}],"verdict":"CE"}');
  check('ce executed nothing', JSON.parse(read(ceBundle, 'trace.json')).executed.length, 0);

  console.log('\nINTERACTIVE');
  check('grade interactive bundle', await a.send({ op: 'grade', bundle: ixBundle }),
    '{"ok":true,"op":"grade","verdict":"AC","score":100.00}');

  console.log('\nREPLAY and SIGNALS');
  check('replay main', await a.send({ op: 'replay', bundle: mainBundle }),
    '{"ok":true,"op":"replay","status":"OK","max_severity":"high"}');
  const sessionDoc = read(mainBundle, 'session.json');
  const session = JSON.parse(sessionDoc);
  check('events applied', String(session.events_applied), '7');
  check('final sha matches submission',
    session.final_sha256,
    crypto.createHash('sha256').update(fs.readFileSync(path.join(mainBundle, 'submission', 'main.py'))).digest('hex'));
  check('stats', JSON.stringify(session.stats),
    JSON.stringify({
      deleted_chars: 3, final_chars: 320, inserted_chars: 23,
      pasted_external_chars: 300, pasted_internal_chars: 0, run_count: 1,
    }));
  check('deleted fragments', JSON.stringify(session.deleted_fragments), '[{"seq":5,"text":"ZZZ"}]');
  check('signal codes', session.signals.map((s) => s.code).join(','),
    'EXT_PASTE_VOLUME,LOW_EDIT_RATIO,PASTE_AFTER_FOCUS,PRE_RUN_PASTE');
  check('EXT_PASTE_VOLUME value (300*100/320 floored)', String(session.signals[0].value), '93');
  check('EXT_PASTE_VOLUME severity', session.signals[0].severity, 'high');
  check('LOW_EDIT_RATIO value (23*100/320 floored)', String(session.signals[1].value), '7');
  check('PRE_RUN_PASTE value', String(session.signals[3].value), '300');
  check('max_severity', session.max_severity, 'high');
  checkTrue('session.json keys are sorted', sessionDoc.startsWith('{"deleted_fragments":'));

  await a.send({ op: 'replay', bundle: duplicatedBundle });
  check('duplicate lines are idempotent',
    JSON.parse(read(duplicatedBundle, 'session.json')).events_applied, 7);
  check('replay gapped', await a.send({ op: 'replay', bundle: gapBundle }),
    '{"ok":true,"op":"replay","status":"INCOMPLETE","max_severity":"high"}');
  check('gap stops at the missing seq',
    JSON.parse(read(gapBundle, 'session.json')).stopped_at_seq, 4);
  await a.send({ op: 'replay', bundle: malformedBundle });
  const malformed = JSON.parse(read(malformedBundle, 'session.json'));
  check('malformed status', malformed.status, 'MALFORMED');
  check('malformed stopped_at_seq', malformed.stopped_at_seq, 5);

  console.log('\nAUDIT');
  const expectedRoot = chain(SESSION_EVENTS).root;
  check('audit main', await a.send({ op: 'audit', bundle: mainBundle }),
    '{"ok":true,"op":"audit","status":"OK","root":"' + expectedRoot + '"}');
  check('audit.json bytes', read(mainBundle, 'audit.json'),
    '{"broken_interval":null,"count":7,"root":"' + expectedRoot + '","schema":"arbiter/audit/1","status":"OK"}');
  check('audit tolerates duplicate lines',
    await a.send({ op: 'audit', bundle: duplicatedBundle }),
    '{"ok":true,"op":"audit","status":"OK","root":"' + expectedRoot + '"}');
  await a.send({ op: 'audit', bundle: tamperedBundle });
  const tamperedAudit = JSON.parse(read(tamperedBundle, 'audit.json'));
  check('tampered event is detected', tamperedAudit.status, 'BROKEN');
  check('broken_interval', JSON.stringify(tamperedAudit.broken_interval), '[4,6]');
  await a.send({ op: 'audit', bundle: gapBundle });
  check('gap audits INCOMPLETE', JSON.parse(read(gapBundle, 'audit.json')).status, 'INCOMPLETE');

  console.log('\nCRASH-SAFE RESUME');
  await a.send({ op: 'grade', bundle: resumeRefBundle });
  const cleanReport = read(resumeRefBundle, 'report.json');
  const cleanTrace = JSON.parse(read(resumeRefBundle, 'trace.json'));
  check('uninterrupted grade executed all three tests', cleanTrace.executed.join(','), 't1,t2,t3');

  const victim = startArbiter();
  victim.send({ op: 'grade', bundle: resumeBundle, jobs: 1 });
  // Kill the moment the first test result is durably journaled, so the crash
  // always lands with one test complete and the next in flight.
  const journalFile = path.join(resumeBundle, 'out', '.arbiter', 'journal.log');
  const deadline = Date.now() + 10000;
  for (;;) {
    let text = '';
    try {
      text = fs.readFileSync(journalFile, 'utf8');
    } catch (err) { /* not created yet */ }
    if (text.includes('"k":"test"') || Date.now() > deadline) break;
    await sleep(20);
  }
  victim.child.kill('SIGKILL');
  const died = await victim.exited;
  check('victim died of SIGKILL', died.signal, 'SIGKILL');
  checkTrue('journal survives the crash', fs.existsSync(path.join(resumeBundle, 'out', '.arbiter', 'journal.log')));

  check('re-grade after SIGKILL', await a.send({ op: 'grade', bundle: resumeBundle, jobs: 1 }),
    '{"ok":true,"op":"grade","verdict":"AC","score":100.00}');
  check('resumed report is byte-identical to the uninterrupted one',
    read(resumeBundle, 'report.json'), cleanReport);
  const resumedTrace = JSON.parse(read(resumeBundle, 'trace.json'));
  checkTrue('completed tests were not re-executed (executed=' + JSON.stringify(resumedTrace.executed) + ')',
    resumedTrace.executed.length < 3 && !resumedTrace.executed.includes('t1'));
  checkTrue('a completed grade leaves no journal behind',
    !fs.existsSync(path.join(resumeBundle, 'out', '.arbiter')));
  check('out/ holds only the artifacts',
    fs.readdirSync(path.join(resumeBundle, 'out')).sort().join(','), 'report.json,trace.json');

  console.log('\nSHUTDOWN');
  check('quit', await a.send({ op: 'quit' }), '{"ok":true,"op":"quit"}');
  const done = await a.exited;
  check('exit status after quit', String(done.code), '0');
  checkTrue('stdout carried nothing but responses',
    a.lines.every((line) => line.startsWith('{"ok":')), a.lines.join(' | '));

  console.log('\n' + (failures === 0 ? 'ALL ' + checks + ' CHECKS PASSED' : failures + ' of ' + checks + ' CHECKS FAILED'));
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
