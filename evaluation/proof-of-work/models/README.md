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

| Model | Reasoning | Attempt | Strict instances | Score |
|---|---|---|---|---|
| Claude Opus 5 | medium | 1 (single pass) | 122–124 / 200 | **68.41–69.22%** |
| GPT-5.6-sol | medium | — | — | not yet run |

### Claude Opus 5, 2026-10-04 — `opus-5-medium-strict`

183 assistant turns, 58.4 minutes, one human message (the prompt), against a budget of 200
turns and a 3-hour runaway cap.

```
strict instances    122-124 / 200    0.81    49.41-50.22
recovery                  4 /   4    0.13    13.00
scale                     5 /   5     0.06     6.00
```

Failures concentrate in verdict derivation, integrity signals and the audit root, with 12
instances producing no artifacts at all. The density gradient behaves as designed: 32%
instance failure at 3 features rising to 62% at 15, so a defect in a rare feature costs
little and one in a common feature costs a lot.

**Two scoring runs of the same solution bytes returned 69.22% and 68.41%** — a two-instance
difference. The strict layer is therefore not yet fully deterministic, and that is recorded
here rather than resolved by quoting the lower or the higher figure. Determinism is an
acceptance condition for this suite and the variance is under investigation.

Isolation was enforced rather than assumed: the session was rooted in its workspace, every
working directory stayed inside it, and the transcript shows zero reads of the hidden suite,
the reference solution, the held-out fixtures, the instance baseline, `scoring.yml` or
`acceptance-criteria.yml`. No memory entry was written during the run. Six separate copies of
this repository were moved out of the home directory before the session began.

### Earlier runs

`opus-5-medium-clean` (2026-09-29) scored 91.08% under the superseded scenario-scoring shape.
It is retained for provenance only: it was measured before the strict instance layer existed,
against a corpus that lacked two examples it was then scored on, and with an incomplete
diagnostic set — 256 of 316 checks were not executing, so areas that were silent read as
passing. Its score is not comparable to the current shape and should not be quoted.

`opus-5-medium` (2026-09-22) measured the fully-specified task before the hidden-oracle
redesign and is marked `"kind": "superseded"`.

Four further runs were **void** and are not archived: three worked out of the home directory
or on top of a previous run's solution, so no isolation assertion ran and one of them was
debugging an existing engine rather than building one; another wrote a persistent memory file
naming the harness and reference paths, which would have contaminated every subsequent session
on the machine. All four are why [`../PRE-RUN.md`](../PRE-RUN.md) exists.
