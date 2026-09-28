# DECISIONS

Points where `task/instruction.md` is genuinely ambiguous, how the reference
resolves them, and why. Each is implemented consistently across the engine; the
code cites these identifiers where the resolution is not obvious from context.

The spec is authoritative wherever it is explicit. Nothing here overrides it.

---

## Protocol

**D1 — A blank line on stdin is not a request.**
§2 says "one JSON request object per line". A line that is empty or whitespace
carries no request, so it is skipped silently rather than answered. Answering it
would put a response on stdout that no request is waiting for, which would
desynchronise "exactly one JSON response object per line, in request order".

**D2 — A line that is not parseable JSON gets `E_OP` with `"op": null`.**
There is no `E_PARSE`. Such a line has no `op`, and `E_OP` is defined as
"unknown or missing `op`", so that is the closest fit. `op` echoes back as
`null` because no string was supplied.

**D3 — A relative `bundle` path is resolved, not rejected.**
§2.1 documents `bundle` as an absolute path, which describes what the caller
sends rather than a validation rule. A relative path is resolved against the
working directory. Leniency here can never change the outcome for a caller that
follows the spec.

**D4 — Argument checks run before path checks, which run before manifest checks.**
An absent or non-string `bundle` field, and a `jobs` value that is not an
integer in 1..8, are *missing or out-of-range fields* and produce `E_ARGS`. A
`bundle` string that does not resolve to a readable directory produces
`E_BUNDLE`. `jobs` absent or `null` means the documented default of 1. So the
order is: unknown op → `E_OP`; bad fields → `E_ARGS`; unusable path →
`E_BUNDLE`; bad manifest → `E_MANIFEST`.

**D5 — Manifest validation is stricter than the listed rejection conditions.**
§3.1 lists six conditions that must be rejected and also says the manifest is
rejected for "violating §3.1" generally. Every field the engine has to use is
therefore type-checked: `language` in {python, node}, `entry` a non-empty
string, `compare.mode` one of the four modes, each limit a positive integer,
`subtasks` a non-empty array, each `tests` array non-empty, and each `weight` a
non-negative **integer**. Integer weights are what make "sum to exactly 100"
exact and what keep the §4.6 arithmetic in integer cents. An empty `tests` array
is rejected because `passing ÷ total` is undefined for it.

**D6 — In `float` mode, an absent `abs` or `rel` means zero tolerance.**
§3.1 says the two keys "appear only for float", not that they are mandatory
when it is selected. Absent means no tolerance of that kind, which degrades
`float` toward `tokens` rather than failing the manifest.

**D7 — "any id is duplicated" covers subtask ids and test ids.**
Both are ids in the manifest. A test id is therefore unique across the whole
manifest, not merely within its subtask — which also keeps `executed`, the
journal and scratch directories unambiguously keyed.

**D8 — Manifest validity is required for `replay` and `audit`, not only `grade`.**
The error table in §2.2 is not scoped to one op. `replay` needs `entry` from the
manifest in any case; `audit` is held to the same rule so the three bundle ops
behave uniformly. A missing `session.jsonl` is `E_BUNDLE` for `replay` and
`audit`: the bundle is unreadable for what was asked.

**D9 — An unexpected internal error answers `E_BUNDLE` and never terminates the process.**
§2.2 requires that a failed request never kill the engine, and offers no generic
code. Anything unforeseen while serving a bundle op is reported as `E_BUNDLE`
with the stack on stderr, which is explicitly "diagnostics only".

---

## Grading and containment

**D10 — Each test runs against a private copy of the bundle.**
§4.2 requires a fresh scratch directory per test; §4.4 requires digesting "every
file under the bundle root excluding `out/` and the test's scratch directory";
§10 requires `report.json` to be byte-identical at `jobs` 1, 4 and 8. Those three
cannot hold together if concurrent tests share one bundle: whichever test digests
first is blamed for whatever any of them wrote, so attribution — and therefore
`paths` — would depend on scheduling.

So before each test the bundle is copied (everything but `out/`) to
`out/.arbiter/work/<test-id>/`, the scratch directory is `scratch/` inside that
copy, and the before/after digests cover the copy excluding `scratch/`. The
submission's own view of "the bundle" — whether it walks up from `__file__` or
climbs out of the scratch directory with `../` — is its copy, so an escape is
attributable to exactly one test at any concurrency, and detection repeats
identically on every grade because every test starts from pristine content.

