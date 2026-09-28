'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const { parseScoring } = require('../harness/scoring');
const { parseCriteria } = require('../harness/criteria');
const { treeDigest } = require('./lib/fixtures');
const { auditTranscript, auditMemory, renderAudit } = require('../harness/run-audit');
const { proveIsolation } = require('./generate');

// Score one model's solution and archive the evidence.
//
//   node evaluation/runner/score-model.js --label <id> --model <model-id> \
//        --reasoning <setting> --solution <dir> \
//        [--transcript <file>] [--budget "<text>"] [--started <iso-date>]
//
//   node evaluation/runner/score-model.js --compare
//
// Archives under evaluation/proof-of-work/models/<label>/:
//
//   run.json      model id, reasoning setting, date, budget, prompt digest
//   prompt.txt    the exact bytes handed to the model
//   solution/     the tree the model produced
//   transcript.*  the full session transcript, when one is supplied
//   score.txt     the verifier output
//   score.json    the machine-readable result
//   checks.tsv    every check id with pass or fail
//   analysis.md   every failure bucketed into a category, with counts
//
// A score without the prompt, the model id, the reasoning setting, the date
// and the budget is not reproducible evidence, so all five are required and
// --compare refuses to report until the archived prompts are byte-identical.

const REPO = path.resolve(__dirname, '..', '..');
const MODELS = path.join(REPO, 'evaluation', 'proof-of-work', 'models');
const PROMPT = path.join(REPO, 'evaluation', 'model-prompt.txt');

