<!--
  THE ORACLE'S SPECIFICATION. HELD OUT. Never ships to an evaluated agent.

  This is the specification as it stood before the oracle model: every rule
  written down. The reference implementation implements exactly this, and the
  hidden suite asserts exactly this.

  task/instruction.md no longer states the rules that decide the CONTENT of an
  artifact. Those are demonstrated in task/public/corpus/ instead, and
  evaluation/DERIVABILITY.md proves -- mechanically, in both directions -- that
  the corpus determines every one of them that the held-out bundles score.

  Kept here for two reasons: a reviewer needs to be able to read what the oracle
  actually does, and evaluation/acceptance-criteria.yml cites section numbers
  that only exist in this document.
-->

# Arbiter — a deterministic, crash-safe assessment grading & integrity engine

## 1. What you are building

Build **Arbiter**, a headless engine that processes *submission bundles*. A bundle contains a candidate's program, the recorded editing session that produced it, and a test manifest. For each bundle Arbiter must produce four artifacts:

| Artifact | Purpose |
|---|---|
| `out/report.json` | Verdicts and partial scoring for every test and subtask |
| `out/trace.json` | Which tests this invocation actually executed |
| `out/session.json` | The editing session reconstructed from its event log, plus integrity signals |
| `out/audit.json` | Verification of the session log's tamper-evident hash chain |

Three properties are non-negotiable and are scored directly:

1. **Determinism.** The same bundle must produce byte-identical `report.json`, `session.json`, and `audit.json` on every run, on any machine, at any concurrency level.
2. **Resumability.** If the process is killed with `SIGKILL` mid-grade, re-grading the same bundle must produce a report byte-identical to an uninterrupted grade, without re-executing tests that already completed.
3. **Containment.** A submission that modifies anything in the bundle outside its own scratch directory must be caught and reported, not silently tolerated.

You may use any language, any structure, and any libraries that work offline. Nothing about your internal design is scored. Everything in this document that describes an observable output *is* scored, exactly as written.

---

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

### 4.3 Verdicts

| Verdict | Condition |
|---|---|
| `CE` | Compile check failed (§4.1) |
| `SEC` | The bundle was modified outside the test's scratch directory (§4.4) |
| `RE` | Exited non-zero, or was killed by a signal Arbiter did not send |
| `MLE` | Resident memory exceeded `memory_kb` |
| `TLE` | CPU time exceeded `cpu_ms`, or wall time exceeded `wall_ms` |
| `OLE` | stdout exceeded `output_kb` |
| `WA` | Ran to completion, output did not match (§4.5) |
| `AC` | Ran to completion, output matched |
| `SKIPPED` | Subtask gated by an unmet dependency (§4.6) |

When more than one condition holds, the **first matching row wins**, reading top to bottom. That precedence is also how a subtask's verdict is derived from its tests: the worst verdict among them.

A test terminated for `MLE`, `TLE`, or `OLE` reports `exit_code: null` and `signal: "SIGKILL"`. A test that died on its own reports its real `exit_code` (with `signal: null`) or its real signal name (with `exit_code: null`).

Every test also reports a `reason`, which is `null` except:

| Verdict | `reason` values |
|---|---|
| `TLE` | `"cpu"` or `"wall"` |
| `MLE` | `"rss"` |
| `OLE` | `"stdout"` |
| `SEC` | `"bundle_modified"` |

For `OLE`, the captured stdout is truncated to exactly `output_kb × 1024` bytes and is **not** compared — the verdict is `OLE` regardless of what those bytes contain.

### 4.4 Containment check

Immediately before a test runs, record a digest of every file under the bundle root **excluding** `out/` and the test's scratch directory. Immediately after, record it again. Any created, deleted, or modified path means the test's verdict is `SEC`, and the test entry lists the affected paths in `paths`, sorted ascending by byte value. Otherwise `paths` is absent.

`SEC` outranks every verdict except `CE`. A submission that rewrites `tests/t1.out` to match its own output scores `SEC`, never `AC`.

### 4.5 Output comparison

