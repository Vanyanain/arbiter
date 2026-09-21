'use strict';

// Phase 3 checkpoint. Runs every generated fixture through the reference and
// prints bundle -> verdict, score, session status, audit status, with each row
// checked against what that fixture was built to prove.
//
// Every bundle is graded in a throwaway copy, so the generated trees stay
// pristine and each run starts from identical bytes.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..');
const EXPECTATIONS = JSON.parse(fs.readFileSync(path.join(REPO, 'evaluation', 'expectations.json'), 'utf8'));
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'arbiter-phase3-'));

const problems = [];
const note = (bundle, message) => problems.push(bundle + ': ' + message);

// --- engine client ---------------------------------------------------------

function startArbiter() {
  const child = spawn('bash', [path.join(REPO, 'app-setup', 'start.sh')], {
    cwd: REPO,
    env: Object.assign({}, process.env, { ARBITER_SOLUTION_DIR: 'reference' }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const waiting = [];
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (;;) {
      const nl = buffer.indexOf('\n');
      if (nl < 0) break;
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      const next = waiting.shift();
      if (next) next(line);
    }
  });
  child.stderr.on('data', () => {});
  return {
    send(request) {
      const promise = new Promise((resolve) => waiting.push(resolve));
      child.stdin.write(JSON.stringify(request) + '\n');
      return promise;
    },
    exited: new Promise((resolve) => child.on('exit', resolve)),
  };
}

// --- helpers ---------------------------------------------------------------

/**
 * Deep equality that ignores key order: the engine writes canonical sorted
 * keys, the expectations are written in the order the spec lists them.
 */
function stable(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value);
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stable(value[k])).join(',') + '}';
}
const same = (a, b) => stable(a) === stable(b);

function readArtifact(bundle, name) {
  try {
    return fs.readFileSync(path.join(bundle, 'out', name), 'utf8');
  } catch (err) {
    return null;
  }
}

/** The literal two-decimal renderings, straight out of the canonical bytes. */
function pointsLiterals(reportText) {
  const out = {};
  const re = /"id":"([^"]+)","max_points":([0-9.]+),"points":([0-9.]+)/g;
  let m;
  while ((m = re.exec(reportText)) !== null) out[m[1]] = m[3];
  return out;
}

function scoreLiteral(line) {
  const m = /"score":([0-9.]+)/.exec(line);
  return m === null ? null : m[1];
}

function errorCode(line) {
  const m = /"code":"([^"]+)"/.exec(line);
  return m === null ? null : m[1];
}

// --- detail assertions -----------------------------------------------------