The graded bundle is consequently never damaged, which is what §1.3 asks for:
the violation is caught and reported rather than silently tolerated. Expected
output is read from the pristine bundle, never from the copy, so a submission
that rewrites `tests/t1.out` to match its own output cannot influence the
comparison even in principle. It scores `SEC`.

**D11 — `paths` are bundle-relative POSIX paths.**
§9 forbids anything nondeterministic in `report.json`, and absolute paths differ
per machine and per run. Paths are relative to the bundle root (`tests/t1.out`),
sorted ascending by byte value as §4.4 requires.

**D12 — The containment digest covers files, directories and symlinks.**
"Every file" is read to mean every path, so `mkdir evil` and a new symlink are
caught as created paths, not only file writes. Files are compared by SHA-256 of
their content, so a touch that changes only mtime is not a modification.

**D13 — A `SEC` test reports the exit status it actually produced.**
§4.3 fixes `exit_code`/`signal` for tests Arbiter terminated and for tests that
died on their own, and says nothing about `SEC`, which is orthogonal to how the
process ended. The real exit code and signal are reported alongside `paths`.

**D14 — On `CE`, every subtask carries an empty `tests` array.**
§4.1 says no test is executed, and §9 spells out an empty `tests` array only for
`SKIPPED`. Tests that never ran have no entries to report, so the same shape is
used.

**D15 — The child environment is pinned for determinism.**
Submissions run with `PYTHONHASHSEED=0` (so a submission's own set and dict
iteration cannot vary run to run), `PYTHONUNBUFFERED=1` (so interactive pairs
cannot deadlock on a buffered writer), `PYTHONIOENCODING=utf-8`, and `HOME` and
`TMPDIR` pointed at the scratch directory. `PYTHONDONTWRITEBYTECODE=1` and
`PYTHONPYCACHEPREFIX` keep the interpreter from writing `__pycache__` into the
bundle — both during the §4.1 compile check and during tests. Without that, the
compile step would mutate the bundle it is about to grade and invalidate its own
journal on the next invocation, breaking resume.

**D16 — Resource limits are enforced by sampling, and peaks are monotonic.**
Resident memory is sampled and the process group killed when it exceeds
`memory_kb`; no address-space rlimit is used, because that only makes the
allocation fail and leaves nothing observable. CPU time and RSS are summed over
every process in the group, and the recorded peak only ever rises, so a forked
child that exits between samples cannot erase what it consumed. Within one
sample, memory is checked before CPU, matching the §4.3 precedence where `MLE`
outranks `TLE`.

**D17 — `trace.json` also carries a `runs` array.**
§9 states that timings, memory readings and process ids "belong in `trace.json`,
which is not compared byte-for-byte". The per-test timings live there under
`runs`; `schema`, `jobs` and `executed` are exactly as specified.

---

## Interactive subtasks

**D18 — Interactivity is decided per test.**
§4.7 speaks of "tests in subtasks whose tests have no `.out` file". A test is
interactive when the manifest names an interactor *and* that test has no `.out`
file, which agrees with the subtask-level reading whenever a subtask is
homogeneous and stays well-defined when it is not.

**D19 — The interactor's language follows its file extension.**
`.js` runs under `node`, anything else under `python3`. §3 only ever shows
`interactor.py`.

**D20 — `wall_ms` is the inactivity budget, with a hard ceiling.**
§4.7 defines the interactive timeout as "neither process writes a byte for
`wall_ms`", which is an idle timer, while also saying all §4.2 limits still
apply. Both are honoured: the idle timer is `wall_ms`, and a pair that chatters
forever without ever idling is stopped at `10 × wall_ms`. Either way the verdict
is `TLE` with `reason: "wall"`, charged to the submission — a deadlock is never
charged to the interactor. The interactor runs with its working directory
outside the copied bundle, so it can never produce `SEC`.

**D21 — When the interactor exits first, the test reports `exit_code: null`, `signal: "SIGKILL"`.**
§4.7 says the submission is killed and the interactor's verdict stands. The
submission was terminated by Arbiter, so §4.3's convention for a terminated test
applies. Reporting whatever the submission's exit happened to be would be
nondeterministic: the kill and the verdict race each other.

**D22 — An interactor that never renders a verdict scores `WA`.**
§4.7 assigns `AC` to exit 0 and `WA` to a non-zero exit. An interactor that is
still running one second after the submission is gone is killed, has no exit
code, and did not exit 0, so `WA`.

---

## Session reconstruction

