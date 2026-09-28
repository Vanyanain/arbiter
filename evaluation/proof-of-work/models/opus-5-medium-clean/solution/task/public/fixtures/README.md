# Public fixtures

Complete bundles you can run Arbiter against while you build it. Each one
demonstrates a single behaviour from `task/instruction.md`.

These are a sanity check, not the grader. Passing on all of them says
nothing about your score: the suite that scores you is larger, is hidden,
and asserts on the exact bytes of the files you write.

| Bundle | What it shows |
|---|---|
| `pass` | Every test passes; a dependent subtask runs because its dependency earned full weight. |
| `compile-error` | A submission that does not compile: every subtask CE, no test executed. |
| `tle-cpu` | A CPU-bound loop against a 300 ms CPU budget. |
| `tle-wall` | A sleeping submission against a 400 ms wall budget: no CPU consumed at all. |
| `mle` | Resident memory grows past a 64 MB budget. |
| `ole` | stdout floods past a 4 KB budget; the captured output is truncated to exactly 4096 bytes. |
| `runtime-error` | The submission exits non-zero of its own accord. |
| `containment` | The submission rewrites tests/t1.out to match its own output. SEC, never AC. |
| `interactive` | An interactive subtask: the interactor drives the exchange and exits 0. |
| `session-clean` | A well-formed log that reconstructs the submission exactly. |
| `session-out-of-order` | The same events, written to the file in reverse: seq is the only ordering authority. |
| `session-duplicated` | Repeated lines: two lines with the same id are the same event, and a duplicate is not tampering. |
| `session-gapped` | seq 4 is missing: replay stops at the hole and the chain never reaches the end. |
| `session-divergent` | An authentic log whose snapshot disagrees with the buffer: DIVERGENT session, intact chain. |
| `session-tampered` | The timestamp of the run event was edited after signing: the log replays fine, the chain does not. |
