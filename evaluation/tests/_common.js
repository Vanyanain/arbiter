'use strict';

const { testEntry, subtaskEntry, moneyLiterals } = require('../harness/check');

// Shared helpers for the check modules. Everything here reads only what a
// solution wrote to disk or answered on stdout.

/** Grade a bundle and hand back the response plus the artifacts it produced. */
async function graded(ctx, options) {
  const opts = options || {};
  const bundle = opts.bundle || ctx.bundle;
  const { body, line } = await ctx.grade(Object.assign({}, opts, { bundle }), opts.engine);
  const reportText = ctx.textOrNull('report.json', bundle);
  const traceText = ctx.textOrNull('trace.json', bundle);
  return {
    body,
    line,
    bundle,
    reportText,
    traceText,
    report: reportText === null ? null : JSON.parse(reportText),
    trace: traceText === null ? null : JSON.parse(traceText),
    money: reportText === null ? {} : moneyLiterals(reportText),
    test: (id) => testEntry(reportText === null ? null : JSON.parse(reportText), id),
  };
}

async function replayed(ctx, bundle) {
  const target = bundle || ctx.bundle;
  const { body, line } = await ctx.replay(target);
  const text = ctx.textOrNull('session.json', target);
  return { body, line, text, session: text === null ? null : JSON.parse(text) };
}

async function audited(ctx, bundle) {
  const target = bundle || ctx.bundle;
  const { body, line } = await ctx.audit(target);
  const text = ctx.textOrNull('audit.json', target);
  return { body, line, text, audit: text === null ? null : JSON.parse(text) };
}

/** Assert a whole test entry at once: verdict, reason, exit_code, signal. */
function checkTest(ctx, run, id, name, expected) {
  const entry = run.test(id);
  if (entry === null) {
    ctx.fail(name, 'test ' + id + ' is absent from report.json');
    return;
  }
  const actual = {};
  for (const field of Object.keys(expected)) actual[field] = entry[field];
  ctx.eq(name, actual, expected);
}

module.exports = { graded, replayed, audited, checkTest, testEntry, subtaskEntry, moneyLiterals };
