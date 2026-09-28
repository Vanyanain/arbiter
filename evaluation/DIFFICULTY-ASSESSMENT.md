# Can this task put a frontier model below 30%?

Written after the scale component landed, before the `query` op and pipelined
requests are built, because the answer changes what is worth building.

**Short answer: no, and not by adding subsystems.** The gap is arithmetic, not
difficulty, and the arithmetic does not move.

---

## What was measured

| | |
|---|---|
| Claude Opus 5, medium, single pass | **100.00%**, 291 of 291 checks |
| budget used | 103 assistant turns, 22.6 minutes of an allowed 200 turns / 3 hours |
| human messages | 1 — the prompt |

Two later runs were void for isolation reasons, but they are informative about
capability. One of them built, unprompted and in about forty minutes: an implicit
treap over runs of text, an on-disk index of the session log, an external merge
sort for de-duplication, and a streaming comparison in all four modes.

Nothing in section 11 was asked for by name in that run. It was inferred from
"a bundle of this size is an ordinary input" and then implemented correctly. That
is the single most important data point here: **performance engineering is not
where the difficulty is.**

## Why the scale component was still worth building

It is a floor, not a discriminator. Before it, an engine that slurped the log,
copied the bundle per test and buffered the output could score 100% by being
correct on small inputs. Now it cannot. That is worth the six points it carries
and no more, which is why the rebalance gave it six and not sixteen.

## The arithmetic

Scoring is per-area with partial credit: each area contributes
`weight x (checks passed / checks in that area)`. Eleven areas, weights summing to
1.0. A model that fails an entire area loses exactly that area's weight.

So to move a model from 100% to 30%, areas carrying **0.70 of the total weight**
must be failed outright.

| Addition | Plausible weight | Score if the model fails it entirely |
|---|---|---|
| `query` with a cost ratio | 0.08 | 92% |
| pipelined requests with an ordering and throughput requirement | 0.07 | 85% |
| adversarial containment breadth | 0.12 | 73% |
| all three, and every existing area still passed | 0.27 | **73%** |

To reach 30%, those three subsystems would have to carry 0.70 of the score — 70%
of the weight resting on three of fourteen areas, with the other eleven sharing
0.30 between them. A reviewer would be right to reject that: it is not a weighting
of difficulty, it is a weighting chosen to produce a number.

The alternative is that the **existing** areas start failing. There is no evidence
any of them can be made to fail a frontier model while staying precisely
specified. Every one of them was transcribed correctly, first time, in 22 minutes.

## Where difficulty actually survives a precise specification

One category has *measured* evidence of failing a frontier model: requirements
where **stating the property does not reveal the mechanism.**

The proven instance: Opus's solution grades in place and does not contain a
submission that leaves its process group. A submission that double-forks and calls
`setsid()`, then writes into the bundle a second and a half later, escapes and
modifies the bundle while the test is scored `AC`. Section 4.2 already forbids
survivors. All 291 checks miss it, because the suite only tests the survivors a
public fixture demonstrates.

That is the shape worth investing in, and there are more of them:

| Property, stated | Mechanism, not stated |
|---|---|
| a submission that forks leaves no survivors | new session per test, not just a process group; reap double-forked orphans |
| the engine reads and writes nothing outside the bundle, whatever the bundle contains | symlinks in `tests/` pointing out; `entry` as `../../etc/passwd`; a `.out` that is a FIFO and blocks forever |
| a `SIGKILL` at any instant leaves a resumable state and never a torn artifact | directory `fsync` after rename, not just file `fsync` |
| the canonical form is exact for any event a log can contain | lone surrogates in `text`; what "raw UTF-8" means for an unpaired `\ud800` |

Each is one sentence of specification and a real design problem. None is
demonstrated in a public fixture. This is the highest-yield work available.

**But it is still worth 10 to 25 points, not 70.**

## The one mechanism with the arithmetic, and why it is rejected

A task four times the size, with the same budget, would produce a score near 40%
— because the model would not finish. That is the only mechanism that reaches the
target.

It is the clock again, wearing a different hat. A 4x task with a 200-turn budget
is a starved agent whether the starvation is described as a tight budget or a
large task, and a number produced that way is contestable for exactly the reason
already established: *if we only clear the bar by starving the agent, the result
is contestable and rightly so.*

It also fails HackerRank's own caveat. They will check that a low score reflects
genuine incompleteness rather than a brittle verifier. A model that implemented
95% of a huge task correctly and ran out of turns is not incomplete in the sense
they mean, and the failure table would show it: every area partly built, nothing
wrong, work simply stopped.

## Recommendation

1. **Build the adversarial area.** It is the only category with measured evidence
   of failing a frontier model, it is honest difficulty, and the failure table it
   produces is exactly the kind a reviewer can read: *this property was stated and
   this engine does not have it.*
2. **Build `query` and pipelined requests** as planned. They are good
   requirements, they force real design, and they raise the ceiling on what a
   partial engine scores. Expect them to be worth 10 to 15 points against a
   frontier model, not 70.
3. **Do not chase 30% with weights, gates or budget.** Any of the three would
   produce a number that fails the caveat the number exists to satisfy.
4. **Report the measured result with the evidence.** A task where Claude Opus 5
   scores 75% single-pass, with a reviewer-legible table naming the four
   properties it missed and a mutation suite proving the verifier detects them, is
   better evidence of a well-built evaluation than a 30% obtained by weighting.
   If the programme requires 30%, that is a conversation to have with the measured
   number in hand rather than a target to engineer toward.

---

## Designs, so they can be built if wanted

### `query`

```json
{"op":"query","bundle":"<path>","seq":41}
{"op":"query","seq":41,"chars":183,"sha256":"<hex of the buffer at that point>"}
```

- `seq` 0 is the empty buffer; `seq` past the last applied event is `E_ARGS`.
- A query whose `seq` is at or beyond the point replay stopped (gap, malformed,
  range error) is `E_ARGS` naming the stop.
- **Cost:** answering `Q` queries at arbitrary `seq` over a log of `N` events must
  cost less than 3x the time of one full `replay` of the same log, for `Q` of 50.

The cost bound is the whole point. Re-replaying per query is *correct* and fails
only the ratio, so the requirement cannot be satisfied by transcription: it needs
either a persistent structure or checkpoints plus a bounded replay from the
nearest one. A naive implementation measures about 50x.

### Pipelined requests

- The engine accepts a request while another is in flight.
- Responses appear **in request order**, never completion order: a slow `grade`
  followed by a `ping` answers `grade` first.
- Artifacts are byte-identical to the same requests issued one at a time.
- **Throughput:** three `grade` requests on three distinct bundles, issued
  together, complete in under 0.6x the time of the same three issued serially.

Serial processing is correct and fails only the throughput ratio. Incorrect
pipelining fails the ordering and identity checks as well, so the two halves of
the requirement catch different mistakes. The throughput ratio needs an
evaluation machine with at least four cores, which is an environment requirement
to state rather than a hidden assumption.
