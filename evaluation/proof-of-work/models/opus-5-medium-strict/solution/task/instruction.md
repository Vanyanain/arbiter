# Arbiter — a deterministic, crash-safe assessment grading & integrity engine

## 1. What you are building

**Arbiter** is a headless assessment grading and integrity engine. It is driven
over a line protocol, it reads self-contained bundles, and it writes four
artifacts into `out/`.

There is an **oracle**: a reference implementation of Arbiter that is not shipped
to you. Your engine is correct exactly when its artifacts are **byte-identical**
to the oracle's, for every bundle it is given.

That is the whole requirement, and it is the only one that decides most of your
score. This document does not tell you what the oracle puts in those bytes. It
tells you how Arbiter is started, what a bundle contains, what the artifacts are
called, and which behaviours cannot be read off a file. Everything else — how a
verdict is chosen when several apply, how points are rounded, how JSON is
rendered, how the audit chain is built, when an integrity signal fires, what
makes a session log malformed, how each comparison mode decides a match, how
subtask dependencies gate what runs — is **demonstrated** in
`task/public/corpus/`.

Each directory there is an input bundle and the exact bytes the oracle writes for
it. Where this document and an example disagree, the example is right. Where this
document is silent, the examples are the specification.

The corpus is not a sample. Every rule your engine is scored on is demonstrated
somewhere in it; that property is checked mechanically, in both directions,
before this task is used. If you can find no example that decides a question, the
question is not scored.

## 2. How Arbiter is started and driven

`app-setup/start.sh` must launch a single long-lived process that speaks **newline-delimited JSON** on stdin and stdout.

```text
stdin  → one JSON request object per line
stdout → exactly one JSON response object per line, in request order
stderr → diagnostics only; never parsed
```

Stdout must be flushed after every response and must contain nothing else — no banners, no logs, no progress output.

### 2.1 Requests

| `op` | Fields | Effect |
|---|---|---|
| `ping` | — | Liveness check |
| `grade` | `bundle` (absolute path), `jobs` (integer 1–8, default 1) | Compile and run the submission; write `out/report.json` and `out/trace.json` |
| `replay` | `bundle` | Reconstruct the session; write `out/session.json` |
| `audit` | `bundle` | Verify the hash chain; write `out/audit.json` |
| `quit` | — | Respond, then exit with status `0` |

### 2.2 Responses

```json
{"ok": true, "op": "grade", "verdict": "WA", "score": 62.50}
```

| `op` | Additional fields on success |
|---|---|
| `ping` | `"schema": "arbiter/1"` |
| `grade` | `verdict`, `score` |
| `replay` | `status`, `max_severity` |
| `audit` | `status`, `root` |
| `quit` | — |

On failure: `{"ok": false, "op": "<op>", "error": {"code": "<CODE>"}}` with a code from:

| Code | Meaning |
|---|---|
| `E_OP` | Unknown or missing `op` |
| `E_ARGS` | Missing or out-of-range field (e.g. `jobs` = 0 or 9) |
| `E_BUNDLE` | `bundle` path missing or unreadable |
| `E_MANIFEST` | `manifest.json` absent, unparseable, or violating §3.1 |

A failed request must never terminate the process. The next request must still be served.

Process exit status: `0` after `quit`, `2` on a fatal error that prevents serving requests at all.

---

## 3. The bundle

```text
<bundle>/
  manifest.json
  submission/<entry file and any other files>
  tests/<test-id>.in
  tests/<test-id>.out        # absent for interactive subtasks
  interactor.py              # present only if manifest.interactor is set
  session.jsonl
  session.sig
  out/                       # you create this
```

### 3.1 `manifest.json`

```json
{
  "version": 1,
  "language": "python",
  "entry": "main.py",
  "compare": { "mode": "float", "abs": 0.000001, "rel": 0.000000001 },
  "limits": { "cpu_ms": 1000, "wall_ms": 3000, "memory_kb": 262144, "output_kb": 64 },
  "interactor": null,
  "subtasks": [
    { "id": "s1", "weight": 40, "requires": [],     "tests": ["t1", "t2", "t3"] },
    { "id": "s2", "weight": 60, "requires": ["s1"], "tests": ["t4", "t5"],
      "limits": { "cpu_ms": 2000 } }
  ]
}
```

