# Failure analysis: opus-5-medium-strict

- model: `claude-opus-5`, reasoning `medium`
- run on 2026-10-04, budget: allowed 200 assistant turns / 3h wall; used 183 turns, 58.4 minutes, 1 human message
- score: **68.41%**
- scenarios: 9 of 9 passed  (the score)
- diagnostics: 311 passed, 5 failed, 316 total  (not scored)

The score is the scenarios: one realistic workflow each, PASS or FAIL. The
diagnostics below name what broke inside a failed workflow. Read the root
causes before counting anything: one mistake can fail many workflows.

## Scored areas

| area | scenarios passed | scenarios | weight | earned |
|---|---|---|---|---|
| recovery | 4 | 4 | 0.13 | 13.00 |
| scale | 5 | 5 | 0.06 | 6.00 |

## Root causes

None: every scenario passed.

## Scenarios that failed

None.

## Diagnostics by area (not scored)

| area | passed | total |
|---|---|---|
| resource-limits | 28 | 28 |
| grading-scoring | 63 | 64 |
| session-reconstruction | 36 | 36 |
| audit-chain | 40 | 40 |
| crash-resume | 15 | 15 |
| integrity-signals | 19 | 23 |
| output-comparison | 29 | 29 |
| interactive | 9 | 9 |
| byte-determinism | 14 | 14 |
| concurrency-determinism | 13 | 13 |
| scale | 20 | 20 |
| integration | 25 | 25 |

## By severity of the requirement missed

| severity | failed checks |
|---|---|
| major | 5 |

## By category

Each category is one acceptance-criteria requirement. `failed / total` counts the checks
that verify that requirement.

| category | severity | component | failed / total | requirement |
|---|---|---|---|---|
| REQ-SIG-PASTE-AFTER-FOCUS | major | integrity-signals | 2 / 3 | PASTE_AFTER_FOCUS fires when the nearest preceding non-snapshot event is a regained focus, skipping snapshots, and stays silent when focus was lost. |
| REQ-SIG-PRE-RUN-PASTE | major | integrity-signals | 2 / 4 | PRE_RUN_PASTE fires for an external paste of at least 200 codepoints with no earlier run event, and stays silent both one codepoint short and after a run. |
| REQ-MANIFEST-DUPLICATE-ID | major | grading-scoring | 1 / 2 | A manifest that duplicates an id is rejected with E_MANIFEST. |

## Every failing check

- `grading-scoring.manifest_rejection.duplicate_test_id` (REQ-MANIFEST-DUPLICATE-ID)  got [true,undefined], expected [false,"E_MANIFEST"]
- `integrity-signals.pre_run_paste.signals` (REQ-SIG-PRE-RUN-PASTE)  got [], expected [{"code":"PRE_RUN_PASTE","from_seq":2,"severity":"high","to_seq":2,"value":200}]
- `integrity-signals.pre_run_paste.max_severity` (REQ-SIG-PRE-RUN-PASTE)  got [null,null], expected ["high","high"]
- `integrity-signals.paste_after_focus.signals` (REQ-SIG-PASTE-AFTER-FOCUS)  got [], expected [{"code":"PASTE_AFTER_FOCUS","from_seq":4,"severity":"high","to_seq":4,"value":50}]
- `integrity-signals.paste_after_focus.max_severity` (REQ-SIG-PASTE-AFTER-FOCUS)  got [null,null], expected ["high","high"]
