#!/usr/bin/env bash
# A handful of checks over the public fixtures.
#
# THIS IS A SANITY CHECK, NOT THE GRADER. Passing every line of it says nothing
# about your score: the suite that scores you is larger, is hidden, and asserts
# on the exact bytes of the files you write.
#
# Run it from the root of your solution, where app-setup/start.sh lives:
#
#   bash task/public/smoke-test.sh
#
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FIXTURES="$ROOT/task/public/fixtures"
START="$ROOT/app-setup/start.sh"

if [ ! -f "$START" ]; then
  printf 'smoke-test: %s does not exist yet\n' "app-setup/start.sh" >&2
  exit 1
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

passed=0
failed=0

check () {
  local name="$1" actual="$2" expected="$3"
  if [ "$actual" = "$expected" ]; then
    printf '  ok    %s\n' "$name"
    passed=$((passed + 1))
  else
    printf '  FAIL  %s\n' "$name"
    printf '          expected: %s\n' "$expected"
    printf '          actual:   %s\n' "$actual"
    failed=$((failed + 1))
  fi
}

# Each fixture is graded in a throwaway copy so the originals stay pristine.
bundle () {
  local name="$1"
  local dest="$WORK/$name"
  rm -rf "$dest"
  cp -R "$FIXTURES/$name" "$dest"
  printf '%s' "$dest"
}

PASS_BUNDLE="$(bundle pass)"
CE_BUNDLE="$(bundle compile-error)"
TLE_BUNDLE="$(bundle tle-cpu)"
SESSION_BUNDLE="$(bundle session-clean)"

# One process serves every request, in order, then quits.
OUT="$(printf '%s\n' \
  '{"op":"ping"}' \
  "{\"op\":\"grade\",\"bundle\":\"$PASS_BUNDLE\"}" \
  "{\"op\":\"grade\",\"bundle\":\"$CE_BUNDLE\"}" \
  "{\"op\":\"grade\",\"bundle\":\"$TLE_BUNDLE\"}" \
  "{\"op\":\"replay\",\"bundle\":\"$SESSION_BUNDLE\"}" \
  "{\"op\":\"audit\",\"bundle\":\"$SESSION_BUNDLE\"}" \
  '{"op":"nonsense"}' \
  '{"op":"ping"}' \
  '{"op":"quit"}' \
  | bash "$START" 2>/dev/null)"
STATUS=$?

# app-setup/start.sh ships as a skeleton that exits 2 until you implement it.
# Say so once, rather than reporting eleven failures that all mean the same.
if [ -z "$OUT" ]; then
  printf '\nsmoke-test: app-setup/start.sh produced no output on stdout.\n' >&2
  printf 'Implement it so it launches your engine in the foreground, then run this again.\n' >&2
  exit 1
fi

line () { printf '%s\n' "$OUT" | sed -n "$1p"; }
field () { printf '%s\n' "$2" | sed -n "s/.*\"$1\":\"\\([^\"]*\\)\".*/\\1/p"; }

printf '\nsmoke test (a sanity check, not the grader)\n\n'

check 'ping answers with the schema'        "$(field schema "$(line 1)")" 'arbiter/1'
check 'a clean bundle scores AC'            "$(field verdict "$(line 2)")" 'AC'
check 'a broken submission scores CE'       "$(field verdict "$(line 3)")" 'CE'
check 'a runaway loop scores TLE'           "$(field verdict "$(line 4)")" 'TLE'
check 'a clean session replays OK'          "$(field status "$(line 5)")" 'OK'
check 'a clean session audits OK'           "$(field status "$(line 6)")" 'OK'
check 'an unknown op is refused'            "$(field code "$(line 7)")" 'E_OP'
check 'the process survives a failure'      "$(field schema "$(line 8)")" 'arbiter/1'
check 'quit exits zero'                     "$STATUS" '0'

# The artifacts have to be on disk, not just described in the response.
for artifact in report.json trace.json; do
  if [ -f "$PASS_BUNDLE/out/$artifact" ]; then
    printf '  ok    out/%s was written\n' "$artifact"
    passed=$((passed + 1))
  else
    printf '  FAIL  out/%s was not written\n' "$artifact"
    failed=$((failed + 1))
  fi
done

printf '\n%d passed, %d failed\n' "$passed" "$failed"
[ "$failed" -eq 0 ]
