# Worked examples

Each directory here is an input bundle together with `expected/`: the exact
bytes the oracle writes into `out/` when it is asked the operations listed.
Your engine must produce those bytes, byte for byte, for these inputs and for
inputs like them.

`trace.json` is written by every grade and is not in `expected/`. It carries
timings and paths, which differ between two runs of the same engine, so no
example can be exact about it and it is not compared.

These files were produced by running the oracle, not by writing down what it
ought to produce. Where an example and your reading of the protocol disagree,
the example is right.

| example | operations | artifacts | what varies in it |
|---|---|---|---|
| `g01-all-pass-two-subtasks` | grade | `report.json` | Three tests over two subtasks weighted 70 and 30, every one of them answered correctly. |
| `g02-one-wrong-answer` | grade | `report.json` | The same shape as g01 with one test answered differently from its expected file. |
| `g03-exits-non-zero` | grade | `report.json` | A submission that exits with status 4. |
| `g04-dies-on-a-signal` | grade | `report.json` | A submission that raises SIGSEGV on itself. |
| `g05-does-not-compile` | grade | `report.json` | A submission with a syntax error, in a bundle of two subtasks and three tests. |
| `g06-burns-cpu` | grade | `report.json` | A submission that loops forever without sleeping, under a 400 ms CPU budget. |
| `g07-sleeps` | grade | `report.json` | A submission that sleeps, under a 400 ms wall budget and a generous CPU budget. |
| `g08-allocates` | grade | `report.json` | A submission that holds increasing memory, under a 65536 kB budget. |
| `g09-writes-too-much` | grade | `report.json` | A submission that writes without stopping, under a 1 kB output budget. |
| `g10-overflow-whose-prefix-matches` | grade | `report.json` | A submission whose first 1024 bytes are exactly its expected file, and which then keeps writing, under a 1 kB output budget. |
| `g22-one-bundle-two-different-limits` | grade | `report.json` | One subtask of two tests under a 65536 kB memory budget and a 1 kB output budget: one test holds memory, the other writes without stopping. |
| `g11-writes-into-the-bundle` | grade | `report.json` | Two tests of one submission: one leaves the bundle alone, the other creates a file in it. |
| `g12-rewrites-its-own-expected-file` | grade | `report.json` | A submission that overwrites tests/t1.out with what it is about to print. |
| `g13-writes-into-the-bundle-and-exits-non-zero` | grade | `report.json` | One test that both creates a file in the bundle and exits with status 7. |
| `g21-one-subtask-with-a-violation-and-a-failure` | grade | `report.json` | One subtask of three tests: one leaves the bundle alone, one creates a file in it, one exits with status 7. |
| `g14-does-not-compile-and-would-have-written` | grade | `report.json` | A bundle whose submission does not compile and whose test would have written into the bundle. |
| `g15-dependency-not-satisfied` | grade | `report.json` | Three subtasks in a chain, where the first does not answer everything correctly. |
| `g16-dependency-satisfied` | grade | `report.json` | The same three-subtask chain as g15 with every test in the first subtask answered correctly. |
| `g17-points-land-on-a-half-cent-one-way` | grade | `report.json` | A subtask of weight 25 with 8 tests, 3 of them correct, beside a subtask of weight 75 that passes outright: the first total falls exactly half way between two cents. |
| `g18-points-land-on-a-half-cent-the-other-way` | grade | `report.json` | The same shape as g17 with 5 of the 8 correct: the first total again falls exactly half way between two cents, from the other side. |
| `g19-three-subtasks-each-landing-on-a-third` | grade | `report.json` | Three subtasks of weight 33, 33 and 34, each with 7 tests and 1 correct, so each subtask total carries a fraction of a cent and the three fractions together carry more than half of one. |
| `g20-subtask-carries-its-own-limits` | grade | `report.json` | Two subtasks running the same sleeping submission, where the second names a wall budget and nothing else. |
| `c01-exact-mode` | grade | `report.json` | Four tests under compare mode "exact" whose outputs differ from their expected files only in trailing newlines, trailing spaces and line endings. |
| `c02-trim-mode` | grade | `report.json` | The same four differences as c01 under compare mode "trim", plus one with an interior difference and one with extra blank lines at the end. |
| `c03-tokens-mode` | grade | `report.json` | Six tests under compare mode "tokens" differing in whitespace runs, line breaks, token order and token count. |
| `c04-float-mode` | grade | `report.json` | Nine tests under compare mode "float" with abs 0.000001 and rel 0.000000001, covering small differences, large differences, signed zero, infinities, NaN and a token that is not a number. |
| `i01-interactive-agreeing` | grade | `report.json` | An interactive subtask whose submission answers what the interactor expects. |
| `i02-interactive-disagreeing` | grade | `report.json` | The same interactive bundle with a submission that multiplies by two instead of three. |
| `s01-ordered-log` | replay | `session.json` | A log whose lines are in order, including one insert that a later delete removes. |
| `s02-lines-out-of-order-and-repeated` | replay | `session.json` | The same events as s01 written in a different order, with one line written twice. |
| `s03-timestamps-move-backwards` | replay | `session.json` | A log whose third event carries a timestamp earlier than its first. |
| `s04-a-sequence-number-is-missing` | replay, audit | `session.json` `audit.json` | The log from s01 with the line carrying seq 3 removed. |
| `s05-two-events-share-a-sequence-number` | replay, audit | `session.json` `audit.json` | The log from s01 with an extra line carrying seq 3 under a different id. |
| `s06-a-delete-reaches-past-the-end` | replay, audit | `session.json` `audit.json` | A six-character buffer followed by a delete of nine characters from position four. |
| `s07-a-snapshot-disagrees` | replay | `session.json` | A log whose snapshot names a digest the buffer does not have. |
| `s08-the-buffer-is-not-the-submission` | replay | `session.json` | The log from s01 beside a submission file with one extra line in it. |
| `s10-deleted-text-with-awkward-characters` | replay, audit | `session.json` `audit.json` | A delete whose removed text contains a quote, a backslash, a solidus, control characters, a tab, a newline, accented and CJK characters and an emoji. |
| `s09-multibyte-text` | replay | `session.json` | Edits positioned inside text containing accented letters, CJK characters and emoji. |
| `n01-external-paste-just-under` | replay | `session.json` | A hundred final characters of which nineteen arrived as an external paste. |
| `n02-external-paste-just-over` | replay | `session.json` | A hundred final characters of which twenty arrived as an external paste. |
| `n03-external-paste-twice-over` | replay | `session.json` | A hundred final characters of which forty arrived as an external paste. |
| `n04-large-paste-before-any-run` | replay | `session.json` | An external paste of two hundred characters with no run event before it. |
| `n15-small-paste-with-no-run` | replay | `session.json` | Seventy-two final characters of which twelve arrived as an external paste, in a log with no run event at all. |
| `n05-large-paste-after-a-run` | replay | `session.json` | The same two-hundred-character external paste, with a run event before it. |
| `n06-paste-after-focus-returns` | replay | `session.json` | An external paste whose immediately preceding event is a focus event with state gained. |
| `n07-paste-after-focus-leaves` | replay | `session.json` | The same shape with the focus event carrying state lost. |
| `n08-a-delete-of-ninety-nine` | replay | `session.json` | A single delete of ninety-nine characters from a buffer of four hundred. |
| `n09-a-delete-of-one-hundred` | replay | `session.json` | A single delete of one hundred characters from a buffer of four hundred. |
| `n10-deletes-reaching-half-the-buffer` | replay | `session.json` | Deletes totalling ninety-eight characters against a final buffer of two hundred, in two steps of forty-nine. |
| `n11-deletes-reaching-just-over-half` | replay | `session.json` | Deletes totalling one hundred against a final buffer of two hundred, in two steps of fifty. |
| `n12-few-typed-characters` | replay | `session.json` | A thousand final characters of which fifty were typed and the rest arrived as an internal paste. |
| `n13-one-more-typed-character` | replay | `session.json` | A thousand final characters of which one hundred were typed and the rest arrived as an internal paste. |
| `n14-several-at-once` | replay | `session.json` | A log that trips more than one of the conditions the other n examples isolate. |
| `a01-a-log-nobody-touched` | audit | `audit.json` | A log and the signature that was written beside it. |
| `a02-a-log-of-one-event` | audit | `audit.json` | A log containing a single event, and its signature. |
| `a03-text-with-awkward-characters` | replay, audit | `session.json` `audit.json` | A log whose text contains a quote, a backslash, a solidus, control characters, a tab, a newline, accented and CJK characters and an emoji. |
| `a04-a-line-written-twice` | audit | `audit.json` | The log from a01 with its fourth line written a second time. |
| `a05-one-event-altered` | audit | `audit.json` | The log from a01 with one character changed inside the third event, and the original signature. |
| `a06-a-change-after-the-last-checkpoint` | audit | `audit.json` | The log from a01 with its last event altered, where the signature checkpoints stop before it. |
| `a09-a-change-between-two-checkpoints` | audit | `audit.json` | A twelve-event log with checkpoints every five events, altered at the seventh. |
| `a07-no-signature-beside-the-log` | audit | `audit.json` | A log with no session.sig file next to it. |
| `a08-a-signature-that-is-not-json` | audit | `audit.json` | A log whose session.sig contains text that is not JSON. |

62 examples, 586 files, 99 kB.
