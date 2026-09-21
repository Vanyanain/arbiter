#!/usr/bin/env bash
# Launch the reference engine in the foreground, speaking the §2 protocol.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec node "$DIR/src/main.js" "$@"