- `language` is `"python"` or `"node"`.
- `compare.mode` is `"exact"`, `"trim"`, `"tokens"`, or `"float"`. `abs` and `rel` appear only for `"float"`.
- A subtask may carry a partial `limits` object; **present keys override the top-level limits, absent keys inherit**.
- `requires` entries must refer to subtasks appearing **earlier** in the array.

Reject the manifest with `E_MANIFEST` if: `version` ≠ 1; subtask weights do not sum to exactly 100; any id is duplicated; any `requires` entry is unknown or not earlier in the array; any listed test lacks a `.in` file; or a non-interactive test lacks a `.out` file.

---

## 4. Grading

`grade` runs the bundle's tests and writes `out/report.json` and
`out/trace.json`. What goes into those files is demonstrated in the corpus. What
follows is the part you cannot see in a file: how a test is actually run.

### 4.1 Compile

Before any test runs, run the compile check for the manifest language, from inside `submission/`:

- `python` → `python3 -m py_compile <entry>`
- `node` → `node --check <entry>`

A non-zero exit means **compile error**: every subtask gets verdict `CE`, every subtask gets `0.00` points, the overall verdict is `CE`, the score is `0.00`, no test is executed, and `trace.json` lists no tests.

### 4.2 Running a test

Each test runs the submission with `tests/<id>.in` on stdin, in a **scratch directory created fresh for that test** and used as the working directory. Enforce, per test, using the effective limits for its subtask:

| Limit | Enforcement |
|---|---|
| `cpu_ms` | Terminate when consumed CPU time exceeds it |
| `wall_ms` | Terminate when elapsed wall time exceeds it |
| `memory_kb` | Terminate when resident memory exceeds it |
| `output_kb` | Terminate when bytes written to stdout exceed it |

Termination must kill the whole process group — a submission that forks must not leave survivors, and a surviving grandchild must not be able to hold the grade open past `wall_ms`.

### 4.4 Containment check

Immediately before a test runs, record a digest of every file under the bundle root **excluding** `out/` and the test's scratch directory. Immediately after, record it again. Any created, deleted, or modified path means the test's verdict is `SEC`, and the test entry lists the affected paths in `paths`, sorted ascending by byte value. Otherwise `paths` is absent.

`SEC` outranks every verdict except `CE`. A submission that rewrites `tests/t1.out` to match its own output scores `SEC`, never `AC`.

### 4.5 What the corpus decides

The verdict a test receives, how several applicable verdicts are ranked against
each other, how points are computed and rounded, what a subtask's dependencies do
to it, and how each `compare.mode` decides whether an output matches: all of this
is demonstrated in `task/public/corpus/`, and none of it is written down here.

### 4.7 Interactive subtasks

When `manifest.interactor` is set, tests in subtasks whose tests have no `.out` file run interactively: the interactor is started with the test's `.in` path as its single argument, the submission's stdout is piped to the interactor's stdin, and the interactor's stdout is piped to the submission's stdin.

- Interactor exits `0` → `AC`. Interactor exits non-zero → `WA`.
- When the interactor exits first, the submission is killed and the interactor's verdict stands.
- When neither process writes a byte for `wall_ms`, the verdict is `TLE` with `reason: "wall"`, attributed to the submission. A deadlock is never charged to the interactor.
- All §4.2 limits still apply to the submission. The interactor is never limited and never produces `SEC`.

---

## 5. Session reconstruction

`replay` reconstructs the editing session in `session.jsonl` and writes
`out/session.json`.

`session.jsonl` holds one JSON object per line — an append-only event log of the
editing session that produced `submission/<entry>`.

```json
{"id":"e7","seq":7,"t":1757980001123,"type":"insert","pos":42,"text":"foo"}
{"id":"e8","seq":8,"t":1757980002200,"type":"delete","pos":40,"len":3}
{"id":"e9","seq":9,"t":1757980002900,"type":"paste","pos":10,"text":"...","origin":"external"}
{"id":"e10","seq":10,"t":1757980003000,"type":"focus","state":"lost"}
{"id":"e11","seq":11,"t":1757980004000,"type":"run"}
{"id":"e12","seq":12,"t":1757980005000,"type":"snapshot","sha256":"<hex>"}
```

