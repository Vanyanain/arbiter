# Corrections

Things this task got wrong, found by measuring rather than by reasoning, and
what changed as a result.

This file exists because a low score is only credible if the suite that produced
it can show its own mistakes. Every entry below was a requirement or a check that
looked right and was not. Two of them would have produced a requirement no
implementation could satisfy, which depresses scores through verifier error
rather than task difficulty — the exact failure a reviewer is right to reject.

---

## C1. Memory cannot be independent of payload size

**Believed.** Session reconstruction should hold nothing proportional to what the
log carries.

**Measured.** Auditing 200,000 events of 8 bytes each peaked at 267 MB; the same
200,000 events carrying 512 bytes each peaked at 548 MB. The first reading was
taken as a defect and chased.

**Actually.** Section 5.4 requires every `delete` to report the exact text it
removed. So every byte a session inserts either survives in the final buffer or
appears in `deleted_fragments`. There is no third place for it to go, and both are
**output**. An engine is entitled to hold its own output, so a log that produces
more output must cost more memory. The requirement as first written was
unsatisfiable.

**Changed.** The discriminator holds the *output* constant and grows the *log*,
by duplicating lines: section 5.1 makes duplicates idempotent, so the answer is
identical to the byte while the file is a hundred times larger. Section 11 now
says what an engine may hold — its output, and an index whose size is the number
of events — and what it may not.

---

## C2. A single huge token defeats token streaming, and must

**Believed.** A streaming comparer holds a bounded window in every mode.

**Measured.** The first 200 MB measurement hung. The output was 200 MB of `y`
with no whitespace in it: one 200 MB token, accumulating in a JavaScript array of
numbers at roughly eight bytes an element.

**Actually.** `float` mode cannot decide a token it has not seen whole — `NaN`
matches nothing, including another `NaN`, so even byte-identical sides must be
parsed. O(longest token) is irreducible.

**Changed.** The accumulator is a growable `Buffer` rather than an array of
numbers, which fixes the constant but not the order. Section 11 now states that
memory proportional to the longest single token or line is expected and allowed,
and that memory proportional to the whole output is not.

---

## C3. `trim` looked like it held the output; it allocated instead

**Measured.** After the streaming rewrite, `trim` still grew from 77 MB to 160 MB
across a 2 MB / 100 MB pair — 0.85 bytes of resident memory per byte of output,
which reads exactly like holding one copy.

**Actually.** The filter handed back its ready bytes as a fresh array, and the
comparer drained one byte at a time. That is one array allocation per byte of
output: at a hundred megabytes, two hundred million short-lived objects. Nothing
was retained; the heap simply never had a chance to shrink.

**Changed.** The filter keeps a reused buffer with a read cursor and a
non-allocating `take()`. `trim` went from 2.1x to 1.2x on the same pair. The
streaming comparer was then re-validated against the buffered one on 8,000
randomized comparisons across all four modes with random chunk boundaries,
including CRLF split across a boundary: zero disagreements.

---

## C4. The memory check had no teeth at the size it was first written

**Believed.** 200,000 unique events, each line written five times, would catch an
engine that holds the log.

**Measured.** An engine patched to `readFileSync` the whole log and `split` it
scored **full marks**. So did an engine patched to keep every decoded line.

**Actually.** 200,000 unique events cost a legitimate index of 200,000 entries,
and that index put the floor at 224 MB. A 68 MB log growth disappears inside a
factor of two. The baseline was hiding the signal.

**Changed.** 20,000 unique events and 100 copies: the floor drops to about 60 MB
and the log becomes the dominant term. The slurping engine now measures 5.9x on
`replay` and 4.6x on `audit` against a threshold of 2x, and the reference measures
1.1x.

---

## C5. One naive implementation is still not caught, and this is why

An engine that streams the log but keeps each **de-duplicated** line is not
detected. Its retention is proportional to the unique payload, which equals the
buffer every correct engine builds — so under both `replay` and `audit` it is
indistinguishable from legitimate output.