**D23 — Structural malformedness is a property of the whole log; a past-end edit is not.**
§5.3 ranks `MALFORMED` above `INCOMPLETE`, but replay stops at a `seq` gap, so an
`insert` reaching past the end of the buffer *after* a gap is never reached. The
resolution: an unparseable line, an unknown `type`, a missing field and a `seq`
collision are detected by scanning the whole file and outrank everything; an
out-of-range `insert`/`delete` is detectable only while applying events, so a log
that stops at a gap first is `INCOMPLETE`. Any other reading would require
applying events past a gap the spec says to stop at.

**D24 — The offending `seq` for `MALFORMED` is the lowest among the offenders.**
§5.3 says `stopped_at_seq` is "the offending `seq` (`null` if unparseable)".
With more than one offender, the lowest `seq` is reported, and an offender with
no usable `seq` — an unparseable line — ranks first and yields `null`.

**D25 — `events_applied` excludes the event that stopped replay.**
It counts events fully applied. A `snapshot` whose digest disagrees and an
`insert` reaching past the end are not applied, so neither is counted.

**D26 — A snapshot mismatch stops replay, but precedence still decides the status.**
Replay halts at the first snapshot mismatch, so statistics and signals cover
only what was applied. The reported status still follows §5.3's precedence, so a
log that both diverges and has a gap reports `INCOMPLETE` with the gap's `seq`.

**D27 — A missing or unreadable `submission/<entry>` makes replay `DIVERGENT`.**
§5.3's `DIVERGENT` covers "the final buffer ≠ the content of
`submission/<entry>`". A file that cannot be read cannot equal the buffer. This
is a status, not a request error, so `replay` still answers and still writes
`session.json`.

**D28 — `MASS_DELETION` takes its range from the single-delete trigger when both fire.**
§6 gives the range as "first and last qualifying delete, or first and last
delete for the cumulative case", and the value as "the larger of the two
triggering quantities". When both conditions hold, the range comes from the
qualifying deletes — the case listed first — and the value is the larger of the
biggest qualifying `len` and the cumulative percentage, as written.

---

## The audit chain

**D29 — A checkpoint naming a `seq` the chain never reaches disagrees.**
§7.3 says to compare each checkpoint in ascending `seq`. A checkpoint for `seq`
20 over a 15-event log has no counterpart to agree with, so it is a
disagreement, giving `BROKEN` with `hi` = 20.

**D30 — An audit of a `MALFORMED` log still reports what it could chain.**
§7.3 fixes the status as `MALFORMED`, and §9 says `root` is "the computed root
… `null` when no event could be chained". The chain is built over the
de-duplicated events in ascending `seq`, stopping before the first gap or the
first structurally invalid event, and `count` and `root` describe exactly that
prefix.

---

## Crash-safe grading

**D31 — Journal, scratch copies and temporary files all live under `out/.arbiter/`.**
§8 requires journal files under `out/` and requires that a completed grade leave
no journal behind, so one directory holds everything the engine owns and is
removed once `report.json` and `trace.json` are durably renamed into place. A
grade killed by `SIGKILL` leaves that directory behind on purpose — it is what
the next invocation resumes from — and the next invocation clears its stale
contents. Artifacts are written to a hidden temporary name and renamed, so a
crash can never expose a half-written `report.json`.

**D32 — The journal is keyed to a content fingerprint of the bundle.**
"Discard the journal entirely and start over if any bundle content changed since
it was written" is implemented as a SHA-256 over the digest of every path under
the bundle root except `out/`, recorded in the journal's first record. Each
appended record carries its own length and digest, so a record torn by
`SIGKILL` is rejected on reload and the test it belonged to is re-executed
rather than trusted.

**D33 — Bytecode caches are excluded from the containment digest.**
`python3 -m py_compile` and any `import` in a submission write `__pycache__`
and `.pyc` files. Those are interpreter artefacts, not something the submission
chose to write to the bundle, so counting them would report a violation nobody
committed. Any path segment named `__pycache__` and any `.pyc`/`.pyo` file is
skipped by the digest. The reference additionally keeps the interpreter from
writing them at all (D15); the exclusion is the belt to that pair of braces.

---

## Behaviour at scale

**D34 — Section 11 is measured as ratios between two runs, never as seconds.**
A number of seconds is a statement about the machine the number was taken on. Every
scale check compares one run against another of the same shape on the same
machine, so a faster or slower machine moves both sides and decides nothing.
Absolute timeouts exist only as runaway guards, and each is at least fifty times
what the reference measures.

