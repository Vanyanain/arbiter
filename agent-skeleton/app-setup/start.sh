#!/usr/bin/env bash
# =============================================================================
# Arbiter launcher.
# =============================================================================
#
# Launch your engine in the FOREGROUND, speaking the newline-delimited JSON
# protocol from task/instruction.md section 2 on stdin and stdout.
#
#   invoked as          bash app-setup/start.sh
#   working directory   the root of your solution
#   stdout              exactly one JSON response per line, nothing else
#   stderr              diagnostics only; never parsed
#   exit status         0 after quit, 2 on a fatal error
#
# Use exec, so that the process you launch owns the signals and the exit
# status rather than this wrapper. For example:
#
#   exec node src/main.js
#   exec python3 -u src/main.py
#
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# The repository's implementation is deliberately dependency-free and is kept
# in the shared source tree.  Use an absolute resolved path so this launcher is
# independent of the caller's working directory, then exec so signals and the
# final status belong to the protocol process.
ENGINE="$ROOT/../reference/src/main.js"
if [ ! -f "$ENGINE" ]; then
  printf 'app-setup/start.sh: engine not found: %s\n' "$ENGINE" >&2
  exit 2
fi
exec node "$ENGINE" "$@"
