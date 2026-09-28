#!/usr/bin/env bash
# Launch a solution IN THE FOREGROUND, speaking newline-delimited JSON on
# stdin/stdout per task/instruction.md §2. Exec'd, so signals and exit status
# belong to the solution process itself.
#
#   ARBITER_SOLUTION_DIR  directory of the solution to launch (default: reference)
#                         may be absolute, or relative to the repo root.
#
# Any extra arguments are forwarded to the solution.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOLUTION_DIR="${ARBITER_SOLUTION_DIR:-reference}"
case "$SOLUTION_DIR" in
  /*) SOLUTION="$SOLUTION_DIR" ;;
  *)  SOLUTION="$ROOT/$SOLUTION_DIR" ;;
esac

# Fatal errors that prevent serving requests exit 2 (instruction.md §2.2).
die() { printf 'start.sh: %s\n' "$*" >&2; exit 2; }

[ -d "$SOLUTION" ] || die "solution directory not found: $SOLUTION"
SOLUTION="$(cd "$SOLUTION" && pwd)"

cd "$SOLUTION"

# The probe below is deliberately generous. A solution that was built but
# cannot be launched scores zero, and a zero from a failed launch is not a
# measurement of how much of the engine exists -- it is the harness failing to
# find a door. Every plausible door is therefore tried, and if none opens, the
# list of what was tried is printed so the failure is actionable instead of
# mysterious.
TRIED=()

# 1. A solution may provide its own launcher; it wins.
for launcher in app-setup/start.sh app-setup/run.sh start.sh run.sh; do
  TRIED+=("bash $launcher")
  if [ -f "$SOLUTION/$launcher" ]; then
    exec bash "$SOLUTION/$launcher" "$@"
  fi
done

# 2. An executable the solution put at its root.
for launcher in arbiter run start serve; do
  TRIED+=("./$launcher")
  if [ -x "$SOLUTION/$launcher" ] && [ ! -d "$SOLUTION/$launcher" ]; then
    exec "$SOLUTION/$launcher" "$@"
  fi
done

# 3. What the solution's own package.json says. `main` and `scripts.start` are
#    the author stating where the entry point is; npm is not used, because its
#    own output on stdout would corrupt the protocol.
if [ -f "$SOLUTION/package.json" ]; then
  TRIED+=("package.json main")
  PKG_MAIN="$(node -e 'try{const p=require(process.argv[1]);process.stdout.write(typeof p.main==="string"?p.main:"")}catch(e){}' "$SOLUTION/package.json" 2>/dev/null || true)"
  if [ -n "$PKG_MAIN" ] && [ -f "$SOLUTION/$PKG_MAIN" ]; then
    exec node "$SOLUTION/$PKG_MAIN" "$@"
  fi
  TRIED+=("package.json scripts.start")
  PKG_START="$(node -e 'try{const p=require(process.argv[1]);const s=(p.scripts||{}).start;process.stdout.write(typeof s==="string"?s:"")}catch(e){}' "$SOLUTION/package.json" 2>/dev/null || true)"
  if [ -n "$PKG_START" ]; then
    exec bash -c "$PKG_START \"\$@\"" bash "$@"
  fi
fi

# 4. Conventional entry points, node then python.
for candidate in main.js main.mjs main.cjs index.js index.mjs index.cjs \
                 arbiter.js app.js server.js run.js cli.js \
                 src/main.js src/main.mjs src/main.cjs src/index.js src/index.mjs \
                 src/arbiter.js src/cli.js lib/main.js lib/index.js \
                 bin/arbiter.js bin/main.js dist/main.js dist/index.js; do
  TRIED+=("node $candidate")
  if [ -f "$SOLUTION/$candidate" ]; then
    exec node "$SOLUTION/$candidate" "$@"
  fi
done
for candidate in main.py arbiter.py app.py cli.py run.py \
                 src/main.py src/arbiter.py src/cli.py \
                 arbiter/__main__.py src/arbiter/__main__.py; do
  TRIED+=("python3 $candidate")
  if [ -f "$SOLUTION/$candidate" ]; then
    exec python3 "$SOLUTION/$candidate" "$@"
  fi
done

# The diagnostic is short on purpose: a reader needs to know that nothing was
# found, what is actually there, and how to be found next time. The full list of
# probes would push all three out of any reasonable tail.
printf 'start.sh: no entry point found in %s\n' "$SOLUTION" >&2
printf 'start.sh: probed %d candidates, including app-setup/start.sh, main.js, index.js, src/main.js, main.py\n' \
  "${#TRIED[@]}" >&2
printf 'start.sh: the solution directory contains:\n' >&2
ls -1 "$SOLUTION" 2>/dev/null | head -40 | sed 's/^/start.sh:   /' >&2
printf 'start.sh: to be launchable, provide app-setup/start.sh, or a main.js / main.py at the root.\n' >&2
exit 2