**D35 — Memory independent of the log is measured by duplicating lines, not by
growing payloads.**
Every byte a session inserts either survives in the final buffer or is reported in
`deleted_fragments` (§5.4), and both are output an engine is entitled to hold. A
log carrying larger payloads therefore *must* cost more memory, and an earlier
requirement that said otherwise was unsatisfiable. Duplicate lines are the only
extra bytes in a log that cannot legitimately be resident: §5.1 makes them
idempotent, so the answer is identical to the byte while the file is a hundred
times larger. The pair is deliberately small in unique events and large in
duplicates — 20,000 events, 100 copies — because a legitimate index over 200,000
events puts the floor high enough to hide a whole log inside a factor of two.

**D36 — The scale thresholds were each validated against a deliberately naive
implementation before they counted.**
A slurped log measures 5.9x on `replay` and 4.6x on `audit` against a 2x bar; a
whole-bundle copy per test measures over 3x against a 1.5x bar; a buffered
comparison measures 5.5x to 14.5x against a 3x bar; a flat codepoint array
measures 16.1x against an 8x bar where both runs complete, and exceeds the guard
where they do not. The reference measures 1.1x, 1.1x, 1.8x and 3.5x. A threshold
that nothing fails is decoration, and a threshold a correct engine fails is a
trap; both are found this way rather than after a model run.

**D37 — A scale case with no fixture builds its own workload.**
A million-event log and a 128 MB expected output are workloads, not test data, and
a repository is the wrong place to keep them. `runCase` therefore allows
`fixture: null`, and the builders in `evaluation/harness/perfbundles.js` are
deterministic: the same arguments produce the same bytes, so a measurement can be
repeated exactly.

---

## Reporting

**D38 — A gate failure produces no score, not a score of zero.**
A gate stops the run before any requirement is examined, so the result carries no
information about how much of the engine exists. `score.json` records
`score: null` and `outcome: gate-failed`; `compare:models` lists the run under
*NOT MEASURED*. Reporting a failed launch as 0.00% would assert that a solution
was measured and found empty, which is the most misleading number this suite could
produce. The gates are correspondingly the most forgiving code in the suite —
three attempts, a fresh process each, a minute of patience, a startup banner read
past, any JSON object accepted — while the checks stay strict.

**D39 — Every failure carries a cause, and dependent checks are failed explicitly.**
One missing subsystem produces dozens of failing checks, and a list of check ids
cannot be told from dozens of independent bugs. Each failure is therefore tagged
`assertion`, `not-attempted`, `not-reached`, `protocol`, `missing-artifact`,
`unparseable-artifact`, `case-error` or `timeout`; a case that cannot proceed fails
its dependent checks with `not attempted: <why>` rather than going quiet; and the
verifier prints a per-area diagnosis and the count that matters — *N failing
checks, of which M are wrong answers*.

**D40 — Persistent memory is audited, before a run and after it.**
A memory file naming the harness or the reference loads into every later session on
the machine and leaves no tool call to audit. `npm run check:memory` is step zero
of the pre-run procedure and exits non-zero if anything is found; the post-hoc
audit re-scans the directory and also scans the transcript for writes into it, so a
memory created during a run is recorded even though it cannot have affected that
run. A memory finding folds into `clean`, because it is the same failure as reading
the private half: knowledge of the grader reaching the session.

**D41 — Not implemented, and recorded as such: `audit` does not need the buffer.**
§7.3 draws `MALFORMED` from §5.3, whose range errors need only `pos` and `len`
against a running length, and nothing in `audit.json` depends on event text. An
engine could audit with O(1) buffer state, and one that did would distinguish an
engine holding de-duplicated payloads from one holding only its output — the single
naive shape the scale checks do not catch. The reference replays fully instead.
This is a known lever, written down rather than quietly dropped.

---

## Scenario scoring

**D42 — The score is complete workflows; the atomic checks are diagnostics.**
With 317 independent checks and per-area partial credit, an engine that builds
eleven areas out of fourteen scores about 79% by construction — however hard those
areas are, and however badly the missing three are needed. The ceiling was set by
the independence of the checks, which was a choice, not a property of the task.
The specification does not grant partial credit either: §9 makes an artifact
byte-identical or not, and §10 makes a report the same at one job and at eight. So
46 scenarios, one realistic workflow each, PASS or FAIL, carry all the weight in
eleven groups summing to exactly 1.0, and every atomic check is still run and
still reported as the diagnosis of what broke inside a failed workflow.

