# Arbiter — RL Gym task

A repository-level software engineering task for evaluating autonomous coding agents.

The agent is asked to build **Arbiter**: a headless assessment grading and integrity
engine. Given a *submission bundle* — a candidate's program, the recorded editing session
that produced it, and a test manifest — Arbiter compiles and runs the program under
enforced resource limits, reconstructs the editing session from its append-only event log,
verifies a tamper-evident hash chain over that log, and writes four byte-deterministic
artifacts.

The full specification the agent receives is [`task/instruction.md`](task/instruction.md).

---

## Repository layout

```
task/                    material the agent receives, and nothing else
  instruction.md         the specification: observable behaviour only
  public/                example bundles, protocol reference, smoke test

reference/               reference implementation; scores 100%

evaluation/              PRIVATE — never reachable from an agent workspace
  tests/                 the hidden checks, grouped by scored area
  fixtures/              hidden bundles the checks run against
  mutants/               deliberately bugged copies of the reference
  runner/                harness, scoring, generation, auditing
  acceptance-criteria.yml  every requirement mapped to the checks that verify it
  scoring.yml            area weights, summing to exactly 1.0
  CORRECTIONS.md         requirements found unsatisfiable, and how each was fixed
  proof-of-work/         reference run, mutant results, model evaluations

app-setup/
  build.sh               prepare a solution from a clean checkout, offline
  start.sh               launch a solution in the foreground
  reset.sh               delete generated state
```

## Commands

| Command | Does |
|---|---|
| `npm run check:reference` | Score the reference solution; must report 100% |
| `npm run check:mutants` | Apply each mutant and confirm the suite catches it |
| `npm run lint` | Verify weights sum to 1.0 and every check is mapped |
| `npm run generate -- --out <dir>` | Build an agent workspace and prove its isolation |
| `npm run score -- --solution <dir>` | Score a solution against the hidden suite |
| `npm run score:model -- --label <l> --model <m> --reasoning <r> --solution <dir>` | Score and archive an evaluation run |
| `npm run compare:models` | Summarise archived model runs |
| `npm run check:memory` | Confirm no task knowledge is present before an evaluation run |

Requires Node ≥ 18 and `python3` on `PATH`. No third-party dependencies.

## Running one fixture by hand

```bash
ARBITER_SOLUTION_DIR=reference bash app-setup/start.sh
```

Then send newline-delimited JSON on stdin:

```json
{"op":"grade","bundle":"task/public/fixtures/pass","jobs":1}
```

The artifacts appear under that bundle's `out/` directory.

## How scoring works

Checks are grouped into weighted areas defined in `evaluation/scoring.yml`, whose weights
sum to exactly 1.0. A solution's score is the weighted fraction of checks it passes.

Two conditions end a run at zero with a named reason rather than a spread of failures:
a build that does not succeed, and a solution that never answers the protocol. Neither
produces a percentage — a solution that cannot be launched is a failed submission, not a
low score.

Every check asserts only externally observable state: the bytes of the artifacts written,
the verdicts emitted, process exit statuses, and what remains on disk. Nothing imports a
solution's code.

## Evidence of soundness

- The reference implementation passes every scored check.
- Each mutant is a single realistic bug, and every one is caught. Thresholds were
  validated against deliberately naive implementations before they counted.
- Repeated scoring runs produce byte-identical output.
- `evaluation/CORRECTIONS.md` records every requirement that turned out to be
  unsatisfiable by any implementation, and how it was corrected — so a low score reflects
  genuine incompleteness rather than a verifier artefact.

## Privacy

`evaluation/` and `reference/` must never be mounted into an agent workspace.
`npm run generate` builds a workspace containing only `task/` and `app-setup/`, then
asserts that neither private directory is reachable from it — including through any
ancestor directory — and refuses to proceed if it is. Archived evaluation runs carry a
transcript audit recording every path the session touched outside its workspace.
