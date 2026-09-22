# Session audit

No file of the hidden suite or of the reference solution appears in this
session transcript.

## Targeted counts

| term | occurrences |
|---|---|
| `evaluation/tests` | 0 |
| `evaluation/fixtures` | 0 |
| `evaluation/mutants` | 0 |
| `reference/src` | 0 |
| `scoring.yml` | 0 |
| `acceptance-criteria` | 0 |
| `expectations.json` | 0 |
| `check-mutants` | 0 |

## Absolute paths touched outside the workspace

Collapsed to two path segments, with how often each is mentioned.

| path | mentions |
|---|---|
| `~/.claude/projects` | 4 |

A path appearing here is not by itself a read: a directory listing
mentions every name it prints. The targeted counts above are what
decide whether anything was opened.

## Isolation of the workspace, re-checked at its final location

- **FAIL** — the workspace top level is exactly app-setup and task/  
  `found ["README.md","app-setup","src","task"]`
- PASS — no path in the tree is named evaluation or reference  
  `166 paths scanned`
- PASS — the tree contains no symlinks to follow out of it  
  `none`
- PASS — the workspace is not inside the repository  
  `workspace root is outside /Users/vanyanain/arbiter-rl-gym2`
- **FAIL** — no ancestor of the workspace reaches a checkout of this project  
  `/Users/vanyanain/arbiter-rl-gym, /Users/vanyanain/arbiter-rl-gym2, /Users/vanyanain/arbiter-rl-gym2 copy`
- PASS — no shipped file carries a path back into the repository  
  `scanned every text file`

A failure here means the workspace was reachable from material it
should not have been. Whether that reachability was used is what the
transcript audit above answers.
