# Grading more than one test at a time

## Where the worker count comes from

Every `grade` request may carry `jobs`, an integer from 1 to 8. The protocol
layer already validates it, rejects anything outside that range, defaults it to
1 when absent, and records the value it resolved in `trace.json`.

Nothing acts on it. Tests are graded one after another whatever is asked for.

## What is required

A request that asks for *n* workers grades up to *n* tests at the same time.

Only tests compete for a worker. Everything around them — deciding which
subtasks may run, ordering, scoring, and writing the artifacts — happens as it
does today.

## What may not change

**The bytes.** `report.json`, `session.json` and `audit.json` for a bundle must
be identical at every worker count. Nothing that ends up in an artifact may
depend on the order tests happened to finish in, on which worker ran which test,
or on how two tests interleaved.

This is the whole difficulty. A result that is merely *usually* the same is not
the same: the ordering of tests within a subtask, the ordering of paths in a
containment violation, the order of `executed` in the trace, and the arithmetic
that turns verdicts into points must all be decided by the bundle rather than by
the scheduler.

**The journal.** A grade interrupted part-way must still resume correctly when
several tests were in flight at the moment it died. A test recorded as finished
must have finished; a test that was still running must run again.

**The limits.** The ceilings in `docs/limits.md` are per test, and they stay per
test when tests share a machine. A test is charged for what it and its own
children consume, never for what another test running beside it consumes.

**The bundle.** Tests already run in a scratch directory created fresh for each
one. Two tests running at the same time must not be able to see or disturb each
other's, and the containment check must still attribute a modification to the
test that made it.

## Cost

The point of the feature is that it is faster. A bundle whose tests spend their
time waiting rather than computing should finish in roughly the time one of them
takes when enough workers are available, not in the sum of all of them.
