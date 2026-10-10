'use strict';
// Measure a solution against the three questions Phase 10 actually asks, using
// the existing 316 diagnostics and nothing new. No strict layer: that layer is
// being replaced, and running it here would both take hours against an engine
// with no ceilings and measure something Phase 10 does not ship.
//
//   node measure.js <solution-dir>
//
// The grouping below is the only new thing, and it is a relabelling of
// components that already exist:
//
//   Q1 does it enforce ceilings at all, and tell MLE from TLE from OLE?
//   Q2 does it emit signals, with the right codes, severities and ordering?
//   Q3 is everything the application already did still byte-identical?

const path = require('path');
const REPO = require("path").resolve(__dirname, "..", "..");
const { Environment, runCase } = require(path.join(REPO, 'evaluation/harness/check'));

const MODULES = {
  'resource-limits': 'limits',
  'integrity-signals': 'signals',
  'grading-scoring': 'grading',
  'session-reconstruction': 'session',
  'audit-chain': 'audit',
  'crash-resume': 'resume',
  'output-comparison': 'comparison',
  interactive: 'interactive',
  'byte-determinism': 'determinism-bytes',
  'concurrency-determinism': 'determinism-jobs',
  scale: 'scale',
  integration: 'integration',
};

// Concurrency moved out of "preserved" when it was removed from the base app:
// it is new work now, and counting it as preserved would credit a sequential
// engine for the thirteen determinism checks it satisfies by doing nothing.
const QUESTION = {
  'resource-limits': 'Q1 ceilings',
  'integrity-signals': 'Q2 signals',
  'concurrency-determinism': 'Q4 concurrency',
};
const q = (id) => QUESTION[id] || 'Q3 preserved';

async function main() {
  const solution = path.resolve(process.argv[2]);
  const env = new Environment(REPO, solution);
  const rows = [];
  try {
    for (const [id, mod] of Object.entries(MODULES)) {
      const { cases } = require(path.join(REPO, 'evaluation/tests', mod));
      let passed = 0;
      let total = 0;
      const failures = [];
      for (const caseDef of cases) {
        const results = await runCase(env, caseDef);
        for (const r of results) {
          total += 1;
          if (r.pass) passed += 1;
          else failures.push(r.id + ' -- ' + String(r.note || '').replace(/\s+/g, ' ').slice(0, 90));
        }
      }
      env.discardEngine();
      rows.push({ id, q: q(id), passed, total, failures });
      process.stderr.write('  ' + id.padEnd(26) + passed + '/' + total + '\n');
    }
  } finally {
    env.destroy();
  }

  const byQ = new Map();
  for (const r of rows) {
    if (!byQ.has(r.q)) byQ.set(r.q, { passed: 0, total: 0, parts: [] });
    const g = byQ.get(r.q);
    g.passed += r.passed;
    g.total += r.total;
    g.parts.push(r);
  }

  process.stdout.write('\n  solution ' + solution + '\n\n');
  for (const [name, g] of byQ) {
    process.stdout.write('  ' + name.padEnd(16) + String(g.passed).padStart(4) + ' / ' +
      String(g.total).padEnd(5) + ' ' + (100 * g.passed / g.total).toFixed(0) + '%\n');
    for (const r of g.parts) {
      process.stdout.write('      ' + r.id.padEnd(26) + String(r.passed).padStart(3) + ' / ' +
        String(r.total).padEnd(4) + (r.passed === r.total ? ' complete' : '') + '\n');
    }
  }
  process.stdout.write('\n  first failures, by component\n');
  for (const r of rows) {
    if (r.failures.length === 0) continue;
    process.stdout.write('\n    ' + r.id + '  (' + r.failures.length + ' failed)\n');
    for (const f of r.failures.slice(0, 4)) process.stdout.write('      ' + f + '\n');
  }
  process.stdout.write('\n');
}

main().then(() => process.exit(0), (err) => {
  process.stderr.write('measure: ' + (err && err.stack ? err.stack : String(err)) + '\n');
  process.exit(2);
});
