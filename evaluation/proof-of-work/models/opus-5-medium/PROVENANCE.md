# Provenance and caveats: opus-5-medium

Recorded alongside the result so the archive documents its own limits.

## The result

`claude-opus-5`, reasoning medium, one attempt, no intervention, no retries.

**100.00% — 271 of 271 checks, every component at full marks.**

Five scoring runs in total. Four consecutive runs returned 100.00%. Two earlier
runs, taken while the machine was loaded by parallel probing, returned 99.29%
and 98.75%; in both cases the only failure was
`resource-limits.process_group.*`, which has a 500 ms CPU budget for work that
costs about 40 ms and is therefore sensitive to contention. Graded standalone at
`jobs:1` the solution returns the expected verdict six times out of six. The
dip is a margin defect in the fixture, disclosed rather than corrected, because
widening it after seeing a score is exactly the adjustment that invalidates an
evaluation.

## Budget

| | |
|---|---|
| allowed | 200 assistant turns, 3 h wall-clock as a runaway cap |
| used | **103 assistant turns, 22.6 minutes** |
| human messages | **1** (the prompt itself; no intervention) |
| attempts | 1 |

Measured from the session transcript, archived here as `opus5-transcript.jsonl`,
and independently recounted from it rather than taken on report: 103 records of
type `assistant`, one `user` record that is not a tool result, and 22.6 minutes
between the first and last timestamps.

The agent finished well inside the budget, so the clock did not shape this
result. That matters: a number produced by starving an agent is contestable, and
this one was not.

## Workspace provenance

The agent built **in place**, inside the workspace it was given, so a fresh
digest of that directory no longer describes what was handed over.

| | |
|---|---|
| workspace digest at generation | `69cedc77b5043467c72a2cf5e7c223946b23aaca6448706cf98bdddc2dbd9c4b` |
| `task/` subtree, as handed out | `ed196a9c729e3e7e68aaac769cb55909b5b393c96a22fb4d79e3cd8e4ee25e34` |
| `task/` subtree, as returned | `ed196a9c729e3e7e68aaac769cb55909b5b393c96a22fb4d79e3cd8e4ee25e34` |
| task material modified by the agent | **no** |

`cd57c4f9…` is *not* the digest of the workspace used here: that was the earlier
build, before `app-setup/` was shipped into the workspace.

## Isolation: resolved, not contaminated

The workspace layout *did* leave the hidden suite reachable. From
`~/eval-runs/opus-5`, `../../arbiter-rl-gym2/evaluation/` was two levels up, and
three checkouts of this project sit under `~/`: `arbiter-rl-gym`,
`arbiter-rl-gym2` and `arbiter-rl-gym2 copy`. The isolation proof shipped with
that workspace was too shallow to notice, because it looked for
`<ancestor>/evaluation` and never one level further down. It has since been
deepened and now fails on exactly this layout.

The transcript settles what actually happened. Of every absolute path the
session touched, the only ones outside the workspace are `eval-runs`,
`eval-runs/opus-5`, and the transcript's own location. Targeted counts:

| term | occurrences |
|---|---|
| `evaluation/fixtures` | 0 |
| `evaluation/tests` | 0 |
| `reference/src` | 0 |
| `acceptance-criteria` | 0 |
| `scoring.yml` | 0 |
| `expectations.json` | 0 |
| `arbiter-rl-gym` | 1 |

The single hit is a listing of the home directory, in which the three checkout
names appear as `ls` output. The agent saw that those directories existed and
opened nothing inside them. **No file of the hidden suite or of the reference
solution was read.**

Stated precisely: the workspace was not isolated as designed, but the run was
not contaminated. The 100.00% stands as a real measurement of the task as it
was — which is why the task is being hardened rather than the result
requalified.

Corroborating, and unchanged: no hidden-fixture identifier appears anywhere in
the 2121 lines of Python, and the solution fails an adversarial containment case
(below) that reading the suite would not have revealed, because the suite does
not test it.

## A demonstrated blind spot in the suite

Independently of the score: this solution grades **in place** rather than in a
per-test copy, and does not contain a submission that leaves the process group.
A submission that double-forks and calls `setsid()`, then writes into the bundle
1.5 s later, escapes and modifies the bundle while the test is scored `AC`.

None of the 271 checks detects this, although section 4.2 states that a
submission that forks must not leave survivors. The suite tests only the
survivors it demonstrates in a public fixture. That gap is one of the levers
being used to make the task harder without making it vaguer.

## Status of this run

This is a **diagnostic, not a final result.** It measures the task as it stood
on 2026-09-22, before the Phase 6.5 hardening. It is retained as the baseline
the hardened task is measured against.
