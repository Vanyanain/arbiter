# Arbiter

A headless grading engine. It is driven over a line-based protocol by the
assessment platform's scheduler, never by a person, and it writes its results as
files rather than returning them.

## What it does today

Given a **bundle** — a submission, a manifest describing the tests and how they
are weighted, the test inputs and expected outputs, and a log of the editing
session that produced the submission — Arbiter can:

- **grade** it: build the submission, run each test, decide a verdict for each,
  and compute the score;
- **replay** it: reconstruct the editing session from its log and report what the
  candidate ended up with;
- **audit** it: check that the session log has not been tampered with;
- and answer a liveness check.

Each operation writes an artifact into the bundle's `out/` directory and returns
a short acknowledgement over the protocol. `docs/protocol.md` has the request and
response shapes.

## How the pieces fit

| Area | What it is responsible for |
|---|---|
| protocol loop | reading requests, dispatching them, reporting errors |
| manifest | validating a bundle's manifest and resolving per-subtask settings |
| grading | running tests, deciding verdicts, applying the subtask dependency graph, computing points |
| comparison | deciding whether a submission's output matches the expected output, in each of the supported modes |
| interactive | the subtask shape where the submission talks to an interactor instead of reading a fixed input |
| session | reconstructing the editing session from its log |
| audit | the tamper-evident chain over the session log |
| journal | making a grade resumable after the process dies part-way through |
| text buffer | the structure the reconstruction edits |

## Properties the engine already holds to

These are load-bearing. Work that changes them is a regression, whatever else it
achieves.

- **Byte-exact artifacts.** Artifacts are serialised in one canonical form, and
  the same input always produces the same bytes. Two runs of the same operation
  on the same bundle are byte-identical.
- **Crash safety.** A grade interrupted part-way resumes without re-running work
  that already finished, and produces the report it would have produced had it
  never been interrupted.
- **Tamper evidence.** The audit chain detects any modification to the session
  log.
- **Bounded cost.** The cost of an operation does not grow with the size of the
  bundle or with the volume of data a submission produces. Memory is allowed to
  grow with the number of events in a session, not with their size.

## Running it

`app-setup/build.sh` prepares the application and `app-setup/start.sh` launches
it. Both already work.

## Known gaps

- Nothing enforces the `limits` block in a manifest. It is validated and then
  ignored, so a submission runs until it chooses to stop. See `docs/limits.md`.
- The session reconstruction reports what the candidate produced but makes no
  judgement about how. See `docs/session-integrity.md`.
- The worker count on a request is accepted and recorded, and then ignored:
  tests are graded one after another. See `docs/concurrency.md`.