`origin` is `"external"` or `"internal"`. `state` is `"lost"` or `"gained"`. All
numeric fields are integers.

### 5.2 Applying events

The buffer starts empty. `pos` and `len` count **Unicode codepoints**, never bytes or UTF-16 units.

- `insert` / `paste` insert `text` at `pos`.
- `delete` removes `len` codepoints starting at `pos`.
- `focus` and `run` do not change the buffer.
- `snapshot` asserts that the SHA-256 of the buffer's UTF-8 encoding equals `sha256`.

### 5.3 What the corpus decides

Which order events are applied in and what `seq` and `t` mean for that order,
what happens to repeated lines and to a missing sequence number, what units `pos`
and `len` are counted in, what makes a log malformed, incomplete or divergent and
how those rank against each other, what the statistics count, what is recovered
from a delete, and every integrity signal the engine reports: all of this is
demonstrated in `task/public/corpus/`.

---

## 6. The audit chain

`audit` verifies `session.jsonl` against `session.sig`, which sits beside it in
the bundle, and writes `out/audit.json`.

`session.sig` is a JSON object carrying a schema name, a checkpoint interval, a
list of checkpoints and a root. How the chain over the log is constructed, what
the canonical form of an event is, how checkpoints and the root are compared, and
what each resulting status means, are demonstrated in `task/public/corpus/`.

---

## 7. Output files

Every operation that produces an artifact writes it under `out/` in the bundle.

| file | written by | compared |
|---|---|---|
| `out/report.json` | `grade` | **byte for byte against the oracle** |
| `out/trace.json` | `grade` | not compared |
| `out/session.json` | `replay` | **byte for byte against the oracle** |
| `out/audit.json` | `audit` | **byte for byte against the oracle** |

`trace.json` is the one place timings, memory readings, paths and process ids
belong. Nothing nondeterministic may appear in the other three: they are compared
as bytes, and two runs of your engine on the same bundle must produce the same
ones.

Because `trace.json` is not compared, no example can demonstrate what belongs in
it, so its two rules are stated here:

```json
{"schema":"arbiter/trace/1","jobs":4,"executed":["t1","t2","t4"]}
```

- `executed` lists the tests that actually ran, sorted ascending by byte value,
  so it is the same at any `jobs` value.
- A test that a subtask's dependencies prevented from running never appears in
  it. Such a test is not run and then discarded; it is not run.

The exact shape and rendering of all four — field names, field order, number
format, string escaping, whether a trailing newline is present — is demonstrated
by every `expected/` directory in `task/public/corpus/`.

---

## 8. Crash-safe grading

Grading must be journaled. A test counts as complete only once its result has been **durably written** — a result that reached only a buffer and was lost to `SIGKILL` must be treated as never having happened.

On `grade`, when a journal for this bundle exists:

- reuse results for tests recorded as complete, and do not execute them again;
- re-execute any test that was in flight when the process died;
- discard the journal entirely and start over if any bundle content changed since it was written.

The resulting `report.json` must be byte-identical to the report from an uninterrupted grade of the same bundle. `trace.json` must list only the tests **this invocation** executed.

A grade that completes leaves no journal behind. Journal files live under `out/` and must not appear in `report.json`, `session.json`, or `audit.json`.

---

## 9. Concurrency

`grade` accepts `jobs` between 1 and 8. Tests may run in parallel, but `report.json` must be byte-identical across `jobs` values of 1, 4, and 8 for the same bundle, and each test's limits apply to that test alone.

Tests in `SKIPPED` subtasks never run, whatever the concurrency.

---

## 10. Scale

Every requirement above holds at the sizes below. These are not a stress test
bolted onto the end: a bundle of this size is an ordinary input, and an engine
that is correct only on small ones is not correct.

| Input | Size it must handle |
|---|---|
| events in `session.jsonl` | 1,000,000 |
| tests in one bundle | 1,000 |
| bytes a submission writes to stdout | up to `output_kb`, which may be `262144` |
| bytes in `tests/<id>.out` | the same |

