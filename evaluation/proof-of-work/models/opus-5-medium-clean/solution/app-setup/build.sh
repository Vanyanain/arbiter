#!/usr/bin/env bash
# =============================================================================
# Prepare the solution from a clean checkout, with NO network access.
# =============================================================================
#
#   invoked as          bash app-setup/build.sh
#   working directory   the root of your solution
#   exit status         0 once the solution is ready for app-setup/start.sh
#
# The engine is pure Python 3 with no third-party dependencies, so the only
# preparation is a byte-compile: it doubles as a syntax check and keeps the
# first request from paying for compilation.  Re-running it is harmless.
#
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

command -v python3 >/dev/null 2>&1 || {
  printf 'build.sh: python3 not found on PATH\n' >&2
  exit 1
}

python3 -m compileall -q src >/dev/null

exit 0