function checkDetail(name, detail, report, trace, session, audit, bundleDir) {
  if (!detail) return;

  if (detail.compile !== undefined && report.compile.status !== detail.compile) {
    note(name, 'compile.status ' + report.compile.status + ', expected ' + detail.compile);
  }

  if (detail.executed !== undefined && !same(trace.executed, detail.executed)) {
    note(name, 'executed ' + JSON.stringify(trace.executed) + ', expected ' + JSON.stringify(detail.executed));
  }

  const subtasks = new Map((report.subtasks || []).map((s) => [s.id, s]));

  for (const [id, want] of Object.entries(detail.subtaskVerdicts || {})) {
    const got = subtasks.get(id);
    if (!got || got.verdict !== want) note(name, 'subtask ' + id + ' verdict ' + (got && got.verdict) + ', expected ' + want);
  }
  for (const [id, want] of Object.entries(detail.subtaskPoints || {})) {
    const got = detail.__points[id];
    if (got !== want) note(name, 'subtask ' + id + ' points ' + got + ', expected ' + want);
  }
  for (const [id, want] of Object.entries(detail.subtaskTests || {})) {
    const got = subtasks.get(id);
    if (!got || got.tests.length !== want) {
      note(name, 'subtask ' + id + ' has ' + (got && got.tests.length) + ' test entries, expected ' + want);
    }
  }

  const tests = new Map();
  for (const subtask of report.subtasks || []) for (const t of subtask.tests) tests.set(t.id, t);

  for (const [id, want] of Object.entries(detail.testVerdicts || {})) {
    const got = tests.get(id);
    if (!got || got.verdict !== want) note(name, 'test ' + id + ' verdict ' + (got && got.verdict) + ', expected ' + want);
  }
  for (const [id, want] of Object.entries(detail.tests || {})) {
    const got = tests.get(id);
    if (!got) {
      note(name, 'test ' + id + ' is absent from the report');
      continue;
    }
    for (const [field, value] of Object.entries(want)) {
      if (!same(got[field], value)) {
        note(name, 'test ' + id + '.' + field + ' ' + JSON.stringify(got[field]) + ', expected ' + JSON.stringify(value));
      }
    }
  }

  for (const [rel, want] of Object.entries(detail.bundleUnchanged || {})) {
    const got = fs.readFileSync(path.join(bundleDir, rel), 'utf8');
    if (got !== want) note(name, rel + ' was modified: ' + JSON.stringify(got));
  }
  for (const rel of detail.bundleAbsent || []) {
    if (fs.existsSync(path.join(bundleDir, rel))) note(name, rel + ' was created in the graded bundle');
  }

  for (const [field, value] of Object.entries(detail.session || {})) {
    if (session === null) {
      note(name, 'session.json is missing');
      break;
    }
    if (!same(session[field], value)) {
      note(name, 'session.' + field + ' ' + JSON.stringify(session[field]) + ', expected ' + JSON.stringify(value));
    }
  }
  for (const [field, value] of Object.entries(detail.audit || {})) {
    if (audit === null) {
      note(name, 'audit.json is missing');
      break;
    }
    if (!same(audit[field], value)) {
      note(name, 'audit.' + field + ' ' + JSON.stringify(audit[field]) + ', expected ' + JSON.stringify(value));
    }
  }
}

// --- one fixture -----------------------------------------------------------

async function runFixture(engine, setName, fixture) {
  const source = path.join(REPO, EXPECTATIONS.sets[setName].dir, fixture.name);
  const bundle = path.join(WORK, setName, fixture.name);
  fs.mkdirSync(path.dirname(bundle), { recursive: true });
  fs.cpSync(source, bundle, { recursive: true });

  const row = { name: fixture.name, verdict: '-', score: '-', session: '-', audit: '-', ok: true };

  const gradeLine = await engine.send({ op: 'grade', bundle, jobs: 1 });
  const replayLine = await engine.send({ op: 'replay', bundle });
  const auditLine = await engine.send({ op: 'audit', bundle });

  const reportText = readArtifact(bundle, 'report.json');
  const traceText = readArtifact(bundle, 'trace.json');
  const sessionText = readArtifact(bundle, 'session.json');
  const auditText = readArtifact(bundle, 'audit.json');

  // --- grade --------------------------------------------------------------
  const wantGrade = fixture.grade || {};
  if (wantGrade.error !== undefined) {
    const code = errorCode(gradeLine);
    row.verdict = code || '?';
    if (code !== wantGrade.error) {
      row.ok = false;
      note(fixture.name, 'grade returned ' + gradeLine + ', expected ' + wantGrade.error);
    }
    if (reportText !== null) {
      row.ok = false;
      note(fixture.name, 'a rejected manifest still produced report.json');
    }
  } else {
    const parsed = JSON.parse(gradeLine);
    row.verdict = parsed.verdict || '?';
    row.score = scoreLiteral(gradeLine) || '?';
    if (parsed.verdict !== wantGrade.verdict) {
      row.ok = false;
      note(fixture.name, 'verdict ' + parsed.verdict + ', expected ' + wantGrade.verdict);
    }
    if (row.score !== wantGrade.score) {
      row.ok = false;
      note(fixture.name, 'score ' + row.score + ', expected ' + wantGrade.score);
    }
    if (reportText === null) {
      row.ok = false;
      note(fixture.name, 'report.json was not written');
    } else if (scoreLiteral(reportText) !== wantGrade.score) {
      row.ok = false;
      note(fixture.name, 'report.json score ' + scoreLiteral(reportText) + ', expected ' + wantGrade.score);
    }
  }

  // --- replay / audit -----------------------------------------------------
  const wantReplay = fixture.replay;
  const wantAudit = fixture.audit;

  if (wantGrade.error === undefined) {
    const replay = JSON.parse(replayLine);
    const audit = JSON.parse(auditLine);
    row.session = replay.status || errorCode(replayLine) || '?';
    row.audit = audit.status || errorCode(auditLine) || '?';

    if (wantReplay) {
      for (const [field, value] of Object.entries(wantReplay)) {
        if (!same(replay[field], value)) {
          row.ok = false;
          note(fixture.name, 'replay.' + field + ' ' + JSON.stringify(replay[field]) + ', expected ' + JSON.stringify(value));
        }
      }
    }
    if (wantAudit) {
      for (const [field, value] of Object.entries(wantAudit)) {
        if (!same(audit[field], value)) {
          row.ok = false;
          note(fixture.name, 'audit.' + field + ' ' + JSON.stringify(audit[field]) + ', expected ' + JSON.stringify(value));
        }
      }
    }
  } else {
    row.session = errorCode(replayLine) || '?';
    row.audit = errorCode(auditLine) || '?';
    if (row.session !== 'E_MANIFEST' || row.audit !== 'E_MANIFEST') {
      row.ok = false;
      note(fixture.name, 'replay/audit on a rejected manifest gave ' + row.session + '/' + row.audit);
    }
  }

  // --- deeper assertions ---------------------------------------------------
  if (fixture.detail && reportText !== null) {
    const detail = Object.assign({}, fixture.detail, { __points: pointsLiterals(reportText) });
    const before = problems.length;
    checkDetail(
      fixture.name, detail,
      JSON.parse(reportText), JSON.parse(traceText),
      sessionText === null ? null : JSON.parse(sessionText),
      auditText === null ? null : JSON.parse(auditText),
      bundle,
    );
    if (problems.length > before) row.ok = false;
  }

  // --- determinism at a different job count -------------------------------
  if (wantGrade.error === undefined) {
    const parallel = bundle + '-j8';
    fs.cpSync(source, parallel, { recursive: true });
    await engine.send({ op: 'grade', bundle: parallel, jobs: 8 });
    const parallelReport = readArtifact(parallel, 'report.json');
    if (parallelReport !== reportText) {
      row.ok = false;
      note(fixture.name, 'report.json differs between jobs 1 and jobs 8');
    }
    fs.rmSync(parallel, { recursive: true, force: true });
  }

  fs.rmSync(bundle, { recursive: true, force: true });
  return row;
}