Four properties are measured. Each is measured by comparing one run against
another on the same machine, never against a fixed number of seconds or
megabytes, so that no result depends on the hardware it is taken on.

**Replay cost grows close to linearly with events.** Given a log of `4N` events
and a log of `N` events built the same way, the time to answer `replay` must
grow by a factor of less than 8.

**Grading cost does not depend on bundle size.** Given two bundles with the same
number of tests, the same verdicts and the same points, one carrying test data
many times larger than the other, the time to answer `grade` must differ by a
factor of less than 1.5.

**Memory does not grow with the size of the log.** An engine may hold what its
own output requires — the buffer it reconstructs, and the deleted text it reports
in `session.json` — and an index whose size is the *number* of events, which
de-duplication genuinely needs. It may not hold the log. Given two logs that
produce identical output, one a hundred times the size of the other because its
lines are duplicated, peak resident memory must grow by a factor of less than 2.
This holds for `replay` and for `audit`.

**Memory does not grow with the size of a submission's output.** Given one test
whose output matches its expected file exactly, peak resident memory for 128 MB
of output must be less than three times peak resident memory for 2 MB. This
applies in **every** comparison mode: a mode that holds the output in memory
fails whether or not the others stream. Memory proportional to the longest
single token or line is expected and allowed — `float` cannot decide a token it
has not seen whole — but memory proportional to the whole output is not.

Ratios are repeated and reduced to a median where repetition is affordable, and
`N` is chosen so that a correct engine spends over a second on each timed run,
so that noise cannot decide an outcome. Every threshold above sits well clear of
what a careful implementation measures, in both directions. A single absolute
wall-clock limit applies only as a runaway guard, and an engine that trips it was
not close.

## 11. What you are given

```text
task/
  instruction.md          this file
  public/
    corpus/               worked examples: input bundles and the oracle's exact output
    fixtures/             a few bundles to run against, without expected output
    protocol.md           the line protocol, restated
    smoke-test.sh         a script that drives every operation once
app-setup/
  build.sh                prepare your solution; must exit 0
  start.sh                launch your engine in the foreground
```

`task/public/corpus/README.md` indexes the examples and says what varies in each.
It does not say what rule to draw from any of them: that is the work.

---

## 12. What is scored

Your engine is scored on **complete workflows**, not on individual rules.

A workflow is something a user of this engine would actually do: grade a bundle
whose subtask DAG blocks a dependant; kill the engine in the middle of a grade
and resume it; replay a log whose lines arrived out of order; compare 128 MB of
output in every mode; audit a log that has been tampered with. Each workflow
either works or it does not, and it works only if every rule it touches is right
at the same time.

There is no partial credit inside a workflow, because there is none in the
artifacts either. Section 9 says the three compared files are byte-identical or
they are not. Section 10 says a report is the same at one job and at eight. An
engine with the arithmetic right and the canonical form wrong has not half-built
a report; it has built one nobody can compare.

The workflows are grouped into eleven areas — resource-limit verdicts, the
grading DAG and scoring arithmetic, session reconstruction, the audit chain,
crash-safe resume, integrity signals, output comparison, interactive problems,
byte-determinism, determinism under concurrency, and behaviour at scale — and
each area carries a weight. Your score is the weighted fraction of workflows that
work.

Almost every workflow ends by comparing an artifact against the oracle's bytes.
That makes the rendering of those bytes load-bearing across the whole task rather
than in one area of it: an engine that renders a string differently from the
oracle will fail workflows everywhere, whatever else it gets right. The corpus is
where that rendering is shown.

Individual rules are checked too, in hundreds of separate assertions, and a
failed workflow is reported together with the rules that broke inside it. Those
assertions are **diagnostics**: they tell you what to fix, and they earn no marks
on their own.

Every check is black-box. Nothing imports your code, and nothing inspects your
internals — only the bytes you write, the verdicts you emit, the exit statuses you
produce, and what remains on disk afterwards.

One consequence worth planning around: **depth beats breadth.** An area whose
workflows all work is worth more than two areas where most rules are right and no
workflow completes. If you have to leave something unfinished, leave a whole area
unfinished rather than leaving every area nearly done.
