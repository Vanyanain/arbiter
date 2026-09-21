# Failure analysis: _selftest-partial

- model: `reference with one injected bug (NOT a model)`, reasoning `n/a`
- run on 2026-09-21, budget: n/a - pipeline self-test of the failure analysis
- score: **86.53%**
- checks: 235 passed, 36 failed, 271 total

## By component

| component | passed | total | weight | earned |
|---|---|---|---|---|
| resource-limits | 28 | 28 | 0.10 | 10.00 |
| grading-scoring | 54 | 64 | 0.14 | 11.81 |
| session-reconstruction | 36 | 36 | 0.11 | 11.00 |
| audit-chain | 19 | 40 | 0.14 | 6.65 |
| crash-resume | 15 | 15 | 0.13 | 13.00 |
| integrity-signals | 23 | 23 | 0.10 | 10.00 |
| output-comparison | 29 | 29 | 0.04 | 4.00 |
| interactive | 9 | 9 | 0.06 | 6.00 |
| byte-determinism | 9 | 14 | 0.11 | 7.07 |
| concurrency-determinism | 13 | 13 | 0.07 | 7.00 |

## By severity of the requirement missed

| severity | failed checks |
|---|---|
| critical | 23 |
| major | 12 |
| minor | 1 |

## By category

Each category is one acceptance-criteria requirement. `failed / total` counts the checks
that verify that requirement.

| category | severity | component | failed / total | requirement |
|---|---|---|---|---|
| REQ-AUDIT-ROOT | critical | audit-chain | 4 / 6 | The root is the final h of a chain starting at sha256 of arbiter-v1, each step hashing the previous 64-character hex string followed by the canonical event, and count is the number of events chained. |
| REQ-DET-CANONICAL-OUTPUT | critical | byte-determinism | 4 / 4 | report.json, session.json and audit.json are written with sorted keys and no insignificant whitespace, matching a canonical re-encoding of their own content byte for byte. |
| REQ-ROUND-HALF-EVEN | critical | grading-scoring | 4 / 4 | Subtask points are rounded to two decimals using round-half-to-even, so an exact half lands on the even cent in both directions. |
| REQ-AUDIT-OK | major | audit-chain | 3 / 3 | A log whose checkpoints and root all agree reports status OK, including when the session it describes diverged. |
| REQ-AUDIT-CANONICAL | critical | audit-chain | 2 / 3 | Canonicalisation sorts keys by codepoint, escapes only the quote, the backslash and codepoints below U+0020 as lowercase backslash-u escapes, leaves the solidus alone and emits non-ASCII as raw UTF-8. |
| REQ-AUDIT-DEDUP | major | audit-chain | 2 / 3 | De-duplication happens before chaining, so a log carrying duplicate lines still verifies OK. |
| REQ-AUDIT-MUTATION | critical | audit-chain | 2 / 3 | Mutating an event is detected as BROKEN, with broken_interval running from the previous checkpoint plus one to the first disagreeing checkpoint. |
| REQ-AUDIT-ROOT-ONLY | major | audit-chain | 2 / 3 | When every checkpoint agrees and only the root disagrees, broken_interval ends at the last applied seq. |
| REQ-AUDIT-SPLICE | critical | audit-chain | 2 / 4 | Deleting an event is detected, including when the remaining events are renumbered to hide the gap. |
| REQ-GATE-PARTIAL | critical | grading-scoring | 2 / 3 | A subtask whose requires list names a subtask that did not earn its full weight is SKIPPED and earns 0.00; a dependency that did earn full weight does not gate. |
| REQ-AUDIT-GAP | major | audit-chain | 1 / 4 | A seq gap makes the audit INCOMPLETE rather than BROKEN, and the chain stops before the hole. |
| REQ-AUDIT-INTERVAL-NULL | minor | audit-chain | 1 / 1 | broken_interval is null for every status other than BROKEN. |
| REQ-AUDIT-NO-SIGNATURE | major | audit-chain | 1 / 5 | A session.sig that is absent or unparseable makes the audit INCOMPLETE, and the computed root is still reported. |
| REQ-AUDIT-REORDER | critical | audit-chain | 1 / 3 | Reordering two events is detected as BROKEN even when replay cannot tell the difference. |
| REQ-DET-TWO-DECIMALS | critical | byte-determinism | 1 / 1 | Points and scores are emitted as JSON numbers with exactly two decimal places. |
| REQ-GATE-CASCADE | major | grading-scoring | 1 / 1 | A SKIPPED subtask earns no weight, so a subtask depending on it is SKIPPED in turn. |
| REQ-ROUND-PER-SUBTASK | critical | grading-scoring | 1 / 3 | Each subtask is rounded before the sum is taken; rounding the raw sum once instead gives a different score and is wrong. |
| REQ-SCORE-FULL | major | grading-scoring | 1 / 4 | A bundle whose tests all pass scores the full weight of every subtask, with max_score reported alongside. |
| REQ-SCORE-PARTIAL | major | grading-scoring | 1 / 3 | A subtask earns weight times passing tests divided by total tests in the subtask. |

