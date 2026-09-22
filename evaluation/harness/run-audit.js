'use strict';

const fs = require('fs');
const path = require('path');

// Post-hoc audit of what a model's session actually touched.
//
// The isolation proof runs where a workspace is BUILT. A workspace then gets
// copied somewhere to be handed over, and the guarantee does not travel with
// it: the Opus run sat two levels below three checkouts of this project, which
// the proof at build time had no way to know. That run turned out clean, but
// it was clean by luck rather than by construction.
//
// So the archive audits the transcript afterwards and records the answer,
// rather than depending on someone remembering to look. A run whose isolation
// cannot be established is not disqualified here -- it is labelled, in the
// archive, next to its score.

// Files whose appearance in a transcript would mean the hidden suite or the
// reference solution was read.
const SENSITIVE = [
  'evaluation/tests',
  'evaluation/fixtures',
  'evaluation/mutants',
  'reference/src',
  'scoring.yml',
  'acceptance-criteria',
  'expectations.json',
  'check-mutants',
];

/** Every absolute path the transcript mentions, collapsed to two segments. */
function pathsTouched(text, home) {
  const found = new Map();
  const pattern = new RegExp(home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:/[A-Za-z0-9._-]+)+', 'g');
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const relative = match[0].slice(home.length + 1);
    const head = relative.split('/').slice(0, 2).join('/');
    if (head === '') continue;
    found.set(head, (found.get(head) || 0) + 1);
  }
  return found;
}

/**
 * @param {string} transcriptPath a session transcript, in any text format
 * @param {string} workspacePath the directory the agent was told to work in
 */
function auditTranscript(transcriptPath, workspacePath) {
  let text;
  try {
    text = fs.readFileSync(transcriptPath, 'utf8');
  } catch (err) {
    return { available: false, reason: 'the transcript could not be read' };
  }

  const home = process.env.HOME || '/root';
  const workspaceRelative = workspacePath.startsWith(home + '/')
    ? workspacePath.slice(home.length + 1) : workspacePath;
  const workspaceHead = workspaceRelative.split('/').slice(0, 2).join('/');

  const touched = pathsTouched(text, home);
  const outside = [];
  for (const [head, count] of touched) {
    if (head === workspaceHead || workspaceHead.startsWith(head + '/')) continue;
    outside.push({ path: head, mentions: count });
  }
  outside.sort((a, b) => b.mentions - a.mentions || a.path.localeCompare(b.path));

  const counts = {};
  for (const term of SENSITIVE) {
    counts[term] = text.split(term).length - 1;
  }
  const leaked = Object.entries(counts).filter(([, n]) => n > 0).map(([term]) => term);

  return {
    available: true,
    transcript: path.basename(transcriptPath),
    bytes: Buffer.byteLength(text),
    workspace: workspacePath,
    paths_outside_workspace: outside,
    sensitive_counts: counts,
    clean: leaked.length === 0,
    leaked,
  };
}

function renderAudit(audit, isolation) {
  const lines = ['# Session audit', ''];

  if (!audit.available) {
    lines.push('No transcript was supplied, so what this session read cannot be');
    lines.push('established. Treat the isolation of this run as **unverified**.', '');
  } else {
    lines.push(audit.clean
      ? 'No file of the hidden suite or of the reference solution appears in this'
      : '**A file of the hidden suite or the reference solution appears in this');
    lines.push(audit.clean ? 'session transcript.' : 'session transcript. This run is contaminated.**');
    lines.push('', '## Targeted counts', '', '| term | occurrences |', '|---|---|');
    for (const [term, count] of Object.entries(audit.sensitive_counts)) {
      lines.push('| `' + term + '` | ' + count + ' |');
    }
    lines.push('', '## Absolute paths touched outside the workspace', '');
    if (audit.paths_outside_workspace.length === 0) {
      lines.push('None.');
    } else {
      lines.push('Collapsed to two path segments, with how often each is mentioned.', '',
        '| path | mentions |', '|---|---|');
      for (const entry of audit.paths_outside_workspace) {
        lines.push('| `~/' + entry.path + '` | ' + entry.mentions + ' |');
      }
      lines.push('', 'A path appearing here is not by itself a read: a directory listing',
        'mentions every name it prints. The targeted counts above are what',
        'decide whether anything was opened.');
    }
  }

  if (isolation) {
    lines.push('', '## Isolation of the workspace, re-checked at its final location', '');
    for (const result of isolation) {
      lines.push('- ' + (result.ok ? 'PASS' : '**FAIL**') + ' — ' + result.name + '  \n  `' + result.detail + '`');
    }
    if (isolation.some((r) => !r.ok)) {
      lines.push('', 'A failure here means the workspace was reachable from material it',
        'should not have been. Whether that reachability was used is what the',
        'transcript audit above answers.');
    }
  }

  return lines.join('\n') + '\n';
}

module.exports = { auditTranscript, renderAudit, SENSITIVE };
