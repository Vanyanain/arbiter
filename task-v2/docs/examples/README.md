# Worked examples

Three bundles, each with the artifact the engine is expected to produce for it
under `expected/`.

These are **not** a specification by example, and there is deliberately no
example for most of the behaviour described in `docs/limits.md` and
`docs/session-integrity.md`. Those documents state the rules; an example earns
its place here only where reading the rules carefully still leaves two defensible
answers. Each one below says what that ambiguity is.

| Example | What it settles |
|---|---|
| `overflow-with-a-matching-prefix` | output that overflowed is not compared, even when the kept bytes match |
| `deletion-that-only-adds-up` | the branch of `MASS_DELETION` where no single delete is large |
| `several-signals-at-once` | ordering, aggregation, and a percentage above 100 |

## `overflow-with-a-matching-prefix`

A submission writes more than `output_kb` allows, and the bytes kept before the
cap happen to be exactly what the expected file contains.

The rule says the output is truncated and that overflowed output is not compared
at all. Read quickly, the natural implementation truncates, compares the
truncated bytes, finds them equal, and answers `AC`. The expected report answers
`OLE`. Exhausting the budget is the outcome, and matching on a prefix does not
rescue it.

## `deletion-that-only-adds-up`

A session whose deletes are all small, but which together remove more than half
of the finished text.

`MASS_DELETION` can fire two ways, and its `value` and its range are drawn from
different places depending on which. Here no single delete reaches 100
characters, so there is no "largest qualifying delete" to report and no set of
qualifying deletes to span. The expected artifact shows `value` taking the
cumulative percentage instead, and the range covering every delete in the
session rather than a subset of them.

Compare this with the other branch, which the rules describe but no example
here shows: when a single delete does reach 100 characters, `value` is the size
of the largest such delete and the range spans only those deletes.

## `several-signals-at-once`

One session that trips four different signals.

It settles three things at once. The array order is by `code` compared as bytes,
which is not the order the events occurred in. `max_severity` is the highest
severity present rather than the severity of the first or last signal. And
`EXT_PASTE_VOLUME` reports **220** — the pasted volume is measured against the
text that survived, and this session deleted most of what it pasted, so the
percentage is far above 100. Nothing in the arithmetic caps it, but a reader who
expects a percentage to be a proportion of a whole would not predict that value.
