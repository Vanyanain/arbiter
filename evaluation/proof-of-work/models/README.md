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

Produced by:

```bash
node evaluation/runner/score-model.js \
  --label <id> --model <model-id> --reasoning <setting> \
  --solution <dir> --transcript <file> --budget "<wall-clock or turn budget>"
```

`--model`, `--reasoning`, `--budget` and the prompt digest are required, not
optional: a score without them is not reproducible evidence. To confirm that
every run received character-identical text:

```bash
node evaluation/runner/score-model.js --compare
```

It prints the runs side by side and fails if the archived prompt digests differ.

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

Two entries here are not model runs and are labelled so they cannot be mistaken
for one. They exist to prove the pipeline produces what it claims:

- `_selftest-reference` — the reference solution, scoring 100.00%, confirming
  the archive is produced and the verifier agrees with `npm run check:reference`.
- `_selftest-partial` — the reference with one injected bug, scoring 86.53%,
  confirming the per-check table and the failure-category analysis populate
  correctly when checks do fail.

Delete both once real runs exist.
