# Arbiter

A deterministic, crash-safe grading and integrity engine — and the evaluation
harness built to prove both that the engine is correct and that the harness
itself is not lying about it.

Arbiter takes a **submission bundle**: a candidate's program, the recorded editing
session that produced it, and a manifest describing the tests. It compiles and runs
the program under enforced CPU, memory and output limits, reconstructs the editing
session from an append-only event log, verifies a tamper-evident hash chain over
that log, derives integrity signals from it, and writes four byte-deterministic
artifacts. Re-grading the same bundle returns the same bytes, always.

The engine is the smaller half of this repository. The larger half is the question
*how do you know?* — and most of the engineering below is about answering it.

```mermaid
flowchart LR
    subgraph BUNDLE["A SUBMISSION BUNDLE"]
        S["submission<br/>the candidate's program"]
        M["manifest<br/>tests, weights, limits"]
        L["session log + signature<br/>append-only event stream"]
    end

    BUNDLE --> ENG{{"arbiter<br/>one JSON request per line, on stdin"}}

    ENG -->|grade| GR["compile, then run every test under<br/>enforced CPU, memory and output limits<br/>across the requested number of workers"]
    ENG -->|replay| RP["reconstruct the editing session<br/>and derive its integrity signals"]
    ENG -->|audit| AU["verify the hash chain<br/>h(i) = sha256(h(i-1) ‖ canonical(event i))"]

    GR --> A1["out/report.json<br/>verdicts and points"]
    GR --> A2["out/trace.json<br/>what ran, and in what order"]
    RP --> A3["out/session.json<br/>the reconstruction and its signals"]
    AU --> A4["out/audit.json<br/>intact, or the first event that broke"]

    A1 --> DET["every byte reproducible<br/>on every re-run, on any machine"]
    A2 --> DET
    A3 --> DET
    A4 --> DET
```

---

## Why byte-determinism is the hard constraint

Every interesting requirement falls out of one rule: **the artifacts must match a
reference oracle byte for byte.** That forces decisions a looser spec lets you
avoid.

- **Canonical JSON** — sorted keys, a fixed escape set, money as two-decimal
  numbers. Two engines that "both output correct JSON" still disagree on bytes.
- **Round-half-to-even in integer cents** — floating-point scoring is not
  reproducible across machines, so points are computed in cents and tie-broken
  to even.
- **A hash chain over the session log** — `h[0] = sha256("arbiter-v1")`, then
  `h[i] = sha256(ascii(h[i-1]) ‖ utf8(canonical(event[i])))`. Tampering with any
  event invalidates every hash after it.
- **Parallelism that cannot be observed** — a request asking for eight workers
  must grade eight tests at once and still produce exactly the bytes a
  single-worker request produced. Concurrency is required to be invisible in the
  output and visible only in the wall clock.
- **Limits that bound cost, not just behaviour** — killing a runaway test must not
  alter any other test's verdict, points or ordering, and must leave nothing of
  the submission running. Cost must not grow with bundle size or with how much a
  submission writes.

`DECISIONS.md` records the 53 places the specification is genuinely ambiguous,
how the reference resolves each, and why.

## Two task shapes

The repository carries the engine in two forms, because the first one turned out
to measure the wrong thing.

**`task/` — greenfield.** A 397-line specification and an empty directory. This
shape measures transcription: a fully-specified task mostly asks whether an agent
can follow a long document carefully.

**`task-v2/` — brownfield.** A working engine with three subsystems surgically
removed (resource limits, session-integrity signals, parallel grading — roughly 480
lines net out of 3,086), an 81-line instruction stating *outcomes only*, and
the precise rules moved into `task-v2/docs/`, where they sit beside the code as
documentation rather than as a brief. This shape asks whether you can read an
unfamiliar codebase and extend it without breaking it.

The brownfield shape is the more honest instrument, and the reasoning behind which
subsystems to remove — and why "remove the hardest part" was the wrong heuristic —
is in `evaluation/CORRECTIONS.md` (C22, C25, C26).

## The verifier, and why it is the harder half

A verifier that scores an incomplete solution low is worthless unless you can show
the low score is the *solution's* fault. Five instruments do that:

**Strict byte-exact scoring.** 200 seeded instances; an instance passes only if all
four artifacts match the oracle byte for byte. No partial credit within an instance.

**Mutation testing.** 16 deliberately bugged copies of the reference, each a single
realistic defect — rounding half-up instead of half-to-even, hashing the raw digest
instead of its ASCII form, ordering a replay by timestamp instead of sequence,
giving every test a private copy of the whole bundle. **All 16 are caught** by the
diagnostic layer. Under the stricter instance layer 13 are caught, and the three
that are not — M12, M15, M16 — fail on properties that artifact bytes *cannot*
express: journal ordering, log retention, and per-test copying cost. They are named
rather than hidden, and the scenario layer covers them.