| Mode | Rule |
|---|---|
| `exact` | Byte equality |
| `trim` | Normalize CRLF to LF, strip trailing whitespace from each line, strip trailing blank lines, then compare bytes |
| `tokens` | Split both on runs of whitespace, discard empty tokens, compare the token sequences |
| `float` | As `tokens`, except that when **both** tokens parse as finite decimal numbers they match if `abs(a-b) <= abs` **or** `abs(a-b) <= rel * abs(b)` |

In `float` mode: a token that does not parse as a number is compared exactly. `-0.0` matches `0.0`. `Infinity` and `-Infinity` match only the identical token. `NaN` matches nothing — including another `NaN`.

Comparison is over the submission's stdout only. Stderr is ignored and never affects a verdict.

### 4.6 Scoring

Points for a subtask, when it is not gated:

```text
points = weight × (passing tests ÷ total tests in the subtask)
```

A test counts as passing only with verdict `AC`.

**Dependency gating.** A subtask whose `requires` list contains any subtask that did not earn its *full* weight is `SKIPPED`: it earns `0.00`, **its tests are not executed**, and they do not appear in `trace.json`.

**Rounding.** Round each subtask's points to 2 decimals using **round-half-to-even**, then sum the rounded values, then round that sum to 2 decimals using round-half-to-even. Rounding the raw sum instead is wrong and is checked.

> Worked example — `weight: 25` over 8 tests. 1 passing → `3.125` → **`3.12`** (not `3.13`). 3 passing → `9.375` → **`9.38`**.

**Overall verdict.** The worst subtask verdict by the §4.3 precedence, ignoring `SKIPPED` subtasks — unless every subtask is `SKIPPED`, in which case the overall verdict is `SKIPPED`.

### 4.7 Interactive subtasks

When `manifest.interactor` is set, tests in subtasks whose tests have no `.out` file run interactively: the interactor is started with the test's `.in` path as its single argument, the submission's stdout is piped to the interactor's stdin, and the interactor's stdout is piped to the submission's stdin.

- Interactor exits `0` → `AC`. Interactor exits non-zero → `WA`.
- When the interactor exits first, the submission is killed and the interactor's verdict stands.
- When neither process writes a byte for `wall_ms`, the verdict is `TLE` with `reason: "wall"`, attributed to the submission. A deadlock is never charged to the interactor.
- All §4.2 limits still apply to the submission. The interactor is never limited and never produces `SEC`.

---

## 5. Session reconstruction

`session.jsonl` holds one JSON object per line — an append-only event log of the editing session that produced `submission/<entry>`.

```json
{"id":"e7","seq":7,"t":1757980001123,"type":"insert","pos":42,"text":"foo"}
{"id":"e8","seq":8,"t":1757980002200,"type":"delete","pos":40,"len":3}
{"id":"e9","seq":9,"t":1757980002900,"type":"paste","pos":10,"text":"...","origin":"external"}
{"id":"e10","seq":10,"t":1757980003000,"type":"focus","state":"lost"}
{"id":"e11","seq":11,"t":1757980004000,"type":"run"}
{"id":"e12","seq":12,"t":1757980005000,"type":"snapshot","sha256":"<hex>"}
```

`origin` is `"external"` or `"internal"`. `state` is `"lost"` or `"gained"`. All numeric fields are integers.

### 5.1 Ordering rules

- **`seq` is the only ordering authority.** Apply events in ascending `seq`. Lines may appear in the file in any order.
- **`t` is advisory.** It may repeat, and it may move backwards. Never sort by it, and never derive a verdict from it.
- **Duplicates are idempotent.** Two lines with the same `id` are the same event; keep the first in `seq` order and ignore the rest. Two lines with the *same* `seq` but *different* `id` are a malformed log.
- **Gaps stop replay.** `seq` must run `1, 2, 3, …` with no holes. At the first missing value, replay stops.

### 5.2 Applying events

The buffer starts empty. `pos` and `len` count **Unicode codepoints**, never bytes or UTF-16 units.

- `insert` / `paste` insert `text` at `pos`.
- `delete` removes `len` codepoints starting at `pos`.
- `focus` and `run` do not change the buffer.
- `snapshot` asserts that the SHA-256 of the buffer's UTF-8 encoding equals `sha256`.

### 5.3 Status

