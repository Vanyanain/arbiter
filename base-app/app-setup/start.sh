#!/usr/bin/env bash
# Launch Arbiter in the foreground, speaking the line-based protocol on stdin
# and stdout. See docs/protocol.md.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec node "$DIR/src/main.js" "$@"
