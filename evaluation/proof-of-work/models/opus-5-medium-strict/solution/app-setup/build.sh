#!/usr/bin/env bash
# Prepare the solution. No third-party dependencies and no network access:
# all this does is byte-compile the engine so the first request is not paying
# for it, and check that the interpreter can import it.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

python3 -m compileall -q src >/dev/null 2>&1 || true
python3 -c "import sys; sys.path.insert(0, 'src'); import arbiter.sessionlog, arbiter.grading, arbiter.runner, arbiter.compare, arbiter.canon, arbiter.buffer"

exit 0