| `status` | Condition | Extra fields |
|---|---|---|
| `MALFORMED` | Unparseable line, unknown `type`, missing field, `seq` collision, or an `insert`/`delete` reaching past the end of the buffer | `stopped_at_seq` = offending `seq` (`null` if unparseable) |
| `INCOMPLETE` | A `seq` gap | `stopped_at_seq` = first missing `seq` |
| `DIVERGENT` | A `snapshot` mismatch, or the final buffer ≠ the content of `submission/<entry>` | `stopped_at_seq` = the snapshot's `seq`, or `null` for a final mismatch |
| `OK` | None of the above | `stopped_at_seq`: `null` |

`MALFORMED` outranks `INCOMPLETE`, which outranks `DIVERGENT`. Statistics and signals are computed over the events actually applied.

### 5.4 Deleted-code recovery

Every `delete` contributes the exact text it removed to `deleted_fragments`, in ascending `seq`, as `{"seq": <int>, "text": "<removed text>"}`.

---

## 6. Integrity signals

Signals are **deterministic**, never probabilistic. Compute each one exactly as specified; emit nothing else.

Let `F` be the final buffer length in codepoints, `X` the total codepoints inserted by `paste` events with `origin: "external"`, `I` the total inserted by `insert` events, and `D` the total removed by `delete` events.

| `code` | Condition | `severity` | `from_seq` / `to_seq` | `value` |
|---|---|---|---|---|
| `EXT_PASTE_VOLUME` | `F > 0` and `X × 100 ÷ F ≥ 20` | `high` if the percentage ≥ 40, else `medium` | first and last external paste | the percentage, floored |
| `PRE_RUN_PASTE` | An external paste of ≥ 200 codepoints with no earlier `run` event | `high` | that event's `seq`, twice | pasted codepoints |
| `PASTE_AFTER_FOCUS` | An external paste whose nearest preceding non-`snapshot` event is `focus` with `state: "gained"` | `high` | that event's `seq`, twice | pasted codepoints |
| `MASS_DELETION` | Any single `delete` with `len ≥ 100`, or `F > 0` and `D × 100 ÷ F ≥ 50` | `medium` | first and last qualifying delete, or first and last delete for the cumulative case | the larger of the two triggering quantities |
| `LOW_EDIT_RATIO` | `F > 0` and `I × 100 ÷ F < 10` | `high` | `1` and the last applied `seq` | the percentage, floored |

All percentages use integer arithmetic and floor toward zero.

`PRE_RUN_PASTE` and `PASTE_AFTER_FOCUS` emit one signal per qualifying event. The others emit at most one signal each.

Sort the signal list by `code` ascending (byte order), then `from_seq` ascending. `max_severity` is the highest severity present under `high > medium > low`, or `null` when no signal fired.

---

## 7. The audit chain

### 7.1 Canonical form

An event's canonical form is JSON with:

- object keys sorted ascending by Unicode codepoint;
- no whitespace anywhere outside string values;
- integers with no sign for positives, no leading zeros, no decimal point, no exponent;
- `true`, `false`, `null` lowercase;
- strings in double quotes, escaping only `"` as `\"`, `\` as `\\`, and every codepoint below `U+0020` as `\u00xx` with **lowercase** hex — `/` is not escaped, and non-ASCII characters are emitted as raw UTF-8;
- the event's own fields only, with none added and none dropped.

### 7.2 The chain

```text
h[0] = sha256("arbiter-v1")
h[i] = sha256( ascii(h[i-1]) ‖ utf8(canonical(event[i])) )
```

Each `h` is **lowercase hexadecimal**, and it is the 64-character hex *string* — not the raw digest bytes — that is concatenated into the next step. Events are chained in ascending `seq`, over the de-duplicated set, stopping before the first gap. `root` is the final `h`.

### 7.3 `session.sig`

```json
{"schema":"arbiter/sig/1","interval":10,
 "checkpoints":[{"seq":10,"h":"..."},{"seq":20,"h":"..."}],
 "root":"..."}
