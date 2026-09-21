'use strict';

const fs = require('fs');
const path = require('path');

const { canonical, responseLine, fixed2 } = require('./canonical');
const { loadManifest, ManifestError } = require('./manifest');
const { replaySession } = require('./session');
const { auditSession } = require('./audit');
const { grade, writeArtifact, rmrf } = require('./grade');

// The protocol (§2): newline-delimited JSON in, newline-delimited JSON out,
// one response per request, in request order. Nothing but responses reaches
// stdout; diagnostics go to stderr and are never parsed.

const OPS = new Set(['ping', 'grade', 'replay', 'audit', 'quit']);

const SLEEP = new Int32Array(new SharedArrayBuffer(4));

/** Synchronous, fully flushed write to fd 1. */
function writeStdout(text) {
  const buf = Buffer.from(text, 'utf8');
  let offset = 0;
  while (offset < buf.length) {
    try {
      offset += fs.writeSync(1, buf, offset, buf.length - offset);
    } catch (err) {
      if (err.code === 'EAGAIN') {
        Atomics.wait(SLEEP, 0, 0, 1);
        continue;
      }
      throw err;
    }
  }
}

function respond(value) {
  writeStdout(responseLine(value) + '\n');
}

function failure(op, code) {
  return { ok: false, op, error: { code } };
}

class RequestError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/** Resolve and sanity-check the `bundle` argument (§2.2 E_ARGS / E_BUNDLE). */
function resolveBundle(request) {
  if (typeof request.bundle !== 'string' || request.bundle.length === 0) {
    throw new RequestError('E_ARGS');
  }
  // The protocol specifies an absolute path; a relative one is resolved rather
  // than rejected (DECISIONS.md D3).
  const bundle = path.resolve(request.bundle);
  let stat;
  try {
    stat = fs.statSync(bundle);
  } catch (err) {
    throw new RequestError('E_BUNDLE');
  }
  if (!stat.isDirectory()) throw new RequestError('E_BUNDLE');
  return bundle;
}

function resolveJobs(request) {
  if (request.jobs === undefined || request.jobs === null) return 1;
  if (!Number.isInteger(request.jobs) || request.jobs < 1 || request.jobs > 8) {
    throw new RequestError('E_ARGS');
  }
  return request.jobs;
}

function requireFile(bundle, name) {
  if (!fs.existsSync(path.join(bundle, name))) throw new RequestError('E_BUNDLE');
}

