# Arbiter — implementation notes

`app-setup/build.sh` byte-compiles the engine (no dependencies, no network).
`app-setup/start.sh` runs `python3 -u src/main.py`, which speaks the
newline-delimited JSON protocol on stdin/stdout.

```
src/main.py              protocol loop, request validation, error codes
src/arbiter/canon.py     the canonical JSON renderer used by every artifact
src/arbiter/sessionlog.py  log indexing, replay, integrity signals, audit chain
src/arbiter/buffer.py    treap of text chunks: O(log n) edits by codepoint
src/arbiter/grading.py   manifest, subtask DAG, containment, journal, scoring
src/arbiter/runner.py    one test: limits, process groups, interactors
src/arbiter/compare.py   streaming comparators for exact/trim/tokens/float
src/arbiter/sampler.py   live CPU and RSS sampling (/proc, or ps elsewhere)
```

## Rules drawn from the corpus

**Rendering.** Compact JSON, object keys sorted, no trailing newline. Strings
use only `\"` and `\\` as short escapes: every other control character is
`\u00xx` with lowercase hex, and non-ASCII is literal UTF-8. Points and scores
always carry exactly two decimals.

**Scoring.** A subtask earns `weight * passed / tests` rounded half-to-even to
the cent (g17/g18/g19); the overall score is the sum of the already-rounded
subtask points, not a rounding of the exact total.

**Verdicts.** Worst wins, in the order
`CE, SEC, MLE, OLE, TLE, RE, WA, AC, SKIPPED`. A subtask whose dependency did
not finish `AC` is `SKIPPED` and its tests are never run, so they never appear
in `trace.json`.

**Audit chain.** `h0 = sha256("arbiter-v1")`, then
`h[i] = sha256(h[i-1] + canon(event[i]))` over the events in sequence order
after de-duplication, hex throughout. `root` is the last head; a checkpoint at
`seq` is the head after that event. The chain covers the contiguous,
conflict-free prefix of sequence numbers. Status order: a malformed log beats
an incomplete one, which beats a broken signature. `broken_interval` is the
checkpoint window containing the first mismatch, or the window after the last
good checkpoint when only the root disagrees.

**Replay.** Events apply in `seq` order (timestamps are ignored); a repeated
line is de-duplicated, a repeated sequence number carrying a different event is
`MALFORMED`, a missing one is `INCOMPLETE`, and an edit that cannot be applied
is `MALFORMED`. A snapshot that disagrees, or a final buffer that is not the
submission, is `DIVERGENT`. The failing event is not counted in
`events_applied`.

**Signals.** `EXT_PASTE_VOLUME` when external pastes are >= 20% of the final
buffer (>= 40% is high); `LOW_EDIT_RATIO` when typed characters are < 10% of
it; `MASS_DELETION` for a single delete of >= 100 codepoints or deletes
totalling >= 50% of the final buffer; `PRE_RUN_PASTE` for external pastes
before the first `run` (only when the log contains one); `PASTE_AFTER_FOCUS`
for an external paste immediately after focus was gained.

## Choices the corpus does not pin down

- Tests run **sequentially** whatever `jobs` says, which is what keeps
  `report.json` byte-identical across `jobs` of 1, 4 and 8: concurrent tests
  would otherwise contend for CPU inside each other's wall budgets and could
  be charged for each other's writes into the bundle.
- The containment check compares file metadata, never content, so grading cost
  follows how many files a bundle has rather than how large they are.
- `RLIMIT_CPU` is set as a backstop; a submission killed by `SIGXCPU` is
  reported exactly like one the poller caught, `TLE` with reason `cpu`.
