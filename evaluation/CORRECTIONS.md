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
