# Resource limits

How much a submission is allowed to consume while a test runs, and what happens
when it consumes more.

## Where the limits come from

A bundle's `manifest.json` carries a `limits` object with four keys. Every key is
a positive integer and all four are required:

```json
"limits": { "cpu_ms": 1000, "wall_ms": 3000, "memory_kb": 262144, "output_kb": 64 }
```

A subtask may carry its own `limits` object containing any subset of those keys.
A key present there replaces the bundle value **for the tests of that subtask
only**; keys it does not mention keep the bundle value. The result is that
subtask's *effective limits*, and every test in it runs under them.

The manifest schema already accepts and validates this block. Nothing reads it.

## What each limit bounds

| Limit | The test is stopped when |
|---|---|
| `cpu_ms` | processor time consumed by the submission exceeds it |
| `wall_ms` | elapsed real time since the submission started exceeds it |
| `memory_kb` | resident memory of the submission exceeds it |
| `output_kb` | bytes the submission has written to stdout exceed it |

`cpu_ms` and `memory_kb` are measured over the submission **and everything it
spawns**, not over the first process alone. A submission that forks children to
do its work consumes what its children consume.

## Stopping a test

Termination kills the whole process group. A submission that forks must not leave
survivors, and a surviving grandchild must not be able to hold the grade open
past `wall_ms` by keeping an output pipe open.

A test stopped for exceeding a limit reports:

| Limit exceeded | `verdict` | `reason` |
|---|---|---|
| `memory_kb` | `MLE` | `rss` |
| `cpu_ms` | `TLE` | `cpu` |
| `wall_ms` | `TLE` | `wall` |
| `output_kb` | `OLE` | `stdout` |

Its `exit_code` is `null` and its `signal` is `SIGKILL`, because the submission
did not choose how it ended. A test that was not stopped reports `reason: null`
and the exit status the submission actually had.

When several of these could apply to one test, the ranking among them is
`MLE`, then `TLE`, then `OLE` — memory first, output last.

The engine already ranks verdicts to decide a subtask's verdict from its tests,
worst first: `CE`, `SEC`, `RE`, `WA`, `AC`, `SKIPPED`. These three sit **below
`RE` and above `WA`**, giving `CE`, `SEC`, `RE`, `MLE`, `TLE`, `OLE`, `WA`,
`AC`, `SKIPPED`. A test that exhausts a resource therefore outranks a test that
merely got the wrong answer, and a crash outranks all three.

## Output

When a test is stopped for `output_kb`, the stdout kept for it is truncated to
exactly `output_kb * 1024` bytes. Output that overflowed is not compared against
the expected file at all: the verdict is `OLE` whatever the first bytes were.

Keeping the output within the cap is a storage rule as well as a verdict rule.
A submission that writes a gigabyte must not cost a gigabyte of memory to grade,
so the bytes beyond the cap are not retained.

## Effect on everything else

Stopping a test is confined to that test:

- Other tests in the same subtask run and are judged exactly as they would have
  been.
- The subtask's points and the overall score are computed from the resulting
  verdicts by the arithmetic already in use.
- A stopped test still appears in the report, in the same position, with the same
  identifier.
- Nothing of the submission is left running once the test is over.

## Interactive subtasks

When a subtask runs interactively, `wall_ms` is an **inactivity** budget rather
than a total: the pair is stopped when neither process has written a byte for
`wall_ms`, and the verdict is `TLE` with reason `wall`, charged to the
submission. A deadlock is never charged to the interactor.

A pair that keeps chattering without ever finishing is bounded separately, at ten
times `wall_ms`.

`cpu_ms`, `memory_kb` and `output_kb` apply to the submission as they do
anywhere else. The interactor is never limited, and never produces a `SEC`
verdict.

## Concurrency

The verdict a test receives must not depend on how many tests are being graded
beside it. The same bundle graded with one worker and with eight must produce the
same report, byte for byte, including every limit verdict in it.
