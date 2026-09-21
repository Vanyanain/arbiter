#!/usr/bin/env bash
# Prepare Arbiter from a clean checkout. No network access is required and
# no third-party dependencies are installed: the engine is pure stdlib.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"

PY="${ARBITER_PYTHON:-}"
if [ -z "$PY" ]; then
  for candidate in python3 python3.12 python3.11 python3.10 python3.9 python; do
    if command -v "$candidate" >/dev/null 2>&1; then
      PY="$candidate"
      break
    fi
  done
fi

if [ -z "$PY" ]; then
  echo "arbiter: no python3 interpreter found" >&2
  exit 2
fi

chmod +x "$HERE/start.sh" "$HERE/build.sh" 2>/dev/null || true

# Fail the build loudly if any module fails to parse.
"$PY" -B - "$ROOT/src/arbiter" <<'PYEOF'
import os
import sys
import tempfile

root = sys.argv[1]
for name in sorted(os.listdir(root)):
    if not name.endswith(".py"):
        continue
    path = os.path.join(root, name)
    with open(path, "rb") as fh:
        compile(fh.read(), path, "exec")
sys.path.insert(0, os.path.dirname(root))
os.environ["PYTHONDONTWRITEBYTECODE"] = "1"
import arbiter.server  # noqa: F401  (import-time sanity check)
print("arbiter: build ok", file=sys.stderr)
PYEOF