It would become distinguishable if `audit` did not need the buffer. It only needs
event *lengths*: section 7.3 draws `MALFORMED` from section 5.3, whose range
errors need `pos` and `len` against a running length, and nothing in
`audit.json` depends on the text. An engine auditing with O(1) buffer state would
separate the two, and the reference does not do that today.

This is recorded rather than quietly dropped. Section 11 states the principle
("it may not hold the log") and states the bar that is actually measured
separately, so nothing is claimed that is not checked.

---

## C6. The quadratic buffer is caught by the guard, not by the ratio

**Measured.** With the buffer reverted to a flat array of codepoints spliced on
every edit — the shape this project itself shipped before the treap — replaying
250,000 events does not finish inside the 90-second runaway guard. The ratio check
never gets to fire.

At 20,000 and 80,000 events, where both sides do finish, the ratio is
**16.1x** against the reference's 2.2x — the signature of a quadratic, four
squared. The threshold of 8 sits between the two.

**Changed.** Nothing, but the evidence is now on record from both directions: the
ratio has teeth where both runs complete, and where they do not, the guard
reports something stronger. It is not a permanent mutant because a four-minute
demonstration of a timeout is a poor use of the suite's wall clock.

---

## C7. A gate-induced zero is not a measurement

**Believed.** A solution that cannot be launched scores 0.00%.

**Actually.** A gate stops the run before any requirement is examined. Reporting
that as a percentage asserts something the run does not support — that a solution
was measured and found empty — and it is the single most misleading number this
suite could produce.

**Changed.** A gate failure now produces `score: null`, `outcome: gate-failed`,
and a block headed `THE SOLUTION DID NOT LAUNCH — NO SCORE WAS PRODUCED`.
`compare:models` lists such runs under *NOT MEASURED* and never prints a
percentage for them. The launcher probe was widened to 42 candidates — the
solution's own `app-setup/start.sh`, `package.json` `main` and `scripts.start`, an
executable at the root, then conventional entry points in node and python — and it
now prints what it probed and what the directory contains. The liveness gate
retries three times with a fresh process, waits a minute each time, reads past a
startup banner, and accepts any JSON object including an error object.

The checks stay strict. Leniency at the gate buys a solution a hearing, not a
mark.

---

## C8. Persistent memory is a contamination channel with no transcript trace

**Found.** A run wrote a memory file naming the harness path, the reference path
and its own solution path, together with an instruction to read the specification
from the repository. Memory files load into every later session on the machine.

**Why nothing would have caught it.** The transcript audit examines tool calls
and working directories. A memory that was never read by a tool call, because the
runtime injected it, leaves no tool call to examine. Every other check would have
reported the run clean.

**Changed.** `npm run check:memory` is step zero of the pre-run procedure and
exits non-zero if anything is found. The post-hoc audit scans the memory
directory again and also scans the transcript for writes into it, so a memory
created *during* a run is recorded even though it cannot have affected that run's
own result. A memory finding folds into `clean`, because it is the same failure as
reading the private half: knowledge of the grader reaching the session.

---

## C9. Counting failing checks overstates what went wrong

**Believed.** The number of failing checks measures how much is broken.

**Actually.** One missing subsystem produces dozens of failing checks. A reviewer
reading a list of forty check ids cannot tell that from forty independent bugs,
and the two support opposite conclusions.

**Changed.** Every failure now carries a cause — `assertion`, `not-attempted`,
`not-reached`, `protocol`, `missing-artifact`, `unparseable-artifact`,
`case-error`, `timeout` — and cases fail their dependent checks explicitly with
`not attempted: <why>` instead of going quiet. The verifier prints a per-area
diagnosis (`NOT BUILT: the solution never answered for this area`; `built, with 3
wrong answers`), a table of causes, and the line that matters: *N failing checks,
of which M are wrong answers*. `--report` writes the same thing as a markdown
table grouped by area and case.

---

## C10. I invented a requirement, and a model was right to fail it

**Added.** An integration scenario asserted `bundle_left_clean`: after grading a
submission that writes into the bundle, the planted file must be gone.

