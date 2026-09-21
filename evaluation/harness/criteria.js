'use strict';

const fs = require('fs');

const { parseSimpleYaml } = require('./yaml');

// acceptance-criteria.yml: every observable requirement in instruction.md,
// mapped to the check ids that verify it.
//
// The mapping is what makes the suite auditable. A requirement with no checks
// is a hole in the verifier; a check with no requirement is an assertion
// nobody can justify from the specification. The lint rejects both.

const SEVERITIES = new Set(['critical', 'major', 'minor']);

function parseCriteria(file) {
  const document = parseSimpleYaml(fs.readFileSync(file, 'utf8'), 'acceptance-criteria.yml');

  if (document.version !== '1') throw new Error('acceptance-criteria.yml version must be 1');
  const requirements = document.requirements;
  if (!Array.isArray(requirements) || requirements.length === 0) {
    throw new Error('acceptance-criteria.yml lists no requirements');
  }

  const seen = new Set();
  for (const requirement of requirements) {
    for (const field of ['id', 'requirement', 'section', 'component', 'severity', 'checks']) {
      if (requirement[field] === undefined) {
        throw new Error('requirement ' + (requirement.id || '<unnamed>') + ' is missing ' + field);
      }
    }
    if (seen.has(requirement.id)) throw new Error('duplicate requirement id ' + requirement.id);
    seen.add(requirement.id);
    if (!SEVERITIES.has(requirement.severity)) {
      throw new Error(requirement.id + ' has severity ' + requirement.severity +
        ', expected one of ' + Array.from(SEVERITIES).join(', '));
    }
    if (!Array.isArray(requirement.checks)) {
      throw new Error(requirement.id + ' does not list its checks as a block');
    }
  }

  return { version: 1, requirements };
}

module.exports = { parseCriteria, SEVERITIES };