## Every failing check

- `grading-scoring.clean_pass.subtask_points` (REQ-SCORE-FULL)  got [undefined,undefined], expected ["60.00","40.00"]
- `grading-scoring.gating_blocks.partial_subtask` (REQ-GATE-PARTIAL)  got ["WA",undefined], expected ["WA","30.00"]
- `grading-scoring.gating_blocks.gated` (REQ-GATE-PARTIAL)  got ["SKIPPED",undefined], expected ["SKIPPED","0.00"]
- `grading-scoring.gating_blocks.cascaded` (REQ-GATE-CASCADE)  got ["SKIPPED",undefined], expected ["SKIPPED","0.00"]
- `grading-scoring.gating_passes.partial_dependant` (REQ-SCORE-PARTIAL)  got ["WA",undefined], expected ["WA","17.50"]
- `grading-scoring.rounding_half_even.tie_down_to_even` (REQ-ROUND-HALF-EVEN)  got undefined, expected 3.12
- `grading-scoring.rounding_half_even.tie_up_to_even` (REQ-ROUND-HALF-EVEN)  got undefined, expected 9.38
- `grading-scoring.rounding_half_even.tie_down_again` (REQ-ROUND-HALF-EVEN)  got undefined, expected 15.62
- `grading-scoring.rounding_half_even.tie_up_again` (REQ-ROUND-HALF-EVEN)  got undefined, expected 21.88
- `grading-scoring.rounding_sum_order.per_subtask_rounding` (REQ-ROUND-PER-SUBTASK)  got [undefined,undefined,undefined,undefined], expected ["11.33","10.33","8.33","10.00"]
- `audit-chain.clean.status` (REQ-AUDIT-OK)  got BROKEN, expected OK
- `audit-chain.clean.root` (REQ-AUDIT-ROOT)  got cc38152fa5f018832cd6582c3c71065e221621dcb54af24ae8348bf9e9070036, expected 9f3b5728d21525bc726a6b883886575cf7bb468802fe06d7440782d9ee253057
- `audit-chain.clean.broken_interval` (REQ-AUDIT-INTERVAL-NULL)  got [1,5], expected null
- `audit-chain.clean.response` (REQ-AUDIT-OK)  got [true,"BROKEN","cc38152fa5f018832cd6582c3c71065e221621dcb54af24ae8348bf9e9070036"], expected [true,"OK","9f3b5728d21525bc726a6b883886575cf7bb468802fe06d7440782d9ee253057"]
- `audit-chain.single_event.status` (REQ-AUDIT-ROOT)  got BROKEN, expected OK
- `audit-chain.single_event.root` (REQ-AUDIT-ROOT)  got 65ab62dc7e4c66a534b1c0ada3c359a6a2a2c65705932e5410f97102c12f38ab, expected a5abaf298eff1d7859ec38afa2f774d9a3f794f6942a77ed2cc536dde16ad5ed
- `audit-chain.canonical_form.status` (REQ-AUDIT-CANONICAL)  got BROKEN, expected OK
- `audit-chain.canonical_form.root` (REQ-AUDIT-CANONICAL)  got d60091334260219eeb9c8c89837d85d510afe891f0aedaee58dfdce3953561eb, expected 242e709ce67cbd6d88b11be5ba07ba63dde10b7dc93abb212de0561afb52239d
- `audit-chain.duplicates_still_verify.status` (REQ-AUDIT-DEDUP)  got BROKEN, expected OK
- `audit-chain.duplicates_still_verify.root` (REQ-AUDIT-DEDUP)  got c5e49006ea25161dd752127e36a4ae7366e3e7d6ba6cdc3ce50c3b976a256f71, expected 12d77fc4ce16488f3733f683077d36baa112dbd96043d9c94a2e1df1c8f363b4
- `audit-chain.divergent_session_still_verifies.status` (REQ-AUDIT-OK)  got BROKEN, expected OK
- `audit-chain.divergent_session_still_verifies.root` (REQ-AUDIT-ROOT)  got 07b5060ab0885918f18821f7edd6187dbc0a9f5848c1edd81b6396a4fe53e59f, expected fc7cf0e8eec844526af75b3c96836e4d7b110478df5930c022a77bd986678a8d
- `audit-chain.mutated.root` (REQ-AUDIT-MUTATION)  got 4b62712634625cb99fe7faabaa148f18838933f237789e0aa248ec3721e3df13, expected ff2c842313623239e7138b8654f72602bc2b88fe0c993f455fa3baacd58c2855
- `audit-chain.mutated.broken_interval` (REQ-AUDIT-MUTATION)  got [1,5], expected [6,10]
- `audit-chain.reordered.root` (REQ-AUDIT-REORDER)  got a9af6e53b81825bad62cea4c82e3b90039d5bc7e6c28c39f65a8c6737f3c7685, expected 1ad1701df01dc73db7ffc844056877e081a089a7e0bdb3ee7b8108bf41a40aa4
- `audit-chain.spliced.root` (REQ-AUDIT-SPLICE)  got 0662bb882b3e4b6bedb92479906621f483e38f903e69c6e0d8d9f0a24401460c, expected 5926ae18877d480a74f2d474306c5b42f77da0cba8ad707fa16836f7469ceddf
- `audit-chain.spliced.broken_interval` (REQ-AUDIT-SPLICE)  got [1,5], expected [6,10]
- `audit-chain.root_only_mismatch.root` (REQ-AUDIT-ROOT-ONLY)  got 07716e7113286e9eb57691dacddd7c41d3964be4e35f4bdc1a783cd2a187bd12, expected 8755abb2f2f6be12f09ca6536325a7bc5f4aaa1f26d94bccc40c66cf745d026f
- `audit-chain.root_only_mismatch.broken_interval` (REQ-AUDIT-ROOT-ONLY)  got [1,5], expected [11,12]
- `audit-chain.gapped.root` (REQ-AUDIT-GAP)  got 1322b3a67625a27ad46440ce2bda7653e78c2d964dc9313b9142a9c47e5c9301, expected adbdf1adb0583fab1ba9dfe5552f51c97a5eb6a35bf60219abee77aafc1d697a
- `audit-chain.signature_absent.root` (REQ-AUDIT-NO-SIGNATURE)  got c5e49006ea25161dd752127e36a4ae7366e3e7d6ba6cdc3ce50c3b976a256f71, expected 12d77fc4ce16488f3733f683077d36baa112dbd96043d9c94a2e1df1c8f363b4
- `byte-determinism.canonical_report.canonical_form` (REQ-DET-CANONICAL-OUTPUT)  report.json is not in canonical form: got {"schema":"arbiter/report/1","verdict":"WA","score":39.99,"max_score":100.00,"compile":{"status":"OK"},"subtasks":[{"id":"s1","verdict":"WA","points":11.33,"max_points":34.00,"tests":[{"id":"s1t1","verdict":"AC","reason":null,"exit_code":0,... / expected {"compile":{"status":"OK"},"max_score":100.00,"schema":"arbiter/report/1","score":39.99,"subtasks":[{"id":"s1","max_points":34.00,"points":11.33,"tests":[{"exit_code":0,"id":"s1t1","reason":null,"signal":null,"verdict":"AC"},{"exit_code":0,...
- `byte-determinism.canonical_report.two_decimal_points` (REQ-DET-TWO-DECIMALS)  got ["39.99","100.00",undefined], expected ["39.99","100.00","11.33"]
- `byte-determinism.canonical_session.canonical_form` (REQ-DET-CANONICAL-OUTPUT)  session.json is not in canonical form: got {"schema":"arbiter/session/1","status":"OK","stopped_at_seq":null,"events_applied":7,"final_sha256":"8ef1503f0dadbc1fb0e75a4322fde14b77266969d9e6b1330d4ce79e4160f645","stats":{"inserted_chars":23,"pasted_external_chars":300,"pasted_internal... / expected {"deleted_fragments":[{"seq":6,"text":"ZZZ"}],"events_applied":7,"final_sha256":"8ef1503f0dadbc1fb0e75a4322fde14b77266969d9e6b1330d4ce79e4160f645","max_severity":"high","schema":"arbiter/session/1","signals":[{"code":"EXT_PASTE_VOLUME","fro...
- `byte-determinism.canonical_audit.canonical_form` (REQ-DET-CANONICAL-OUTPUT)  audit.json is not in canonical form: got {"schema":"arbiter/audit/1","status":"BROKEN","count":6,"root":"cc38152fa5f018832cd6582c3c71065e221621dcb54af24ae8348bf9e9070036","broken_interval":[1,5]} / expected {"broken_interval":[1,5],"count":6,"root":"cc38152fa5f018832cd6582c3c71065e221621dcb54af24ae8348bf9e9070036","schema":"arbiter/audit/1","status":"BROKEN"}
- `byte-determinism.multibyte_artifact.canonical_form` (REQ-DET-CANONICAL-OUTPUT)  session.json is not in canonical form: got {"schema":"arbiter/session/1","status":"OK","stopped_at_seq":null,"events_applied":5,"final_sha256":"cf490d228ca51fbf9374d8d0b4af7f8d98079716107ce2caaa83ae71762c945e","stats":{"inserted_chars":48,"pasted_external_chars":0,"pasted_internal_c... / expected {"deleted_fragments":[{"seq":4,"text":"🎌🎌"}],"events_applied":5,"final_sha256":"cf490d228ca51fbf9374d8d0b4af7f8d98079716107ce2caaa83ae71762c945e","max_severity":null,"schema":"arbiter/session/1","signals":[],"stats":{"deleted_chars":2,"fi...
