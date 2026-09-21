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

## Missing evidence

Two items required by this archive's own standard are absent. Neither was
invented.

1. **Transcript.** `~/eval-runs/opus-5-transcript.md` does not exist, and no
   transcript for this run was found anywhere under `~/eval-runs`. Without it
   there is no record of what the agent read or ran.
2. **Budget.** Supplied as the literal placeholder `<minutes>, <turns>`. The
   wall-clock and turn budget the agent was given are therefore unknown.

Until both are supplied this run is a measurement, not reproducible evidence.

## Isolation caveat

The isolation proof that accompanied this workspace was too shallow for the
directory layout the run actually used. It checked each ancestor of the
workspace for a directory named `evaluation` or `reference`, but never one level
further down. From `~/eval-runs/opus-5`, `../../arbiter-rl-gym2/evaluation/` was
reachable, and three checkouts of this project sit under `~/`:
`arbiter-rl-gym`, `arbiter-rl-gym2` and `arbiter-rl-gym2 copy`.

The check has since been deepened and now fails on exactly this layout. Whether
the agent's session was confined to its workspace is unresolved, and without the
transcript it cannot be settled from here.

Evidence that argues against contamination, none of it conclusive:

- no hidden-fixture identifier appears anywhere in the 2121 lines of Python;
- the solution fails an adversarial containment case (below) that reading the
  hidden suite would not have revealed, because the suite does not test it;
- every behaviour the solution implements is derivable from `instruction.md`.

## A demonstrated blind spot in the suite

Independently of the score: this solution grades **in place** rather than in a
per-test copy, and does not contain a submission that leaves the process group.
A submission that double-forks and calls `setsid()`, then writes into the bundle
1.5 s later, escapes and modifies the bundle while the test is scored `AC`.

None of the 271 checks detects this, although section 4.2 states that a
submission that forks must not leave survivors. The suite tests only the
survivors it demonstrates in a public fixture. That gap is the clearest
available lever for making the task harder without making it vaguer.
