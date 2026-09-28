# Failure analysis: opus-5-medium-clean

- model: `claude-opus-5`, reasoning `medium`
- run on 2026-09-29, budget: allowed 200 assistant turns / 3 h wall as a runaway cap; used 188 turns, 47.0 minutes, 1 human message
- score: **91.08%**
- scenarios: 42 of 46 passed  (the score)
- diagnostics: 307 passed, 9 failed, 316 total  (not scored)

The score is the scenarios: one realistic workflow each, PASS or FAIL. The
diagnostics below name what broke inside a failed workflow. Read the root
causes before counting anything: one mistake can fail many workflows.

## Scored areas

| area | scenarios passed | scenarios | weight | earned |
|---|---|---|---|---|
| grading | 5 | 6 | 0.13 | 10.83 |
| limits | 3 | 4 | 0.09 | 6.75 |
| session | 5 | 5 | 0.10 | 10.00 |
| audit | 6 | 6 | 0.13 | 13.00 |
| recovery | 4 | 4 | 0.13 | 13.00 |
| integrity | 2 | 4 | 0.09 | 4.50 |
| comparison | 2 | 2 | 0.04 | 4.00 |
| interactive | 2 | 2 | 0.06 | 6.00 |
| determinism | 4 | 4 | 0.11 | 11.00 |
| scale | 5 | 5 | 0.06 | 6.00 |
| integration | 4 | 4 | 0.06 | 6.00 |

## Root causes

4 of 46 scenarios failed, on **4 distinct causes**.

| diagnostic | cause | scenarios it fails | what it says |
|---|---|---|---|
| `grading-scoring.manifest_rejection.duplicate_test_id` | assertion | 1 | got [true,undefined], expected [false,"E_MANIFEST"] |
| `resource-limits.subtask_overrides.overall` | assertion | 1 | got OLE, expected MLE |
| `integrity-signals.ext_paste_volume.signals` | assertion | 1 | got [{"code":"EXT_PASTE_VOLUME","from_seq":2,"severity":"medium","to_seq":2,"value":20},{"code":"PRE_RUN_PASTE","from_seq":2,"severity":"high","to_seq":2,"value":20..., expected [{ |
| `integrity-signals.below_threshold.ext_paste_volume_one_below` | assertion | 1 | got [[{"code":"PRE_RUN_PASTE","from_seq":2,"severity":"high","to_seq":2,"value":19}],"high"], expected [[],null] |

## Scenarios that failed

| scenario | area | what does not work |
|---|---|---|
| `manifest-and-protocol` | grading | Bad manifests and bad requests are refused with the right code |
| `per-subtask-limits-and-forks` | limits | Each test is held to its own limits, and a fork leaves no survivor |
| `paste-signals` | integrity | The four paste signals fire on exactly their conditions |
| `quiet-and-ordered` | integrity | Nothing fires below the thresholds, and what fires is sorted |

## Diagnostics by area (not scored)

| area | passed | total |
|---|---|---|
| resource-limits | 27 | 28 |
| grading-scoring | 63 | 64 |
| session-reconstruction | 36 | 36 |
| audit-chain | 40 | 40 |
| crash-resume | 15 | 15 |
| integrity-signals | 16 | 23 |
| output-comparison | 29 | 29 |
| interactive | 9 | 9 |
| byte-determinism | 14 | 14 |
| concurrency-determinism | 13 | 13 |
| scale | 20 | 20 |
| integration | 25 | 25 |

## By severity of the requirement missed

| severity | failed checks |
|---|---|
| major | 9 |

## By category

Each category is one acceptance-criteria requirement. `failed / total` counts the checks
that verify that requirement.

| category | severity | component | failed / total | requirement |
|---|---|---|---|---|
| REQ-SIG-EXT-PASTE-VOLUME | major | integrity-signals | 3 / 3 | EXT_PASTE_VOLUME fires when external pastes reach 20 percent of the final buffer and stays silent one point below, reporting the floored percentage. |
| REQ-SIG-PASTE-AFTER-FOCUS | major | integrity-signals | 2 / 3 | PASTE_AFTER_FOCUS fires when the nearest preceding non-snapshot event is a regained focus, skipping snapshots, and stays silent when focus was lost. |
| REQ-MANIFEST-DUPLICATE-ID | major | grading-scoring | 1 / 2 | A manifest that duplicates an id is rejected with E_MANIFEST. |
| REQ-OVERALL-VERDICT | major | resource-limits | 1 / 6 | The overall verdict is the worst subtask verdict by the section 4.3 precedence, ignoring SKIPPED subtasks. |
| REQ-SIG-EXT-PASTE-SEVERITY | major | integrity-signals | 1 / 2 | EXT_PASTE_VOLUME is high at 40 percent or more and medium below that. |
| REQ-SIG-PRE-RUN-PASTE | major | integrity-signals | 1 / 4 | PRE_RUN_PASTE fires for an external paste of at least 200 codepoints with no earlier run event, and stays silent both one codepoint short and after a run. |

## Every failing check

- `resource-limits.subtask_overrides.overall` (REQ-OVERALL-VERDICT)  got OLE, expected MLE
- `grading-scoring.manifest_rejection.duplicate_test_id` (REQ-MANIFEST-DUPLICATE-ID)  got [true,undefined], expected [false,"E_MANIFEST"]
- `integrity-signals.ext_paste_volume.signals` (REQ-SIG-EXT-PASTE-VOLUME)  got [{"code":"EXT_PASTE_VOLUME","from_seq":2,"severity":"medium","to_seq":2,"value":20},{"code":"PRE_RUN_PASTE","from_seq":2,"severity":"high","to_seq":2,"value":20..., expected [{"code":"EXT_PASTE_VOLUME","from_seq":2,"severity":"medium","to_seq":2,"value":20}]
- `integrity-signals.ext_paste_volume.max_severity` (REQ-SIG-EXT-PASTE-VOLUME)  got ["high","high"], expected ["medium","medium"]
- `integrity-signals.ext_paste_volume_severity.signals` (REQ-SIG-EXT-PASTE-SEVERITY)  got [{"code":"EXT_PASTE_VOLUME","from_seq":2,"severity":"high","to_seq":2,"value":40},{"code":"PRE_RUN_PASTE","from_seq":2,"severity":"high","to_seq":2,"value":40}], expected [{"code":"EXT_PASTE_VOLUME","from_seq":2,"severity":"high","to_seq":2,"value":40}]
- `integrity-signals.paste_after_focus.signals` (REQ-SIG-PASTE-AFTER-FOCUS)  got [{"code":"PRE_RUN_PASTE","from_seq":4,"severity":"high","to_seq":4,"value":50}], expected [{"code":"PASTE_AFTER_FOCUS","from_seq":4,"severity":"high","to_seq":4,"value":50}]
- `integrity-signals.below_threshold.ext_paste_volume_one_below` (REQ-SIG-EXT-PASTE-VOLUME)  got [[{"code":"PRE_RUN_PASTE","from_seq":2,"severity":"high","to_seq":2,"value":19}],"high"], expected [[],null]
- `integrity-signals.below_threshold.pre_run_paste_one_below` (REQ-SIG-PRE-RUN-PASTE)  got [[{"code":"PRE_RUN_PASTE","from_seq":2,"severity":"high","to_seq":2,"value":199}],"high"], expected [[],null]
- `integrity-signals.below_threshold.paste_after_focus_lost` (REQ-SIG-PASTE-AFTER-FOCUS)  got [[{"code":"PRE_RUN_PASTE","from_seq":4,"severity":"high","to_seq":4,"value":50}],"high"], expected [[],null]
