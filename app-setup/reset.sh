#!/usr/bin/env bash
# Delete generated state so the next build starts clean. Safe to run twice:
# every removal is unconditional and tolerates a missing target.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Guard: only ever delete inside this repository.
[ -f "$ROOT/package.json" ] || { printf 'reset.sh: refusing to run outside the repo root\n' >&2; exit 1; }

removed=0
scrub() {
  for target in "$@"; do
    case "$target" in
      "$ROOT"/*) ;;
      *) continue ;;
    esac
    if [ -e "$target" ]; then
      rm -rf -- "$target"
      removed=$((removed + 1))
    fi
  done
}

# Harness state written by build.sh and the runners.
scrub "$ROOT/.arbiter"

# Per-bundle output written by a graded run: out/ holds report.json,
# trace.json, session.json, audit.json and the grading journal.
while IFS= read -r dir; do
  scrub "$dir"
done < <(find "$ROOT/task/public" "$ROOT/evaluation" -type d -name out -prune 2>/dev/null || true)

# Scratch directories from interrupted runs.
while IFS= read -r dir; do
  scrub "$dir"
done < <(find "$ROOT/evaluation" -maxdepth 2 -type d -name '.tmp*' -prune 2>/dev/null || true)

printf 'reset.sh: ok (%d path(s) removed)\n' "$removed" >&2
