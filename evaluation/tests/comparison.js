'use strict';

const { graded } = require('./_common');

// Output comparison (section 4.5).
//
// Every fixture here runs the same echo submission, so the test input IS the
// produced output and the .out file is the expectation. That isolates the
// comparison rule from everything else about grading.

const COMPONENT = 'output-comparison';

/** One case per mode: a named check per test, plus the resulting score. */
function modeCase(id, fixture, expectations, score) {
  return {
    component: COMPONENT,
    id,
    set: 'hidden',
    fixture,
    timeoutMs: 120000,
    checks: expectations.map(([name]) => name).concat(['score']),
    async run(ctx) {
      const run = await graded(ctx);
      for (const [name, testId, verdict] of expectations) {
        const entry = run.test(testId);
        ctx.eq(name, entry && entry.verdict, verdict);
      }
      ctx.eq('score', run.money.__score, score);
    },
  };
}

const cases = [
  modeCase('exact', 'compare-exact', [
    ['byte_equal', 't1', 'AC'],
    ['missing_trailing_newline', 't2', 'WA'],
    ['extra_blank_line', 't3', 'WA'],
    ['trailing_space', 't4', 'WA'],
    ['carriage_return', 't5', 'WA'],
  ], '20.00'),

  modeCase('trim', 'compare-trim', [
    ['crlf_normalised', 't1', 'AC'],
    ['trailing_whitespace_stripped', 't2', 'AC'],
    ['trailing_blank_lines_stripped', 't3', 'AC'],
    ['trailing_newline_immaterial', 't4', 'AC'],
    ['leading_whitespace_kept', 't5', 'WA'],
    ['content_still_compared', 't6', 'WA'],
  ], '66.67'),

  modeCase('tokens', 'compare-tokens', [
    ['whitespace_runs_collapse', 't1', 'AC'],
    ['newlines_are_whitespace', 't2', 'AC'],
    ['token_count_matters', 't3', 'WA'],
    ['token_order_matters', 't4', 'WA'],
    ['tokens_compared_as_text', 't5', 'WA'],
  ], '40.00'),

  modeCase('float', 'compare-float', [
    ['within_absolute_tolerance', 't1', 'AC'],
    ['within_relative_tolerance', 't2', 'AC'],
    ['negative_zero_matches_zero', 't3', 'AC'],
    ['infinity_matches_itself', 't4', 'AC'],
    ['infinity_sign_matters', 't5', 'WA'],
    ['nan_matches_nothing', 't6', 'WA'],
    ['non_numeric_compared_exactly', 't7', 'AC'],
    ['outside_tolerance', 't8', 'WA'],
    ['token_count_matters', 't9', 'WA'],
  ], '55.56'),
];

module.exports = { cases };
