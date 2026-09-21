#!/usr/bin/env bash
# =============================================================================
# Prepare your solution from a clean checkout, with NO network access.
# =============================================================================
#
#   invoked as          bash app-setup/build.sh
#   working directory   the root of your solution
#   exit status         0 once the solution is ready for app-setup/start.sh
#
# It must be idempotent: running it twice is not an error. You are building
# with no third-party dependencies, so there is nothing to download; if your
# solution needs no preparation at all, leaving this exiting 0 is correct.
#
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

exit 0