**Measured.** An Opus build failed it, and my first reading of the result reported
it as a containment defect that concurrency had exposed.

**Actually.** Section 4.4 requires the change to be **detected** and the path
**reported**. It says nothing about restoring the bundle. That engine grades in
place, detects the write, reports `SEC` with the right path list, and grades the
same bundle twice to byte-identical reports — measured, at jobs 1, 4 and 8, and
across two consecutive grades. It satisfies the section as written. The reference
grades in a private per-test copy and so never has anything to restore, and I had
turned that implementation detail into a scored requirement.

**Changed.** The check is deleted, not promoted into the specification. Adding the
rule after watching a model fail it would be engineering a failure, which is
precisely what a reviewer asking "does this low score reflect genuine
incompleteness" is looking for. The consequences that *are* spec-backed — the
report is reproducible, and replay and audit answer the same after a hostile grade
— are tested elsewhere, and that engine passes them.

The lesson is about the direction of a check, not this check. One turn earlier I
had argued against chasing a target with weights. This was the same mistake in
different clothes, and it survived about an hour.

---

## C11. A verdict that had been under-specified since Phase 4

**Found.** `grading-scoring.compile_error.tests_empty` requires a subtask with
verdict `CE` to carry an empty `tests` array. The reference does. An Opus build
emitted the test entry with verdict `CE` instead.

**Actually.** Section 4.1 said "no test is executed" and "`trace.json` lists no
tests"; section 9 gave the empty-array rule for `SKIPPED` only. Both renderings
were defensible, and the check had been asserting one of them since the suite was
written.

**Changed.** Section 9 now says a subtask whose verdict is `SKIPPED` **or** `CE`
carries an empty `tests` array, because no test ran and there is no entry to
report. That is a clarification of a rule the suite already enforced — but it was
made after a model read it the other way, so every number below is given twice:
with the failure standing, and with it discounted.

---

## C12. Scenario scoring amplifies a defect about tenfold, and that is not enough

**Believed.** Scoring complete workflows instead of individual rules would cap
what a frontier model can score, because an engine that builds eleven areas out of
fourteen cannot pass the workflows in the other three.

**Measured**, on an essentially independent Opus build (2,491 lines of Python, 11
modules, its own rope and on-disk log index):

| | scenarios | diagnostics | score |
|---|---|---|---|
| reference | 46 / 46 | 316 / 316 | **100.00%** |
| Opus build, as scored | 45 / 46 | 315 / 316 | **97.83%** |
| Opus build, CE ambiguity discounted | 46 / 46 | 316 / 316 | **100.00%** |

**The mechanism is not at fault, and here is the control.** The same suite scored
`_selftest-partial` -- the reference with one injected canonical-form bug, on a tree
that predates the scale work -- at **70.25%, 30 of 46 scenarios**, against
**86.53%** under the old per-rule scoring. The same defects cost sixteen more
points, and two areas went to zero: `audit` 0/6, because a wrong canonical form
breaks every chain, and `scale` 0/5, because that tree has none of the scale work.
Conjunction punishes a real defect hard. It has nothing to punish in the Opus
build.

That run also gave the scale thresholds a third, independent confirmation, on an
implementation that was never written to satisfy them: grading cost 7.9x against a
1.5x bar, replay memory 7.5x against a 2x bar, and a million-event replay that
never finished inside the 240-second guard.

**The amplification is real.** Two failing checks out of 317 cost about 0.2 points
under per-rule partial credit and 3.67 under scenario scoring — a factor of about
ten, exactly the mechanism the change was made for.

**It multiplies a number that is already almost zero.** Reaching 30% needs about 32
of 46 workflows to fail. The root-cause attribution measured one distinct defect
failing one scenario, so a defect costs one to two workflows; thirty-two failed
workflows therefore needs something like twenty distinct defects. This build has
one, and it is arguably a specification defect rather than an engine defect.

So the gap is not a scoring-model gap of three times. It is a **defect-count gap of
about twenty times**. No scoring model closes that, because scoring cannot
manufacture defects an engine does not have.
