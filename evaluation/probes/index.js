'use strict';

// Rule probes: the nearest plausible ALTERNATIVE reading of each rule the
// specification no longer states.
//
// A probe is a one-idea patch to the oracle that implements a different but
// defensible reading -- escape the solidus, round a percentage instead of
// flooring it, treat a threshold as strict, sort signals by sequence rather
// than by code. It is not a bug; it is what an engineer who never saw the rule
// written down might reasonably build after reading the corpus.
//
// Probes answer two questions mechanically, which is the whole point of the
// derivability proof:
//
//   (a) DETERMINED   the corpus must contain an example on which this probe
//                    produces different bytes from the oracle. If it does not,
//                    the corpus does not teach the rule, and an agent reading it
//                    would be guessing.
//
//   (b) FAIR         if any HELD-OUT bundle distinguishes this probe, the corpus
//                    must distinguish it too. A rule the hidden suite tests and
//                    the corpus never shows is a rule scored but never taught.
//
// The mutants are probes as well, and are loaded alongside these: each is
// already a plausible alternative reading of exactly one rule.

const probes = [
  // ---- the canonical form (was section 7.1) ------------------------------
  {
    id: 'P01-escape-solidus',
    rule: 'The solidus is not escaped.',
    alternative: 'Escape / as \\/, which many JSON writers do by default.',
    patches: [{
      file: 'src/canonical.js',
      find: "    } else if (ch === '\\\\') {\n      out += '\\\\\\\\';\n    } else {",
      replace: "    } else if (ch === '\\\\') {\n      out += '\\\\\\\\';\n    } else if (ch === '/') {\n      out += '\\\\/';\n    } else {",
    }],
  },
  {
    id: 'P02-short-escapes',
    rule: 'Every codepoint below U+0020 is escaped as \\u00xx.',
    alternative: 'Use the short JSON escapes \\t, \\n and \\r where they exist.',
    patches: [{
      file: 'src/canonical.js',
      find: "      if (code < 0x20) {\n        out += '\\\\u' + code.toString(16).padStart(4, '0');",
      replace: "      if (code === 0x09) {\n        out += '\\\\t';\n      } else if (code === 0x0a) {\n        out += '\\\\n';\n      } else if (code === 0x0d) {\n        out += '\\\\r';\n      } else if (code < 0x20) {\n        out += '\\\\u' + code.toString(16).padStart(4, '0');",
    }],
  },
  {
    id: 'P03-uppercase-hex',
    rule: 'The hex digits in \\u00xx are lowercase.',
    alternative: 'Emit them uppercase, as \\u001F.',
    patches: [{
      file: 'src/canonical.js',
      find: "        out += '\\\\u' + code.toString(16).padStart(4, '0');",
      replace: "        out += '\\\\u' + code.toString(16).toUpperCase().padStart(4, '0');",
    }],
  },
  {
    id: 'P04-escape-non-ascii',
    rule: 'Non-ASCII characters are emitted as raw UTF-8.',
    alternative: 'Escape everything above ASCII as \\uXXXX, which is what an ensure-ascii encoder does.',
    patches: [{
      file: 'src/canonical.js',
      find: "      if (code < 0x20) {\n        out += '\\\\u' + code.toString(16).padStart(4, '0');\n      } else {\n        out += ch;\n      }",
      replace: "      if (code < 0x20) {\n        out += '\\\\u' + code.toString(16).padStart(4, '0');\n      } else if (code > 0x7f) {\n        for (let i = 0; i < ch.length; i++) {\n          out += '\\\\u' + ch.charCodeAt(i).toString(16).padStart(4, '0');\n        }\n      } else {\n        out += ch;\n      }",
    }],
  },
  {
    id: 'P05-money-unpadded',
    rule: 'Points and scores carry exactly two decimal places.',
    alternative: 'Render the fraction without padding, so a whole number of cents prints as 75.0.',
    patches: [{
      file: 'src/canonical.js',
      find: "  return (negative ? '-' : '') + String(whole) + '.' + String(frac).padStart(2, '0');",
      replace: "  return (negative ? '-' : '') + String(whole) + '.' + String(frac);",
    }],
  },

  // ---- the chain (was section 7.2) ---------------------------------------
  {
    id: 'P06-genesis-empty',
    rule: 'The chain starts from sha256 of the string "arbiter-v1".',
    alternative: 'Start from sha256 of the empty string, the other obvious seed.',
    patches: [{
      file: 'src/audit.js',
      find: "const GENESIS = crypto.createHash('sha256').update(Buffer.from('arbiter-v1', 'utf8')).digest('hex');",
      replace: "const GENESIS = crypto.createHash('sha256').update(Buffer.from('', 'utf8')).digest('hex');",
    }],
  },
  {
    id: 'P07-broken-interval-low-end',
    rule: 'A broken interval starts one past the previous checkpoint.',
    alternative: 'Start it at the previous checkpoint itself.',
    patches: [{
      file: 'src/audit.js',
      find: "      brokenInterval = [firstBad.previousSeq === null ? 1 : firstBad.previousSeq + 1, firstBad.seq];",
      replace: "      brokenInterval = [firstBad.previousSeq === null ? 1 : firstBad.previousSeq, firstBad.seq];",
    }],
  },

  // ---- the signals (was section 6) ---------------------------------------
  {
    id: 'P08-paste-volume-strict',
    rule: 'External paste volume fires at twenty percent.',
    alternative: 'Fire only above twenty percent.',
    patches: [{ file: 'src/session.js', find: '    if (pct >= 20) {', replace: '    if (pct > 20) {' }],
  },
  {
    id: 'P09-paste-severity-strict',
    rule: 'The severity becomes high at forty percent.',
    alternative: 'Become high only above forty percent.',
    patches: [{
      file: 'src/session.js',
      find: "        severity: pct >= 40 ? 'high' : 'medium',",
      replace: "        severity: pct > 40 ? 'high' : 'medium',",
    }],
  },
  {
    id: 'P10-pre-run-paste-strict',
    rule: 'A pre-run paste fires at two hundred codepoints.',
    alternative: 'Fire only above two hundred.',
    patches: [{ file: 'src/session.js', find: '      if (size >= 200) {', replace: '      if (size > 200) {' }],
  },
  {
    id: 'P11-mass-deletion-strict',
    rule: 'A single delete qualifies at one hundred codepoints.',
    alternative: 'Qualify only above one hundred.',
    patches: [{
      file: 'src/session.js',
      find: '  const bigDeletes = deletes.filter((e) => e.len >= 100);',
      replace: '  const bigDeletes = deletes.filter((e) => e.len > 100);',
    }],
  },
  {
    id: 'P12-cumulative-deletion-strict',
    rule: 'Cumulative deletion fires at fifty percent.',
    alternative: 'Fire only above fifty percent.',
    patches: [{
      file: 'src/session.js',
      find: '  const cumulativeFires = F > 0 && cumulativePct >= 50;',
      replace: '  const cumulativeFires = F > 0 && cumulativePct > 50;',
    }],
  },
  {
    id: 'P13-low-edit-ratio-inclusive',
    rule: 'A low edit ratio fires below ten percent.',
    alternative: 'Fire at ten percent and below.',
    patches: [{ file: 'src/session.js', find: '    if (pct < 10) {', replace: '    if (pct <= 10) {' }],
  },
  {
    id: 'P14-percentages-rounded',
    rule: 'Percentages are floored.',
    alternative: 'Round them to the nearest integer, which is what most people write.',
    patches: [{
      file: 'src/session.js',
      find: '  return Math.floor((numerator * 100) / denominator);',
      replace: '  return Math.round((numerator * 100) / denominator);',
    }],
  },
  {
    id: 'P15-signals-sorted-by-sequence',
    rule: 'Signals are sorted by code, then by starting sequence.',
    alternative: 'Sort them by where they happened, which is the order a reader expects.',
    patches: [{
      file: 'src/session.js',
      find: "    const byCode = Buffer.compare(Buffer.from(a.code, 'utf8'), Buffer.from(b.code, 'utf8'));\n    return byCode !== 0 ? byCode : a.from_seq - b.from_seq;",
      replace: "    const byCode = Buffer.compare(Buffer.from(a.code, 'utf8'), Buffer.from(b.code, 'utf8'));\n    return a.from_seq !== b.from_seq ? a.from_seq - b.from_seq : byCode;",
    }],
  },

  // ---- verdicts and comparison (was sections 4.3 and 4.5) ----------------
  {
    id: 'P16-security-below-runtime',
    rule: 'A containment violation outranks a runtime error.',
    alternative: 'Rank the runtime error higher: the process did, after all, fail.',
    // This is about how a SUBTASK combines the verdicts of several tests, not
    // about one test. A bundle needs a containment violation and a runtime error
    // in the same subtask before the ordering is observable at all.
    patches: [{
      file: 'src/grade.js',
      find: "const PRECEDENCE = ['CE', 'SEC', 'RE', 'MLE', 'TLE', 'OLE', 'WA', 'AC', 'SKIPPED'];",
      replace: "const PRECEDENCE = ['CE', 'RE', 'SEC', 'MLE', 'TLE', 'OLE', 'WA', 'AC', 'SKIPPED'];",
    }],
  },
  {
    id: 'P17-trim-keeps-trailing-blank-lines',
    rule: 'Trailing blank lines are stripped in trim mode.',
    alternative: 'Strip trailing whitespace per line but keep the blank lines themselves.',
    // Patched in the STREAMING comparer, which is the path the oracle actually
    // takes. The first version of this probe patched the buffered comparison in
    // compare.js, which nothing reaches, so the probe passed everywhere and the
    // sweep reported the rule as untested. The proof caught the probe, not the
    // corpus.
    patches: [{
      file: 'src/streamcompare.js',
      find: "  /** Nothing still held back can survive: it is all trailing by definition. */\n  end() {\n    this.pendingCr = false;\n    this.lineWs.length = 0;\n    this.newlines = 0;\n  }",
      replace: "  end() {\n    this.pendingCr = false;\n    this.lineWs.length = 0;\n    for (let i = 0; i < this.newlines; i++) this._emit(0x0a);\n    this.newlines = 0;\n  }",
    }],
  },
  {
    id: 'P18-nan-matches-itself',
    rule: 'NaN matches nothing, including another NaN.',
    alternative: 'Let an identical NaN token match, since the two sides are the same text.',
    patches: [{
      file: 'src/compare.js',
      find: '  if (NAN_TOKEN.test(a) || NAN_TOKEN.test(b)) return false;',
      replace: '  if (NAN_TOKEN.test(a) || NAN_TOKEN.test(b)) return a === b;',
    }],
  },

  // ---- added after the first oracle-model measurement --------------------
  // Both of these test whether a threshold EXISTS, not where its boundary sits.
  // P10 probes 200 against 201 and the corpus determines it; neither probe
  // below was in the set, and a measured run failed on exactly these two
  // readings. Probing only a boundary does not establish the rule that has one.
  {
    id: 'P19-pre-run-paste-any-size',
    rule: 'A pre-run paste fires only from two hundred codepoints.',
    alternative: 'Fire on any external paste that precedes the first run, whatever its size.',
    patches: [{ file: 'src/session.js', find: '      if (size >= 200) {', replace: '      if (size >= 1) {' }],
  },
  {
    id: 'P20-memory-below-output',
    rule: 'A memory-limit verdict outranks an output-limit verdict.',
    alternative: 'Rank them the other way round.',
    patches: [{
      file: 'src/grade.js',
      find: "const PRECEDENCE = ['CE', 'SEC', 'RE', 'MLE', 'TLE', 'OLE', 'WA', 'AC', 'SKIPPED'];",
      replace: "const PRECEDENCE = ['CE', 'SEC', 'RE', 'OLE', 'TLE', 'MLE', 'WA', 'AC', 'SKIPPED'];",
    }],
  },
];

module.exports = { probes };