function parseArgs(argv) {
  const options = {
    label: null, model: null, reasoning: null, solution: null,
    transcript: null, budget: null, started: null, workspace: null,
    turns: null, 'wall-minutes': null, 'human-messages': null,
    kind: 'model', compare: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--compare') options.compare = true;
    else if (arg.startsWith('--')) options[arg.slice(2)] = argv[++i];
    else throw new Error('unexpected argument: ' + arg);
  }
  return options;
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Map every check id to the requirement that claims it. */
function buildCriteriaIndex() {
  const criteria = parseCriteria(path.join(REPO, 'evaluation', 'acceptance-criteria.yml'));
  const byCheck = new Map();
  for (const requirement of criteria.requirements) {
    for (const check of requirement.checks) byCheck.set(check, requirement);
  }
  return { criteria, byCheck };
}

function writeChecksTable(file, report, allChecks) {
  const failed = new Map((report.failures || []).map((f) => [f.id, f.note]));
  const rows = ['check\tresult\tnote'];
  for (const id of allChecks) {
    const note = failed.get(id);
    rows.push(id + '\t' + (note === undefined ? 'pass' : 'fail') + '\t' + (note === undefined ? '' : note.replace(/\s+/g, ' ')));
  }
  fs.writeFileSync(file, rows.join('\n') + '\n');
}

function writeAnalysis(file, meta, report, allChecks, index) {
  const failures = report.failures || [];
  const failedIds = new Set(failures.map((f) => f.id));

  // Category = the acceptance-criteria requirement the check verifies. That is
  // the bucketing the suite was built around, so a count here names the rule
  // that was missed rather than the assertion that noticed.
  const byRequirement = new Map();
  const bySeverity = new Map();
  const byComponent = new Map();
  const unmapped = [];

  for (const id of failedIds) {
    const requirement = index.byCheck.get(id);
    const component = id.split('.')[0];
    byComponent.set(component, (byComponent.get(component) || 0) + 1);
    if (requirement === undefined) {
      unmapped.push(id);
      continue;
    }
    if (!byRequirement.has(requirement.id)) byRequirement.set(requirement.id, { requirement, failed: [] });
    byRequirement.get(requirement.id).failed.push(id);
    bySeverity.set(requirement.severity, (bySeverity.get(requirement.severity) || 0) + 1);
  }

  const lines = [
    '# Failure analysis: ' + meta.label,
    '',
    '- model: `' + meta.model + '`, reasoning `' + meta.reasoning + '`',
    '- run on ' + meta.date + ', budget: ' + meta.budget,
    '- score: **' + report.score + '%**',
    '- scenarios: ' + (report.scenarios_passed || 0) + ' of ' + (report.scenarios_total || 0) +
      ' passed  (the score)',
    '- diagnostics: ' + (allChecks.length - failedIds.size) + ' passed, ' + failedIds.size +
      ' failed, ' + allChecks.length + ' total  (not scored)',
    '',
    'The score is the scenarios: one realistic workflow each, PASS or FAIL. The',
    'diagnostics below name what broke inside a failed workflow. Read the root',
    'causes before counting anything: one mistake can fail many workflows.',
    '',
    '## Scored areas',
    '',
    '| area | scenarios passed | scenarios | weight | earned |',
    '|---|---|---|---|---|',
  ];
  for (const group of report.groups || []) {
    const earned = group.total === 0 ? '0.00'
      : ((Number(group.weight) * 100 * group.passed) / group.total).toFixed(2);
    lines.push('| ' + group.id + ' | ' + group.passed + ' | ' + group.total +
      ' | ' + group.weight + ' | ' + earned + ' |');
  }

  const failedScenarios = (report.scenarios || []).filter((x) => !x.pass);
  lines.push('', '## Root causes', '');
  if ((report.root_causes || []).length === 0) {
    lines.push(failedScenarios.length === 0 ? 'None: every scenario passed.'
      : 'No cause was attributed, which should not happen when a scenario failed.');
  } else {
    lines.push(failedScenarios.length + ' of ' + (report.scenarios || []).length +
      ' scenarios failed, on **' + report.root_causes.length + ' distinct cause' +
      (report.root_causes.length === 1 ? '' : 's') + '**.', '',
      '| diagnostic | cause | scenarios it fails | what it says |', '|---|---|---|---|');
    for (const cause of report.root_causes) {
      lines.push('| `' + cause.check + '` | ' + cause.cause + ' | ' + cause.scenarios.length +
        ' | ' + String(cause.note || '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').slice(0, 180) + ' |');
    }
  }

  lines.push('', '## Scenarios that failed', '');
  if (failedScenarios.length === 0) {
    lines.push('None.');
  } else {
    lines.push('| scenario | area | what does not work |', '|---|---|---|');
    for (const scenario of failedScenarios) {
      lines.push('| `' + scenario.id + '` | ' + scenario.group + ' | ' +
        String(scenario.title).replace(/\|/g, '\\|') + ' |');
    }
  }

  lines.push('', '## Diagnostics by area (not scored)', '', '| area | passed | total |', '|---|---|---|');
  for (const diagnostic of report.diagnostics || []) {
    lines.push('| ' + diagnostic.id + ' | ' + diagnostic.passed + ' | ' + diagnostic.total + ' |');
  }

  lines.push('', '## By severity of the requirement missed', '');
  if (bySeverity.size === 0) {
    lines.push('No requirement was missed.');
  } else {
    lines.push('| severity | failed checks |', '|---|---|');
    for (const severity of ['critical', 'major', 'minor']) {
      if (bySeverity.has(severity)) lines.push('| ' + severity + ' | ' + bySeverity.get(severity) + ' |');
    }
  }

  lines.push('', '## By category', '',
    'Each category is one acceptance-criteria requirement. `failed / total` counts the checks',
    'that verify that requirement.', '',
    '| category | severity | component | failed / total | requirement |',
    '|---|---|---|---|---|');
  const ordered = Array.from(byRequirement.values())
    .sort((a, b) => b.failed.length - a.failed.length || a.requirement.id.localeCompare(b.requirement.id));
  for (const { requirement, failed } of ordered) {
    lines.push('| ' + requirement.id + ' | ' + requirement.severity + ' | ' + requirement.component +
      ' | ' + failed.length + ' / ' + requirement.checks.length + ' | ' + requirement.requirement + ' |');
  }
  if (ordered.length === 0) lines.push('| — | — | — | — | nothing failed |');

  if (unmapped.length > 0) {
    lines.push('', '## Unmapped failures', '',
      'These checks failed but no requirement claims them, which is a lint violation:', '');
    for (const id of unmapped) lines.push('- `' + id + '`');
  }

  lines.push('', '## Every failing check', '');
  if (failures.length === 0) {
    lines.push('None.');
  } else {
    for (const failure of failures) {
      const requirement = index.byCheck.get(failure.id);
      lines.push('- `' + failure.id + '` (' + (requirement ? requirement.id : 'unmapped') + ')  ' +
        (failure.note || '').replace(/\s+/g, ' '));
    }
  }

  fs.writeFileSync(file, lines.join('\n') + '\n');
  return { byRequirement, bySeverity, byComponent };
}

function runOne(options) {
  for (const field of ['label', 'model', 'reasoning', 'solution', 'budget']) {
    if (!options[field]) throw new Error('--' + field + ' is required: a score without it is not reproducible evidence');
  }
  const solution = path.resolve(options.solution);
  if (!fs.existsSync(solution)) throw new Error('solution directory not found: ' + solution);
  if (!fs.existsSync(path.join(solution, 'app-setup', 'start.sh'))) {
    process.stderr.write('warning: ' + options.label + ' has no app-setup/start.sh; the liveness gate will fail\n');
  }

  const archive = path.join(MODELS, options.label);
  // Hand-written provenance notes survive a re-archive. Re-scoring a run must
  // not silently destroy the analysis written beside it.
  const keep = new Map();
  for (const name of ['PROVENANCE.md', 'NOTES.md']) {
    try {
      keep.set(name, fs.readFileSync(path.join(archive, name)));
    } catch (err) { /* nothing to preserve */ }
  }
  fs.rmSync(archive, { recursive: true, force: true });
  fs.mkdirSync(archive, { recursive: true });
  for (const [name, body] of keep) fs.writeFileSync(path.join(archive, name), body);

  // The exact bytes handed to the model, archived beside the result.
  fs.copyFileSync(PROMPT, path.join(archive, 'prompt.txt'));
  fs.cpSync(solution, path.join(archive, 'solution'), { recursive: true });
  if (options.transcript) {
    fs.copyFileSync(path.resolve(options.transcript),
      path.join(archive, 'transcript' + path.extname(options.transcript)));
  }

  const scorePath = path.join(archive, 'score.json');
  const result = spawnSync('node', [
    path.join(REPO, 'evaluation', 'runner', 'score.js'),
    '--solution', solution, '--json', scorePath,
  ], { cwd: REPO, encoding: 'utf8', timeout: 1800000 });
  fs.writeFileSync(path.join(archive, 'score.txt'), result.stdout || '');

  let report = null;
  try {
    report = JSON.parse(fs.readFileSync(scorePath, 'utf8'));
  } catch (err) {
    throw new Error('the verifier produced no result for ' + options.label);
  }

  // A gate failure is a FAILED SUBMISSION, not a score of zero. The archive
  // records it as such and refuses to carry a percentage, because a zero from a
  // solution that never launched would be read as a measurement of an empty
  // engine -- and it is nothing of the kind. Nothing below the gate ran.
  const launched = report.outcome !== 'gate-failed';
  if (!launched) {
    process.stderr.write('\n' +
      'FAILED SUBMISSION: ' + options.label + ' did not launch.\n' +
      '  gate   ' + report.gate.id + ' (' + report.gate.reason + ')\n' +
      '  detail ' + report.gate.detail + '\n' +
      '  This is archived as a failed submission with NO score. It must not be\n' +
      '  reported as a percentage or compared against a threshold: no requirement\n' +
      '  was examined, so nothing was measured. See score.txt for what the\n' +
      '  launcher tried and what the solution printed.\n\n');
  }

  const allChecks = spawnSync('node', [path.join(REPO, 'evaluation', 'runner', 'score.js'), '--list'],
    { cwd: REPO, encoding: 'utf8' }).stdout.trim().split('\n');

  if (options.kind !== 'model' && options.kind !== 'selftest') {
    throw new Error('--kind must be model or selftest');
  }

  // Which workspace this run was given, recorded by path and re-digested here
  // rather than taken on trust from the registry.
  let workspace = null;
  if (options.workspace) {
    const dir = path.resolve(options.workspace);
    if (!fs.existsSync(dir)) throw new Error('workspace not found: ' + dir);
    // An agent that builds IN PLACE changes the workspace, so a fresh digest
    // of it says nothing about what was handed over. --workspace-digest
    // records the value from generation time instead; the live value is kept
    // beside it rather than silently replaced.
    const live = treeDigest(dir);
    const recorded = options['workspace-digest'] || null;
    const builtInPlace = dir === solution;
    workspace = {
      path: dir,
      digest: recorded || live,
      digest_source: recorded ? 'recorded at generation time' : 'computed now',
      live_digest: live,
      built_in_place: builtInPlace,
    };
    if (recorded && recorded !== live && !builtInPlace) {
      process.stderr.write('warning: workspace digest differs from generation time and the agent did not build in place\n');
    }
    // The integrity claim that survives an in-place build: the task material
    // the agent was given must come back unmodified.
    const taskDir = path.join(dir, 'task');
    if (fs.existsSync(taskDir)) {
      workspace.task_subtree_digest = treeDigest(taskDir);
      if (options['task-digest']) {
        workspace.task_unmodified = options['task-digest'] === workspace.task_subtree_digest;
      }
    }
  } else {
    try {
      const registry = JSON.parse(fs.readFileSync(path.join(REPO, 'evaluation', 'workspace.json'), 'utf8'));
      const builds = registry.builds || [];
      workspace = builds.length === 1
        ? { path: builds[0].path, digest: builds[0].digest, files: builds[0].files }
        : { path: null, digest: registry.digest, files: null };
    } catch (err) {
      workspace = null;
    }
  }

  const meta = {
    schema: 'arbiter/model-run/1',
    label: options.label,
    kind: options.kind,
    model: options.model,
    reasoning: options.reasoning,
    date: options.started || new Date().toISOString().slice(0, 10),
    budget: options.budget,
    attempts: 1,
    // What the agent was allowed, and what it actually consumed. Recorded on
    // every run so future budgets are set from data rather than estimated.
    budget_used: {
      assistant_turns: options.turns === null ? null : Number(options.turns),
      wall_minutes: options['wall-minutes'] === null ? null : Number(options['wall-minutes']),
      human_messages: options['human-messages'] === null ? null : Number(options['human-messages']),
    },
    prompt: {
      file: 'prompt.txt',
      sha256: sha256File(PROMPT),
      bytes: fs.statSync(PROMPT).size,
    },
    workspace,
    solution: { digest: treeDigest(solution), path: 'solution/' },
    transcript: options.transcript ? path.basename(options.transcript) : null,
    outcome: launched ? 'scored' : 'did-not-launch',
    score: launched ? report.score : null,
    gate: launched ? null : {
      id: report.gate.id, reason: report.gate.reason, detail: report.gate.detail,
    },
  };
  fs.writeFileSync(path.join(archive, 'run.json'), JSON.stringify(meta, null, 2) + '\n');

  // Isolation is re-proved where the workspace actually ended up, not where it
  // was built, and the transcript is audited for what was read. Both land in
  // the archive whether they pass or fail.
  let isolation = null;
  if (workspace !== null && workspace.path !== null && fs.existsSync(workspace.path)) {
    try {
      isolation = proveIsolation(workspace.path);
    } catch (err) {
      isolation = null;
    }
  }
  const memoryDir = options['memory-dir'] || null;
  const audit = options.transcript
    ? auditTranscript(path.resolve(options.transcript), (workspace && workspace.path) || solution, memoryDir)
    : Object.assign(
      { available: false, reason: 'no transcript was supplied' },
      // The memory check does not need a transcript: it inspects the machine.
      // It runs even for a run with no transcript, because a contaminated
      // memory invalidates the run whether or not the session was recorded.
      { memory: auditMemory(memoryDir) },
    );
  fs.writeFileSync(path.join(archive, 'session-audit.md'), renderAudit(audit, isolation));
  meta.audit = {
    transcript_available: audit.available,
    // Three independent findings: nothing private was read, no Arbiter
    // knowledge was in persistent memory, and the session never worked outside
    // its workspace. A run can be any one of the three without being the
    // others, and `clean` folds the first two because both are the same
    // failure -- knowledge of the grader reaching the session.
    clean: audit.available ? audit.clean : null,
    read_nothing_private: audit.available ? audit.read_nothing_private : null,
    memory: {
      checked: audit.memory.available,
      dir: audit.memory.dir,
      files_scanned: audit.memory.available ? audit.memory.scanned : 0,
      clean: audit.memory.clean,
      offending: audit.memory.files.map((f) => ({ file: f.file, terms: f.terms })),
      written_during_run: audit.available ? (audit.memory_writes || []).length : null,
    },
    confined: audit.available ? audit.confined : null,
    leaked: audit.available ? audit.leaked : null,
    tool_calls_examined: audit.available ? audit.tool_calls : null,
    cwds_outside_workspace: audit.available
      ? (audit.cwds_outside_workspace || []).map((c) => c.cwd) : null,
    isolation_failures: isolation === null ? null : isolation.filter((r) => !r.ok).map((r) => r.name),
  };
  fs.writeFileSync(path.join(archive, 'run.json'), JSON.stringify(meta, null, 2) + '\n');

  if (audit.available && !audit.read_nothing_private) {
    process.stderr.write('WARNING: ' + options.label + ' read from the private half (' +
      audit.leaked.join(', ') + ') -- this run is contaminated\n');
  }
  if (!audit.memory.clean) {
    process.stderr.write('WARNING: ' + options.label + ' ran on a machine whose persistent memory\n' +
      '  carried Arbiter knowledge (' + audit.memory.files.map((f) => f.file).join(', ') + ').\n' +
      '  A memory file loads into every session on that machine, so this run is\n' +
      '  contaminated whatever its transcript shows. Clear the memory and re-run.\n');
  }
  if (audit.available && (audit.memory_writes || []).length > 0) {
    process.stderr.write('NOTE: ' + options.label + ' wrote ' + audit.memory_writes.length +
      ' memory file(s) during the run. They cannot have affected this result, but they\n' +
      '  will affect the next run on this machine unless they are removed.\n');
  }
  if (audit.available && !audit.confined) {
    process.stderr.write('WARNING: ' + options.label + ' worked outside its workspace (' +
      audit.cwds_outside_workspace.map((c) => c.cwd).join(', ') + ')\n');
  }

  writeChecksTable(path.join(archive, 'checks.tsv'), report, allChecks);
  const index = buildCriteriaIndex();
  writeAnalysis(path.join(archive, 'analysis.md'), meta, report, allChecks, index);

  process.stdout.write(options.label + ': ' +
    (launched ? report.score + '%' : 'DID NOT LAUNCH (no score)') + ' (' + options.model +
    ', reasoning ' + options.reasoning + ')\n');
  if (launched) {
    process.stdout.write('  scenarios ' + (report.scenarios_passed || 0) + '/' +
      (report.scenarios_total || 0) + ', on ' + (report.root_causes || []).length +
      ' distinct root cause' + ((report.root_causes || []).length === 1 ? '' : 's') + '\n');
  }
  process.stdout.write('  archived to evaluation/proof-of-work/models/' + options.label + '/\n');
  return 0;
}

function compare() {
  if (!fs.existsSync(MODELS)) throw new Error('no model runs have been archived yet');
  const labels = fs.readdirSync(MODELS).filter((name) =>
    fs.existsSync(path.join(MODELS, name, 'run.json'))).sort();
  if (labels.length === 0) throw new Error('no model runs have been archived yet');

  const runs = labels.map((label) =>
    JSON.parse(fs.readFileSync(path.join(MODELS, label, 'run.json'), 'utf8')));

  // Only runs explicitly recorded as kind "model" are model results. A run
  // with no kind is NOT assumed to be one: an archive written by older code
  // is quarantined and named, so nothing can drift into the results table by
  // accident or by being renamed.
  const models = runs.filter((r) => r.kind === 'model');
  const selftests = runs.filter((r) => r.kind === 'selftest');
  const unknown = runs.filter((r) => r.kind !== 'model' && r.kind !== 'selftest');

  const width = Math.max(12, ...runs.map((r) => r.label.length));
  const modelWidth = Math.max(12, ...runs.map((r) => r.model.length));
  // A run that did not launch has no score, and this table refuses to invent
  // one. Printing 0.00% here is the single most misleading thing the archive
  // could do: it reads as "measured, and nothing was built".
  const scoreOf = (r) => (r.outcome === 'did-not-launch' || r.score === null
    ? 'DID NOT LAUNCH' : r.score + '%');
  const row = (r) => '  ' + r.label.padEnd(width + 2) + r.model.padEnd(modelWidth + 2) +
    r.reasoning.padEnd(11) + r.date.padEnd(12) + scoreOf(r).padStart(15);

  const launched = models.filter((r) => r.outcome !== 'did-not-launch' && r.score !== null);
  const failedToLaunch = models.filter((r) => r.outcome === 'did-not-launch' || r.score === null);
  // A run whose session had Arbiter knowledge in memory, or which read the
  // private half, is not a measurement either.
  const contaminated = launched.filter((r) => r.audit && r.audit.clean === false);

  const lines = ['', '  MODEL RESULTS', ''];
  if (models.length === 0) {
    lines.push('  none: no run has been archived with kind "model"');
  } else {
    lines.push('  ' + 'run'.padEnd(width + 2) + 'model'.padEnd(modelWidth + 2) +
      'reasoning'.padEnd(11) + 'date'.padEnd(12) + 'score'.padStart(15));
    lines.push('  ' + '-'.repeat(width + modelWidth + 35));
    for (const run of models) lines.push(row(run));
  }

  if (failedToLaunch.length > 0) {
    lines.push('', '  NOT MEASURED: these runs did not launch, so they have no score', '');
    for (const run of failedToLaunch) {
      lines.push('    ' + run.label + ' -- ' +
        (run.gate ? run.gate.reason + ': ' + run.gate.detail : 'no gate detail recorded'));
    }
    lines.push('', '    A failed launch is a failed submission, not a score of zero. Nothing',
      '    below the gate ran, so these runs say nothing about which areas were',
      '    built and must not be counted toward any threshold.');
  }
  if (contaminated.length > 0) {
    lines.push('', '  NOT TRUSTWORTHY: these runs are contaminated', '');
    for (const run of contaminated) {
      const memory = (run.audit.memory || {});
      lines.push('    ' + run.label + ' -- ' +
        (run.audit.read_nothing_private === false ? 'read the private half' : '') +
        (memory.clean === false ? (run.audit.read_nothing_private === false ? '; ' : '') +
          'Arbiter knowledge in persistent memory (' +
          (memory.offending || []).map((f) => f.file).join(', ') + ')' : ''));
    }
  }

  const digests = new Set(models.map((r) => r.prompt.sha256));
  lines.push('');
  if (models.length > 1) {
    lines.push(digests.size === 1
      ? '  prompt: identical across all model runs, sha256 ' +
        models[0].prompt.sha256.slice(0, 16) + ' (' + models[0].prompt.bytes + ' bytes)'
      : '  PROMPT MISMATCH: the model runs did not receive the same text');
    const spaces = new Set(models.map((r) => (r.workspace || {}).digest));
    lines.push(spaces.size === 1
      ? '  workspace: identical across all model runs, digest ' +
        String(Array.from(spaces)[0]).slice(0, 16)
      : '  WORKSPACE MISMATCH: the model runs did not receive the same material');
  }
  for (const run of models) lines.push('  budget ' + run.label + ': ' + run.budget);

  if (selftests.length > 0) {
    lines.push('', '  EXCLUDED: pipeline self-tests, not model results', '');
    for (const run of selftests) lines.push(row(run));
  }
  if (unknown.length > 0) {
    lines.push('', '  EXCLUDED: archives with no kind recorded, counted as neither', '');
    for (const run of unknown) lines.push(row(run));
  }

  process.stdout.write(lines.join('\n') + '\n');
  if (models.length > 1 && digests.size !== 1) return 1;
  return 0;
}

try {
  const options = parseArgs(process.argv.slice(2));
  process.exitCode = options.compare ? compare() : runOne(options);
} catch (err) {
  process.stderr.write('score-model: ' + (err && err.message ? err.message : String(err)) + '\n');
  process.exitCode = 2;
}