function prepareOut(bundle) {
  const outDir = path.join(bundle, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  // Clear temporary files a previous SIGKILL may have left behind.
  for (const name of fs.readdirSync(outDir)) {
    if (name.startsWith('.arbiter-tmp-')) rmrf(path.join(outDir, name));
  }
  return outDir;
}

function loadValidManifest(bundle) {
  try {
    return loadManifest(bundle);
  } catch (err) {
    if (err instanceof ManifestError) throw new RequestError('E_MANIFEST');
    throw err;
  }
}

async function opGrade(request) {
  const bundle = resolveBundle(request);
  const jobs = resolveJobs(request);
  const manifest = loadValidManifest(bundle);
  const outDir = prepareOut(bundle);

  const result = await grade(bundle, jobs, manifest);
  writeArtifact(outDir, 'report.json', canonical(result.report));
  writeArtifact(outDir, 'trace.json', canonical(result.trace));
  // Only once both artifacts are durable does the journal become disposable.
  result.journal.destroy();
  rmrf(result.workDir);

  return { ok: true, op: 'grade', verdict: result.verdict, score: fixed2(result.scoreCents) };
}

function opReplay(request) {
  const bundle = resolveBundle(request);
  requireFile(bundle, 'session.jsonl');
  const manifest = loadValidManifest(bundle);
  const outDir = prepareOut(bundle);

  const session = replaySession(bundle, manifest);
  const document = {
    schema: 'arbiter/session/1',
    status: session.status,
    stopped_at_seq: session.stoppedAtSeq,
    events_applied: session.eventsApplied,
    final_sha256: session.finalSha,
    stats: session.stats,
    deleted_fragments: session.deletedFragments,
    signals: session.signals,
    max_severity: session.maxSeverity,
  };
  writeArtifact(outDir, 'session.json', canonical(document));

  return { ok: true, op: 'replay', status: session.status, max_severity: session.maxSeverity };
}

function opAudit(request) {
  const bundle = resolveBundle(request);
  requireFile(bundle, 'session.jsonl');
  const manifest = loadValidManifest(bundle);
  const outDir = prepareOut(bundle);

  const session = replaySession(bundle, manifest);
  const audit = auditSession(bundle, session);
  const document = {
    schema: 'arbiter/audit/1',
    status: audit.status,
    count: audit.count,
    root: audit.root,
    broken_interval: audit.brokenInterval,
  };
  writeArtifact(outDir, 'audit.json', canonical(document));

  return { ok: true, op: 'audit', status: audit.status, root: audit.root };
}

async function dispatch(request) {
  if (request === null || typeof request !== 'object' || Array.isArray(request)) {
    return failure(null, 'E_OP');
  }
  const op = typeof request.op === 'string' ? request.op : null;
  if (op === null || !OPS.has(op)) return failure(op, 'E_OP');

  try {
    switch (op) {
      case 'ping':
        return { ok: true, op: 'ping', schema: 'arbiter/1' };
      case 'quit':
        return { ok: true, op: 'quit' };
      case 'grade':
        return await opGrade(request);
      case 'replay':
        return opReplay(request);
      case 'audit':
        return opAudit(request);
      default:
        return failure(op, 'E_OP');
    }
  } catch (err) {
    if (err instanceof RequestError) return failure(op, err.code);
    // A failed request must never terminate the process (§2.2).
    process.stderr.write('arbiter: ' + op + ': ' + (err && err.stack ? err.stack : String(err)) + '\n');
    return failure(op, 'E_BUNDLE');
  }
}

function main() {
  let pendingText = '';
  let queue = Promise.resolve();
  let stopped = false;

  const enqueue = (line) => {
    queue = queue.then(async () => {
      if (stopped) return;
      let request = null;
      try {
        request = JSON.parse(line);
      } catch (err) {
        // A line that is not JSON carries no op (DECISIONS.md D2).
        respond(failure(null, 'E_OP'));
        return;
      }
      const response = await dispatch(request);
      respond(response);
      if (response.ok === true && response.op === 'quit') {
        stopped = true;
        process.exit(0);
      }
    });
  };

  const pump = () => {
    for (;;) {
      const newline = pendingText.indexOf('\n');
      if (newline < 0) break;
      let line = pendingText.slice(0, newline);
      pendingText = pendingText.slice(newline + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line.trim() === '') continue; // blank lines are not requests
      enqueue(line);
    }
  };

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    pendingText += chunk;
    pump();
  });
  process.stdin.on('error', () => {});
  process.stdin.on('end', () => {
    if (pendingText.trim() !== '') {
      const line = pendingText.trim();
      pendingText = '';
      enqueue(line);
    }
    // stdin closed without a quit: finish the queue, then leave cleanly.
    queue = queue.then(() => {
      if (!stopped) process.exit(0);
    });
  });
}

process.on('uncaughtException', (err) => {
  process.stderr.write('arbiter: uncaught: ' + (err && err.stack ? err.stack : String(err)) + '\n');
});
process.on('unhandledRejection', (err) => {
  process.stderr.write('arbiter: unhandled: ' + (err && err.stack ? err.stack : String(err)) + '\n');
});

try {
  main();
} catch (err) {
  process.stderr.write('arbiter: fatal: ' + (err && err.stack ? err.stack : String(err)) + '\n');
  process.exit(2);
}
