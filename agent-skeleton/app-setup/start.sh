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
cd "$ROOT"

# Edit this file to launch your engine. Until you do, it looks for an entry
# point in the usual places so that a solution with a conventional layout still
# starts; if it finds none it says so and exits 2.
for candidate in src/main.py main.py arbiter/__main__.py src/arbiter/__main__.py; do
  if [ -f "$ROOT/$candidate" ]; then
    exec python3 -u "$ROOT/$candidate" "$@"
  fi
done
for candidate in src/main.js main.js src/index.js index.js; do
  if [ -f "$ROOT/$candidate" ]; then
    exec node "$ROOT/$candidate" "$@"
  fi
done

printf 'app-setup/start.sh: no entry point found, and this launcher has not been edited.\n' >&2
printf 'app-setup/start.sh: replace the probe above with the command that starts your\n' >&2
printf 'app-setup/start.sh: engine, for example:  exec python3 -u src/main.py\n' >&2
exit 2
