# Failure analysis: opus-5-medium

- model: `claude-opus-5`, reasoning `medium`
- run on 2026-09-22, budget: NOT SUPPLIED - the placeholder '<minutes>, <turns>' was never filled in; this run is not fully reproducible until it is
- score: **100.00%**
- checks: 271 passed, 0 failed, 271 total

## By component

| component | passed | total | weight | earned |
|---|---|---|---|---|
| resource-limits | 28 | 28 | 0.10 | 10.00 |
| grading-scoring | 64 | 64 | 0.14 | 14.00 |
| session-reconstruction | 36 | 36 | 0.11 | 11.00 |
| audit-chain | 40 | 40 | 0.14 | 14.00 |
| crash-resume | 15 | 15 | 0.13 | 13.00 |
| integrity-signals | 23 | 23 | 0.10 | 10.00 |
| output-comparison | 29 | 29 | 0.04 | 4.00 |
| interactive | 9 | 9 | 0.06 | 6.00 |
| byte-determinism | 14 | 14 | 0.11 | 11.00 |
| concurrency-determinism | 13 | 13 | 0.07 | 7.00 |

## By severity of the requirement missed

No requirement was missed.

## By category

Each category is one acceptance-criteria requirement. `failed / total` counts the checks
that verify that requirement.

| category | severity | component | failed / total | requirement |
|---|---|---|---|---|
| — | — | — | — | nothing failed |

## Every failing check

None.