Every mutant's run file is archived under
[`evaluation/proof-of-work/mutants/`](evaluation/proof-of-work/mutants/), so the
summary table can be checked against the runs behind it.

**A bidirectional derivability proof** (`evaluation/DERIVABILITY.md`). Two
directions, both machine-checked:
*(a)* every rule that decides artifact content is **determined** by the public
corpus — for each rule, a probe implements the nearest plausible wrong reading, and
the corpus must contain an example where probe and oracle differ, or an agent
reading the corpus would be guessing;
*(b)* **zero rules are scored but not taught** — nothing the hidden suite tests is
absent from the public material. A rule taught only by prose must have its sentence
located in a shipping document, and the document is named.
The document set is *selected per task shape, never unioned* — letting the
greenfield specification "teach" a brownfield rule would be exactly the failure
this proof exists to catch.

**Oracle anchoring.** Thresholds are measured against a correct engine running on
the same machine in the same run, not against absolute constants. A ratio
calibrated on one machine is a latent failure on someone else's — see C27, where
precisely that happened.

**Workspace isolation.** Each shape has a generator that builds the agent's
workspace and then *proves* the private material is unreachable from it, refusing
to proceed if any assertion fails.

`npm run generate` (greenfield) ships `task/` and `app-setup/` and asserts 5
properties: no path named `evaluation` or `reference`, no symlinks out of the
tree, the workspace is not inside the repository, no ancestor of it reaches a
checkout of this project, and no shipped file carries a path back into the
repository.

`npm run generate:v2` (brownfield) ships `instruction.md`, `docs/`, `src/` and
`app-setup/`, and asserts 11 of its own: the top level is exactly those four
entries, no VCS or build directory ships, no symlinks, every shipped file is
readable, no shipped source names any piece of the removed implementation, nothing
names the grader or the corpus, every import is a standard-library module or a file
in the tree, no setup script reaches for a package manager or the network, the
build succeeds and the engine answers a ping from a cold offline checkout, and the
reference reproduces every shipped worked example byte for byte.

The two sets overlap but neither contains the other: the greenfield proof is about
*containment* (what the workspace can reach), the brownfield proof about *contents*
(what the workspace reveals and whether it runs).

## The corrections log

`evaluation/CORRECTIONS.md` is 28 entries recording every requirement that turned
out to be unsatisfiable, every threshold that was wrong, and every defect in the
verifier itself. A sample of the titles:

- *C10 — I invented a requirement, and a model was right to fail it*
- *C17 — Two leaked engines made nine hours of measurement load-contaminated*
- *C19 — The spec-taught classification was reported before it was implemented*
- *C20 — Two filters agreed to hide 256 of the 316 diagnostics, and "no checks ran" reads like a pass*
- *C21 — The strict score is not reproducible to better than ~1 instance, and the cause is the solution*
- *C27 — The reviewer reproduced a flake I could not, and the cause was a threshold calibrated to one machine*
- *C28 — The rename in C27 made a working check report as a verifier defect*

This is the part of the repository worth reading first. A benchmark whose author
cannot name its defects has not been tested; it has been asserted.

## Repository layout

```mermaid
flowchart LR
    ROOT(["arbiter/"])

    ROOT --> TASK["THE TASK<br/>two shapes of one problem"]
    ROOT --> ENG["THE ENGINE<br/>what a solution has to become"]
    ROOT --> VER["THE VERIFIER<br/>private — proves the score is real"]

    TASK --> G["task/<br/>greenfield: a spec, an empty directory"]
    TASK --> B["task-v2/<br/>brownfield: a working engine, three gaps"]
    G --> GP["public/<br/>example bundles, protocol reference"]
    B --> BD["docs/<br/>the precise rules, as documentation"]
    BD --> BE["examples/<br/>three worked examples"]

    ENG --> E1["base-app/<br/>three subsystems removed"]
    ENG --> E2["reference/<br/>the complete engine, and the oracle"]
    ENG --> E3["app-setup/<br/>build · start · reset, offline"]

    VER --> V1["tests/<br/>322 hidden checks, by area"]
    VER --> V2["fixtures/<br/>hidden bundles"]
    VER --> V3["mutants/<br/>16 deliberately bugged copies"]
    VER --> V4["runner/<br/>harness · scoring · generation"]
    VER --> V5["proof-of-work/<br/>runs, mutant results, evaluations"]
    VER --> V6["CORRECTIONS.md<br/>28 recorded defects, and their fixes"]
    VER --> V7["DERIVABILITY.md<br/>the generated proof"]
```