// --- table -----------------------------------------------------------------

function printTable(title, rows) {
  const width = Math.max(title.length, ...rows.map((r) => r.name.length));
  const line = (a, b, c, d, e, f) =>
    '  ' + a.padEnd(width) + '  ' + b.padEnd(8) + '  ' + c.padStart(7) + '  ' +
    d.padEnd(11) + '  ' + e.padEnd(11) + '  ' + f;
  console.log('');
  console.log(line(title.toUpperCase(), 'VERDICT', 'SCORE', 'SESSION', 'AUDIT', ''));
  console.log('  ' + '-'.repeat(width + 8 + 7 + 11 + 11 + 12));
  for (const row of rows) {
    console.log(line(row.name, row.verdict, row.score, row.session, row.audit, row.ok ? 'ok' : 'MISMATCH'));
  }
}

async function main() {
  const engine = startArbiter();
  const results = {};
  for (const setName of ['public', 'hidden']) {
    results[setName] = [];
    for (const fixture of EXPECTATIONS.sets[setName].fixtures) {
      results[setName].push(await runFixture(engine, setName, fixture));
    }
  }
  await engine.send({ op: 'quit' });
  await engine.exited;

  printTable('public fixture', results.public);
  printTable('hidden fixture', results.hidden);

  const all = [...results.public, ...results.hidden];
  const bad = all.filter((r) => !r.ok);
  console.log('');
  if (problems.length > 0) {
    console.log('MISMATCH DETAIL');
    for (const problem of problems) console.log('  ' + problem);
    console.log('');
  }
  console.log(bad.length === 0
    ? 'all ' + all.length + ' fixtures match what they were built to prove'
    : bad.length + ' of ' + all.length + ' fixtures do not match');

  fs.rmSync(WORK, { recursive: true, force: true });
  process.exit(bad.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