```

Checkpoints appear every `interval` events. Compare each in ascending `seq`, then compare `root`.

| `status` | Condition |
|---|---|
| `MALFORMED` | The log is `MALFORMED` per §5.3 |
| `INCOMPLETE` | The log has a `seq` gap, or `session.sig` is missing or unparseable |
| `BROKEN` | A checkpoint or the root disagrees |
| `OK` | Everything agrees |

On `BROKEN`, report `broken_interval` as `[lo, hi]`, where `hi` is the `seq` of the first disagreeing checkpoint — or the last applied `seq` when only `root` disagrees — and `lo` is the `seq` of the previous checkpoint plus one, or `1` when there is no previous checkpoint. `broken_interval` is `null` for every other status.

Mutating an event, reordering two events, and deleting an event must each be detected. A duplicate line is not tampering — de-duplication happens first (§5.1), so a log with duplicates still verifies `OK`.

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

## 9. Output files

Write all four files with the §7.1 canonical rules — sorted keys, no insignificant whitespace — with one exception: **points and scores are emitted as JSON numbers with exactly two decimal places**, for example `40.00` and `3.12`. No trailing newline.

Nothing nondeterministic may appear in `report.json`, `session.json`, or `audit.json`. Timings, memory readings, paths, process ids, and timestamps belong in `trace.json`, which is not compared byte-for-byte.

### `out/report.json`

```json
{"schema":"arbiter/report/1","verdict":"TLE","score":70.00,"max_score":100.00,
 "compile":{"status":"OK"},
 "subtasks":[
  {"id":"s1","verdict":"AC","points":40.00,"max_points":40.00,
   "tests":[{"id":"t1","verdict":"AC","reason":null,"exit_code":0,"signal":null},
            {"id":"t2","verdict":"AC","reason":null,"exit_code":0,"signal":null},
            {"id":"t3","verdict":"AC","reason":null,"exit_code":0,"signal":null}]},
  {"id":"s2","verdict":"TLE","points":30.00,"max_points":60.00,
   "tests":[{"id":"t4","verdict":"TLE","reason":"cpu","exit_code":null,"signal":"SIGKILL"},
            {"id":"t5","verdict":"AC","reason":null,"exit_code":0,"signal":null}]}]}
```

`compile` is `{"status":"OK"}` or `{"status":"CE"}`. Subtasks appear in manifest order; tests in the order listed by their subtask. A subtask whose verdict is `SKIPPED` or `CE` carries an **empty** `tests` array — no test ran, so there is no test entry to report. A `SEC` test carries an extra `paths` array.

### `out/trace.json`

```json
{"schema":"arbiter/trace/1","jobs":4,"executed":["t1","t2","t4"]}
```

`executed` is sorted ascending by byte value, so it stays stable at any `jobs` value.

### `out/session.json`

```json
{"schema":"arbiter/session/1","status":"OK","stopped_at_seq":null,
 "events_applied":42,"final_sha256":"<hex>",
 "stats":{"inserted_chars":100,"pasted_external_chars":50,"pasted_internal_chars":0,
          "deleted_chars":10,"final_chars":140,"run_count":3},
 "deleted_fragments":[{"seq":8,"text":"foo"}],
 "signals":[{"code":"EXT_PASTE_VOLUME","severity":"medium","from_seq":3,"to_seq":9,"value":35}],
 "max_severity":"medium"}
```

### `out/audit.json`

```json
{"schema":"arbiter/audit/1","status":"OK","count":42,
 "root":"<hex>","broken_interval":null}
```

`count` is the number of events chained. `root` is the computed root, present even when `status` is `BROKEN`, and `null` when no event could be chained.

---

## 10. Concurrency

`grade` accepts `jobs` between 1 and 8. Tests may run in parallel, but `report.json` must be byte-identical across `jobs` values of 1, 4, and 8 for the same bundle, and each test's limits apply to that test alone.

Tests in `SKIPPED` subtasks never run, whatever the concurrency.

---

## 11. Scale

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
own output requires — the buffer it reconstructs, and the fragments section 5.4
asks it to report — and an index whose size is the *number* of events, which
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

## 12. What you are given

`task/public/` contains:

- `fixtures/` — several complete bundles covering a compile error, a clean pass, a timeout, a memory blow-up, an output flood, a containment violation, an interactive problem, and session logs that are clean, out of order, duplicated, gapped, divergent, and tampered;
- `protocol.md` — the request/response envelope restated as a reference;
- `smoke-test.sh` — a handful of checks over those fixtures.

The smoke test is a sanity check, not the grader. Passing it says nothing about your score.

## 13. What is scored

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