## Commands

| Command | Does |
|---|---|
| `npm run check:reference` | Score the reference; must report 100% |
| `npm run check:mutants` | Apply each mutant and confirm the suite catches it |
| `npm run check:derivability` | Regenerate the derivability proof |
| `npm run lint` | Verify weights sum to 1.0 and every check is mapped |
| `npm run generate -- --out <dir>` | Build the greenfield workspace and prove its isolation (5 assertions) |
| `npm run generate:v2 -- --out <dir>` | Build the brownfield workspace and prove its isolation (11 assertions) |
| `npm run score -- --solution <dir>` | Score a solution against the hidden suite |
| `npm run check:memory` | Confirm no task knowledge is present before an evaluation run |

Node ≥ 18 and `python3` on `PATH`. No third-party dependencies, no network.

To drive the engine by hand:

```bash
ARBITER_SOLUTION_DIR=reference bash app-setup/start.sh
```

then send newline-delimited JSON on stdin:

```json
{"op":"grade","bundle":"task/public/fixtures/pass","jobs":1}
```

Artifacts appear under that bundle's `out/` directory.

## Results

```mermaid
flowchart TD
    SOL(["a solution"]) --> GATE{"does it build,<br/>and answer the protocol?"}

    GATE -->|no| ZERO["0% with a named reason<br/>a failed submission, not a low score"]
    GATE -->|yes| LAY["three scored layers"]

    LAY --> L1["STRICT INSTANCES · 0.81<br/>200 seeded bundles. An instance passes<br/>only if all four artifacts match the<br/>oracle byte for byte. No partial credit."]
    LAY --> L2["RECOVERY · 0.13<br/>crash and resume, journal ordering,<br/>log retention"]
    LAY --> L3["SCALE · 0.06<br/>cost measured against a correct engine<br/>running on the same machine"]

    L1 --> TOT["weighted total<br/>the three weights sum to exactly 1.0"]
    L2 --> TOT
    L3 --> TOT

    LAY -.->|runs alongside, unweighted| DIAG["322 DIAGNOSTICS<br/>every check runs and is reported.<br/>This is the diagnosis, not the score."]
```

| | |
|---|---|
| Reference implementation | 100.00% — 200/200 strict instances, 322/322 diagnostics, on an idle machine |
| Mutants | 16 of 16 killed on the diagnostic layer; 13 of 16 under strict instance scoring, the three survivors being properties artifact bytes cannot express |
| Derivability | 36 probes — 32 determined by the public corpus, 1 taught by the specification and verified against its text, 0 scored but not taught |
| Scoring stability | Repeated runs agree to within ~1 instance; the residual is the solution's nondeterminism, not the verifier's (C21) |

Weights live in `evaluation/scoring.yml` and sum to exactly 1.0. Strict instances
carry 0.81, with crash-recovery at 0.13 and scale at 0.06 kept on a scenario layer
because journal ordering, log retention and per-test copying cost are not
expressible in artifact bytes.

Two conditions end a run at zero with a named reason rather than a spread of
failures: a build that does not succeed, and a solution that never answers the
protocol. Neither produces a percentage — a solution that cannot be launched is a
failed submission, not a low score.

Every check asserts only externally observable state: artifact bytes, emitted
verdicts, process exit statuses, and what remains on disk. Nothing imports a
solution's code.

## Known gaps

Stated here rather than left to be discovered:

- **The strict mutant summary is older than the rest of the archive.**
  `strict.json` and `strict-summary.txt` were generated before the C27 threshold
  change, and the full sweep deletes them on every run (they are written by a
  different script), so they were restored rather than regenerated. The 13-of-16
  strict figure has not been re-derived on the current tree.
- **At least one strict instance is load-sensitive.** On an idle machine the
  reference scores 100.00%. Scored again while other work ran on the same
  machine, one instance at 12-feature density failed on its verdict and reason
  fields — the resource-limit verdicts, whose measurement depends on wall-clock
  behaviour. The run is reproducible to 100% only when nothing competes with it,
  which is a property of the harness, not of the engine under test.
- **The scale layer was calibrated on one machine.** C27 fixed the specific
  threshold by anchoring it to the oracle, but no check has been validated across
  heterogeneous hardware, and that is where the last two timing defects came from.
- **One frontier model was evaluated, not a panel.** Calibrating difficulty against
  a single model family risks skewing the task set toward that family's particular
  weaknesses. A second family was planned and never run.
- **The strict score is reproducible only to ~1 instance** (C21). The cause is
  traced to the solution rather than the oracle, but it is not eliminated.

## Licence

MIT — see `LICENSE`.