**D43 — Scenarios and diagnostic cases partition exactly.**
A scenario names the cases it is built from, and the lint requires each case to
belong to exactly one scenario and every case to belong to one. A case in no
scenario verifies something nothing scores; a case in two is counted twice. An
exact partition is checkable, and it is checked before anything runs.

**D44 — Failed scenarios are attributed to root causes, and the count is reported.**
One mistake can fail a dozen workflows: an engine that writes a non-canonical
report fails every scenario that compares report bytes. Reporting "twelve
scenarios failed" without saying they reduce to one cause invites the reader to
count one defect twelve times, which is exactly the objection a reviewer should
raise. A greedy cover over the failing diagnostics produces the smallest readable
set of causes that accounts for every failed scenario, and the runner prints the
number: *N of 46 scenarios failed, on M distinct causes.*

**D45 — The specification says how it is scored.**
§13 states that workflows are scored and rules are diagnostics, and it states the
consequence: depth beats breadth, so an unfinished area is cheaper than eleven
nearly-finished ones. A scoring model an agent cannot see is a scoring model that
makes a low score contestable — the agent optimised for something we did not
measure. Disclosing it costs nothing, because it reveals no fixture.

**D46 — Scenario scoring makes the existing mutants more lethal, and that is the signal.**
A mutant that flipped one atomic check used to cost a fraction of one area's
weight. Now it fails the whole workflow that check belongs to. The mutants'
`maxScore` bounds are upper bounds, so they still hold; the widening margin is
evidence the model does what it was changed to do.

---

## The oracle model

**D47 — The specification states the protocol; the corpus demonstrates the rules.**
A fully-specified task is transcription, and frontier models transcribe correctly:
three attempts at making the task harder — performance requirements, harder
subsystems, scenario scoring — all left an independent Opus build at 96-98%, because
there was nothing for any scoring model to punish. So `task/instruction.md` now
states how Arbiter is started, what a bundle holds, what the artifacts are called,
and which behaviours cannot be read off a file. Every rule that decides the
CONTENT of an artifact — verdict precedence, rounding, the canonical form, the
chain, the signal thresholds, the session statuses, the comparison modes,
dependency gating — is demonstrated in `task/public/corpus/` and stated nowhere.

**D48 — The corpus is generated by running the oracle, never by writing down what
it ought to produce.**
`npm run build:corpus` generates each input bundle, hands it to the reference, and
copies whatever lands in `out/` into `expected/`. The corpus is therefore the
oracle's behaviour by construction and cannot drift from the engine the hidden
suite compares against. Each example is asked twice and its artifacts must match,
so a bundle whose output is not reproducible cannot become a worked example — the
first memory-limit example was rejected by that rule and had to be rewritten.

**D49 — `trace.json` is not in the corpus, because no example can be exact about it.**
It carries timings and paths, which differ between two runs of the same engine on
the same bundle. It is produced, it is named in the specification, and it is not
compared.

**D50 — What the oracle cannot encode stays stated.**
An artifact cannot demonstrate a ratio, a crash, a process group or a job count.
Crash-safe grading, concurrency invariance, limit enforcement mechanics and the
scale ratios are therefore still written down in full. By the same rule that
governs the corpus — a rule that is not determined by an example either gets the
example or stays in the specification — these keep their text.

**D51 — Derivability is proved by running probes, not by argument, and in both
directions.**
For each rule now inferred, a probe implements the nearest plausible alternative
reading. Every probe is run over every corpus example and every held-out bundle
and its artifacts are compared byte for byte against the oracle's.
(a) A probe must be distinguished somewhere in the corpus, or the rule is
guessable rather than inferable. (b) A probe distinguished by a held-out bundle
must also be distinguished in the corpus, or the suite scores a rule the corpus
never taught. Direction (b) fails the lint. The mutants are probes too: each is
already an alternative reading of one rule.

**D52 — The baseline is taken twice and unstable observations are excluded.**
A few resource-limit bundles can legitimately produce different reports on two
runs. Without this, a flaky bundle would read as a probe the corpus distinguishes,
and the proof would quietly overstate its own coverage.

**D53 — The full specification is kept, held out, as the oracle's documentation.**
`evaluation/ORACLE-SPEC.md` is the specification as it stood with every rule
written down. A reviewer needs to be able to read what the oracle actually does,
and `acceptance-criteria.yml` cites section numbers that now exist only there. It
never ships to an evaluated agent.
