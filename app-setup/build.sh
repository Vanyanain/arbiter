#!/usr/bin/env bash
# Prepare a solution for running, from a clean checkout, with no network access.
# Idempotent: running it twice is a no-op beyond refreshing the stamp.
#
#   ARBITER_SOLUTION_DIR  directory of the solution to build (default: reference)
#                         may be absolute, or relative to the repo root.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOLUTION_DIR="${ARBITER_SOLUTION_DIR:-reference}"
case "$SOLUTION_DIR" in
  /*) SOLUTION="$SOLUTION_DIR" ;;
  *)  SOLUTION="$ROOT/$SOLUTION_DIR" ;;
esac

die() { printf 'build.sh: %s\n' "$*" >&2; exit 1; }

# --- toolchain -------------------------------------------------------------
command -v node >/dev/null 2>&1 || die "node not found on PATH (need >= 18)"
NODE_VERSION="$(node -v)"                 # e.g. v20.11.1
NODE_MAJOR="${NODE_VERSION#v}"
NODE_MAJOR="${NODE_MAJOR%%.*}"
case "$NODE_MAJOR" in
  ''|*[!0-9]*) die "could not parse node version from '$NODE_VERSION'" ;;
esac
[ "$NODE_MAJOR" -ge 18 ] || die "node $NODE_VERSION is too old (need >= 18)"

command -v python3 >/dev/null 2>&1 || die "python3 not found on PATH"
PYTHON_VERSION="$(python3 -c 'import sys; print("%d.%d.%d" % sys.version_info[:3])')"

# --- solution --------------------------------------------------------------
# No dependency installation happens here: this project is stdlib-only by
# design, so a clean checkout is already buildable offline. A solution may
# still ship its own offline build step; honour it when present.
if [ -d "$SOLUTION" ] && [ -x "$SOLUTION/app-setup/build.sh" ]; then
  ( cd "$SOLUTION" && ./app-setup/build.sh )
elif [ -d "$SOLUTION" ] && [ -f "$SOLUTION/app-setup/build.sh" ]; then
  ( cd "$SOLUTION" && bash ./app-setup/build.sh )
fi

# --- stamp -----------------------------------------------------------------
STATE="$ROOT/.arbiter"
mkdir -p "$STATE"
{
  printf 'node=%s\n' "$NODE_VERSION"
  printf 'python3=%s\n' "$PYTHON_VERSION"
  printf 'solution=%s\n' "$SOLUTION_DIR"
  printf 'uname=%s\n' "$(uname -s)"
} > "$STATE/build.stamp"

printf 'build.sh: ok (node %s, python3 %s, solution %s)\n' \
  "$NODE_VERSION" "$PYTHON_VERSION" "$SOLUTION_DIR" >&2
