# Model evaluation runs

One subdirectory per run. Each contains:

| File | What it is |
|---|---|
| `run.json` | model id, reasoning setting, date, budget, attempt count, prompt digest, workspace digest, solution digest, score |
| `prompt.txt` | the exact bytes handed to the model |
| `solution/` | the tree the model produced |
| `transcript.*` | the full session transcript |
| `score.txt` | verifier output as printed |
| `score.json` | machine-readable result, including every failing check |
| `checks.tsv` | every check id with pass or fail and the failure note |
| `analysis.md` | every failure bucketed by category, severity and component, with counts |

`run.json` also records `kind`, which is what separates a model result from a
pipeline self-test. It is **not** inferred from the directory name: renaming a
self-test to `claude-opus-5-medium` does not turn it into a model result, and an
archive with no `kind` recorded is counted as neither.

## Producing a run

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

## Workspaces

`npm run generate -- --out <dir>` builds a named workspace instead of a temp
one and records it in `evaluation/workspace.json`. Generating a second one
re-digests every known workspace **on disk** and refuses to continue if they
differ, so the two models are provably given identical material. A workspace
edited after it was built is caught the same way.

## Status

| Run | Model | Reasoning | Status |
|---|---|---|---|
| — | `claude-opus-5` | medium | **NOT RUN** |
| — | `gpt-5.6-sol` | medium | **NOT RUN** |

Neither evaluation run has been executed. The workspace, the frozen prompt, the
hidden suite and this archival pipeline are ready; what is missing is the
ability to drive those two models single-pass from this environment. The
acceptance condition that both score below 30% is therefore **unverified**, and
nothing in this repository should be read as evidence either way.

## Self-tests

Two entries here are not model runs. They carry `"kind": "selftest"` in
`run.json`, so `compare:models` excludes them from the results table by record
rather than by convention. They exist to prove the pipeline produces what it
claims:

- `_selftest-reference` — the reference solution, scoring 100.00%, confirming
  the archive is produced and the verifier agrees with `npm run check:reference`.
- `_selftest-partial` — the reference with one injected bug, scoring 86.53%,
  confirming the per-check table and the failure-category analysis populate
  correctly when checks do fail.

Delete both once real runs exist.
