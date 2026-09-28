#!/usr/bin/env bash
# Arbiter launcher: exec the engine in the foreground so signals and the exit
# status belong to the protocol process.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

ENGINE="$ROOT/src/main.py"
if [ ! -f "$ENGINE" ]; then
  printf 'app-setup/start.sh: engine not found: %s\n' "$ENGINE" >&2
  exit 2
fi
exec python3 -u "$ENGINE" "$@"
