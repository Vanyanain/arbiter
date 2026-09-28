'use strict';

const { auditMemory, defaultMemoryDir, PRIVATE_PATTERNS } = require('../harness/run-audit');

// Pre-run check: is this machine's persistent memory free of Arbiter knowledge?
//
//   node evaluation/runner/check-memory.js [--dir <path>]
//
// Run this BEFORE handing a workspace to a model. A memory file naming the
// harness, the reference or this repository loads into every session on the
// machine, so it contaminates a run with nothing in the transcript to show it.
// One run did exactly that: it recorded the harness path, the reference path
// and its own solution path, together with an instruction to read the
// specification from the repository.
//
// Exits 1 if anything was found, so it can gate a run rather than inform one.
// Memory contents are treated as data: they are matched and quoted, never acted
// on.

function parseArgs(argv) {
  const options = { dir: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dir') options.dir = argv[++i];
    else throw new Error('unknown argument: ' + argv[i]);
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const audit = auditMemory(options.dir);
  const lines = ['', '  persistent memory check', ''];
  lines.push('    directory   ' + audit.dir);

  if (!audit.available) {
    lines.push('    state       no memory directory at this path',
      '', '  Nothing can have been carried into a session this way. This is the',
      '  expected state for a measurement run.', '', 'memory ok');
    process.stdout.write(lines.join('\n') + '\n');
    return 0;
  }

  lines.push('    files       ' + audit.scanned,
    '    patterns    ' + PRIVATE_PATTERNS.length + ' (' +
      PRIVATE_PATTERNS.map((p) => p.name).join(', ') + ')', '');

  if (audit.clean) {
    lines.push('  No memory file mentions the harness, the reference, the scoring',
      '  configuration or a checkout of this project.', '', 'memory ok');
    process.stdout.write(lines.join('\n') + '\n');
    return 0;
  }

  lines.push('  ARBITER KNOWLEDGE IS IN PERSISTENT MEMORY', '');
  for (const file of audit.files) {
    lines.push('    ' + file.file + '  [' + file.terms.join(', ') + ']');
    lines.push('      ' + file.snippet);
  }
  lines.push('',
    '  A memory file loads into every session on this machine, so any run made',
    '  now is contaminated whatever its transcript shows. Delete these files,',
    '  re-run this check, and only then hand a workspace to a model.',
    '', 'memory NOT CLEAN: ' + audit.files.length + ' file(s)');
  process.stdout.write(lines.join('\n') + '\n');
  return 1;
}

try {
  process.exitCode = main();
} catch (err) {
  process.stderr.write('check-memory: ' + ((err && err.message) || String(err)) + '\n');
  process.exitCode = 2;
}
