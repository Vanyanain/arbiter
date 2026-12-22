# Session integrity signals

What the engine reports to a reviewer about how an editing session looked.

## What a signal is

Reconstructing a session already produces the final text, the fragments that were
deleted, and a block of counts: how many characters were inserted, pasted from
outside the editor, pasted from within it, and deleted, and how many characters
the final text has.

A **signal** is a named observation drawn from those events and counts — a
reason a reviewer might want to look at this session more closely. Signals are
reported in `session.json` as a `signals` array, alongside a `max_severity`
field.

Every signal has:

| Field | Meaning |
|---|---|
| `code` | which observation this is |
| `severity` | `"high"` or `"medium"` |
| `from_seq` | the sequence number where the evidence starts |
| `to_seq` | the sequence number where it ends |
| `value` | the measured quantity the signal is about |

A signal with a single event as its evidence has `from_seq` equal to `to_seq`.

Signals are derived from the session log and nothing else. The same log always
yields the same signals, in the same order. They are ordered by `code` compared
as bytes, and signals sharing a code are ordered by `from_seq` ascending.

`max_severity` is the highest severity among the signals reported, where `high`
outranks `medium`. When there are no signals it is `null`.

Throughout this document a **character** is one Unicode codepoint, which is how
the counts the reconstruction already reports are measured: a codepoint outside
the Basic Multilingual Plane counts once, not twice.

Percentages are integers computed as `floor(numerator * 100 / denominator)`, and
the symbols mean:

- **F** — characters in the final text
- **X** — characters pasted from outside the editor
- **I** — characters inserted by typing
- **D** — characters deleted

## The signals

### `EXT_PASTE_VOLUME`

How much of the finished work arrived from outside the editor.

Reported when the session contains at least one external paste, F is greater than
zero, and `floor(X * 100 / F)` is **20 or more**. The severity is `high` when
that percentage is **40 or more**, and `medium` otherwise.

`from_seq` is the first external paste in the session and `to_seq` is the last.
`value` is the percentage.

The percentage is taken against the text that *survived*, so it is not bounded
by 100: a session that pastes a great deal and then deletes most of it can
report a value well above 100.

### `PRE_RUN_PASTE`

Work that appeared before the candidate had run anything.

Reported for each external paste of **200 characters or more** that occurs before
the first `run` event in the session. One paste, one signal, so `from_seq` and
`to_seq` are both that paste's sequence number, and `value` is its size in
characters. Severity is always `high`.

A session that never runs anything is entirely "before the first run".

### `PASTE_AFTER_FOCUS`

Work that arrived immediately after the candidate returned to the editor.

Reported for each external paste whose immediately preceding event is the editor
**gaining** focus. Snapshot events are bookkeeping and are skipped when deciding
what came immediately before. Any size qualifies.

`from_seq` and `to_seq` are the paste's sequence number, `value` is its size in
characters, and severity is always `high`.

### `MASS_DELETION`

Large amounts of text removed.

Reported when either of these holds:

- any single delete removed **100 characters or more**, or
- `floor(D * 100 / F)` is **50 or more**, with F greater than zero.

One signal covers the whole session, with severity `medium`. `value` is the
larger of the biggest single delete that reached 100 characters and, when the
cumulative condition is what fired, that cumulative percentage.

The range spans the deletes that reached 100 characters, first to last. When no
single delete reached 100 and the signal fired on the cumulative condition, the
range spans every delete in the session instead.

### `LOW_EDIT_RATIO`

Finished work that very little typing accounts for.

Reported when F is greater than zero and `floor(I * 100 / F)` is **below 10**.
Severity is `high`, `value` is that percentage, and the range covers the session:
`from_seq` is 1 and `to_seq` is the sequence number of the last event the
reconstruction actually applied — which is not the last event in the log when
the log stopped being applied part-way through.

## What signals must not change

Adding signals is additive. The status of the reconstruction, the final text and
its digest, the counts, and the deleted fragments all keep the values they have
today, for every session log. A log that produces no signals must produce exactly
the artifact it produces now, plus an empty `signals` array and a `null`
`max_severity`.

Signals are also not an excuse to hold the log. The cost of replaying a session
is allowed to grow with the number of events in it, and is not allowed to grow
with how many bytes those events carry.
