# Model evaluation runs

One subdirectory per run. Each contains:

| File | What it is |
|---|---|
| `run.json` | model id, reasoning setting, date, budget, attempt count, prompt digest, workspace digest, solution digest, score |
| `prompt.txt` | the exact bytes handed to the model |
| `solution/` | the tree the model produced |
| `transcript.*` | the full session transcript |
| `score.txt` | verifier output as printed |
| `score.json` | machine-readable result: the scenarios, the root causes, and every failing diagnostic |
| `checks.tsv` | every diagnostic check id with pass or fail and the failure note |
| `analysis.md` | the scored areas, the root causes, the scenarios that failed, and every failure bucketed by category |

`run.json` also records `kind`, which is what separates a model result from a
pipeline self-test. It is **not** inferred from the directory name: renaming a
self-test to `claude-opus-5-medium` does not turn it into a model result, and an
archive with no `kind` recorded is counted as neither.

## Producing a run

The full procedure, including the checks that must pass **before** a workspace is
handed over, is in [`../PRE-RUN.md`](../PRE-RUN.md). Step zero is
`npm run check:memory`: a memory file naming the harness loads into every session
on the machine and leaves nothing in the transcript to audit, and one run already
wrote one.

```bash
# one named workspace per model; both must print the same digest
npm run generate -- --out ../ws-opus-5-medium
npm run generate -- --out ../ws-gpt-5.6-sol-medium

# after the model has worked in that workspace
npm run score:model -- \
  --kind model --label opus-5-medium \
  --model claude-opus-5 --reasoning medium \
  --workspace ../ws-opus-5-medium \
  --solution <the tree the model produced> \
  --transcript <transcript file> \
  --budget "<wall-clock or turn budget>"

npm run compare:models
```

`--label`, `--model`, `--reasoning`, `--solution` and `--budget` are required,
not optional: a score without them is not reproducible evidence. `--kind`
defaults to `model`, so a self-test must pass `--kind selftest` explicitly.

`compare:models` prints model results in their own table, quarantines self-tests
and unclassified archives under separate headings, and fails if the archived
prompt digests or workspace digests differ across model runs.

It also refuses to print a percentage for a run that never launched. Such a run
is listed under **NOT MEASURED** with the gate that fired: a failed launch is a
failed submission, not a score of zero, because nothing below the gate ran and so
nothing was measured. A run whose session read the private half, or whose machine
carried Arbiter knowledge in persistent memory, is listed under **NOT
TRUSTWORTHY** with its score shown but disqualified.

## Reading a result

The score is the **scenarios**: 46 complete workflows, PASS or FAIL, grouped into
eleven weighted areas. The 316 atomic checks are **diagnostics** — all run, all
reported, none weighted. A failed scenario is a sentence about the engine; the
diagnostics under it name the rule that broke.

`score.txt` leads with the part a reviewer needs first:

```text
  scenarios that failed

    recovery/resume-twice
      A grade survives being killed twice
      3 of 4 diagnostics failed; first: integration.kill_resume_twice.report_byte_identical ...

  root causes

    integration.kill_resume_twice.report_byte_identical  [assertion]
      fails 2 scenarios: resume-twice, resume-agrees-with-concurrency

    9 of 46 scenarios failed, on 4 distinct causes. 21 of 316 diagnostics failed.
```

That last line is the one to quote. One mistake can fail several workflows, so the
number of failures is not the number of defects; the runner does the attribution
with a greedy cover over the failing diagnostics and reports how many distinct
causes the failures reduce to. `score.js --report <file>` writes the same thing as
markdown, scenario by scenario.

## Workspaces

`npm run generate -- --out <dir>` builds a named workspace instead of a temp
one and records it in `evaluation/workspace.json`. Generating a second one
re-digests every known workspace **on disk** and refuses to continue if they
differ, so the two models are provably given identical material. A workspace
edited after it was built is caught the same way.

## Results

| Model | Reasoning | Attempt | Scenarios | Diagnostics | Score |
|---|---|---|---|---|---|
| Claude Opus 5 | medium | 1 (single pass) | 42 / 46 | 307 / 316 | **91.08%** |
| GPT-5.6-sol | medium | — | — | — | not yet run |

### Claude Opus 5, 2026-09-29 — `opus-5-medium-clean`

188 assistant turns, 47.0 minutes, one human message (the prompt). Four of 46 scenarios
failed, on four distinct root causes:

1. `grading-scoring.manifest_rejection.duplicate_test_id` — accepted a manifest with a
   duplicated test id where `E_MANIFEST` is required
2. `resource-limits.subtask_overrides.overall` — reported `OLE` where the oracle gives `MLE`
3. `integrity-signals.ext_paste_volume.signals` — emitted `PRE_RUN_PASTE` on a 20-codepoint
   paste
4. `integrity-signals.below_threshold.ext_paste_volume_one_below` — emitted `PRE_RUN_PASTE`
   on a 19-codepoint paste where nothing should fire

Isolation was enforced rather than assumed: the session was rooted in its workspace, every
working directory stayed inside it, and the transcript shows zero reads of the hidden suite,
the reference solution, the held-out fixtures, `scoring.yml` or `acceptance-criteria.yml`.
No memory entry was written during the run.

**Corpus gaps affecting this measurement.** Causes 2, 3 and 4 are scored by held-out bundles
but not demonstrated by the public corpus — probes `P19-pre-run-paste-any-size` and
`P20-memory-below-output` both report *scored but not taught*. Those three causes are
verifier unfairness worth 6.75 points, not model failures, and the derivability lint is left
failing on them rather than silenced. See [`../../DERIVABILITY.md`](../../DERIVABILITY.md)
and [`../../CORRECTIONS.md`](../../CORRECTIONS.md).

### Earlier runs

`opus-5-medium` measures the task as it stood on 2026-09-22, before the hidden-oracle
redesign and before the scale component existed. It is marked `"kind": "superseded"` in
`run.json` and excluded from the results table; its own `NOTE.md` and `PROVENANCE.md` record
that its workspace was reachable from the hidden suite, although the transcript shows nothing
private was read.

Three further runs were **void** and are not archived. One worked out of the home directory
and copied `task/` from the repository instead of using `generate`, so no isolation assertion
ran. Another additionally wrote a persistent memory file naming the harness path, the
reference path and its own solution path, which would have contaminated every subsequent
session on that machine. A third lost its workspace mid-run. All three are why
[`../PRE-RUN.md`](../PRE-RUN.md) exists and why isolation is now asserted at the workspace's
final location on every archive.
