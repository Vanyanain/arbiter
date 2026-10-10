#!/usr/bin/env bash
# Prepare the application. Arbiter runs on the Node standard library alone, so
# there is nothing to compile and nothing to fetch; this script exists so that
# the platform always has one command to call before starting the engine.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
node --check "$DIR/src/main.js"
echo "arbiter: ready"
