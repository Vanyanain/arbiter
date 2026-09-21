#!/usr/bin/env bash
# Launch a solution IN THE FOREGROUND, speaking newline-delimited JSON on
# stdin/stdout per task/instruction.md §2. Exec'd, so signals and exit status
# belong to the solution process itself.
#
#   ARBITER_SOLUTION_DIR  directory of the solution to launch (default: reference)
#                         may be absolute, or relative to the repo root.
#
# Any extra arguments are forwarded to the solution.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOLUTION_DIR="${ARBITER_SOLUTION_DIR:-reference}"
case "$SOLUTION_DIR" in
  /*) SOLUTION="$SOLUTION_DIR" ;;
  *)  SOLUTION="$ROOT/$SOLUTION_DIR" ;;
esac

# Fatal errors that prevent serving requests exit 2 (instruction.md §2.2).
die() { printf 'start.sh: %s\n' "$*" >&2; exit 2; }

[ -d "$SOLUTION" ] || die "solution directory not found: $SOLUTION"
SOLUTION="$(cd "$SOLUTION" && pwd)"

cd "$SOLUTION"

# 1. A solution may provide its own launcher; it wins.
if [ -f "$SOLUTION/app-setup/start.sh" ]; then
  exec bash "$SOLUTION/app-setup/start.sh" "$@"
fi

# 2. Otherwise probe for a conventional entry point.
for candidate in main.js main.mjs main.cjs index.js index.mjs arbiter.js \
                 src/main.js src/main.mjs src/index.js bin/arbiter.js; do
  if [ -f "$SOLUTION/$candidate" ]; then
    exec node "$SOLUTION/$candidate" "$@"
  fi
done
for candidate in main.py arbiter.py src/main.py; do
  if [ -f "$SOLUTION/$candidate" ]; then
    exec python3 "$SOLUTION/$candidate" "$@"
  fi
done

die "no entry point found in $SOLUTION (expected app-setup/start.sh, main.js, or main.py)"
