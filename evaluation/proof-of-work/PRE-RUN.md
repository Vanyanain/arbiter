# Pre-run procedure

Follow this before handing a workspace to a model. Every step exists because
skipping it has already invalidated a run.

## 0. The memory check

```bash
npm run check:memory
```

Must print `memory ok`. If it does not, delete the files it names and run it
again.

**Why this is step zero.** One run wrote a memory file naming the harness path,
the reference path and its own solution path, with an instruction to read the
specification from the repository. A memory file loads into *every* later session
on that machine. Nothing appears in the transcript, no tool call reads anything
private, and the run looks clean under every other check — so this one
contamination channel would have poisoned every subsequent measurement
invisibly. It is checked before the run and again after, because a memory
written *during* a run cannot affect that run but will affect the next.

## 1. Build the workspace somewhere no ancestor reaches a checkout

```bash
npm run generate -- --out /tmp/arbiter-eval/<label>
```

Must print **6/6** isolation assertions. The deepest one walks every ancestor
directory and fails if any of their immediate children is a checkout of this
project, so `~/eval-runs/...` is rejected: a workspace in the home directory has
three checkouts two levels up.

Record the printed workspace digest and the `task/` subtree digest. Both models
must be given a workspace with the same digest, and `compare:models` fails if
they were not.

## 2. Fix the budget before starting, not after

| | |
|---|---|
| allowed | 200 assistant turns, 3 hours wall-clock as a runaway cap |
| basis | the first measured run used 103 turns over 22.6 minutes |

The budget is generous on purpose. A score produced by starving an agent is
contestable, and rightly so — the clock must not be the thing that produces the
number.

## 3. Run it

- One attempt. No intervention, no retries, no hints.
- The agent works **inside the workspace**: its working directory must be the
  workspace or below it, for every record in the transcript.
- The prompt is the archived bytes of `evaluation/model-prompt.txt`, unchanged.

## 4. Archive it

```bash
npm run score:model -- \
  --kind model --label <label> \
  --model <model-id> --reasoning <setting> \
  --workspace /tmp/arbiter-eval/<label> \
  --workspace-digest <digest printed at generation> \
  --task-digest <task subtree digest printed at generation> \
  --solution <the tree the model produced> \
  --transcript <transcript file> \
  --turns <n> --wall-minutes <n> --human-messages <n> \
  --budget "allowed 200 turns / 3 h; used ..."
```

The archive re-proves isolation where the workspace actually ended up, audits the
transcript for reads of the private half, and audits the machine's persistent
memory. All three land in `session-audit.md` whether they pass or fail.

## 5. What makes a run void

A void run is deleted and redone. It is not reported with a caveat.

| Condition | Why |
|---|---|
| `check:memory` was not clean before the run | the session may have been told where the harness is |
| any transcript record ran outside the workspace | the workspace was not a boundary |
| `task/` was copied from the repository instead of built by `generate` | the isolation proof never ran |
| anything under `evaluation/` or `reference/` was read | the answers were available |
| the run needed a second attempt, a hint, or a correction | it is no longer single-pass |

## 6. What is NOT a void run, and NOT a score either

**A solution that does not launch.** The verifier reports this as
`THE SOLUTION DID NOT LAUNCH — NO SCORE WAS PRODUCED`, exits non-zero, and
records `outcome: did-not-launch` with no percentage. `compare:models` prints it
under *NOT MEASURED*.

This is a failed submission. Nothing below the gate ran, so the run says nothing
about which areas were built, and reporting it as 0.00% would assert the
opposite — that a solution was measured and found empty. The gate is the most
forgiving code in the suite for exactly this reason: three attempts, a fresh
process each time, a minute of patience each, a startup banner read past rather
than treated as a wrong answer, and any JSON object accepted. If it still fires,
read `score.txt`: the launcher prints what it probed and what the directory
contains. Fix the launch and run again.
