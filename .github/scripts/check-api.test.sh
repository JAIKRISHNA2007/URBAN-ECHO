#!/usr/bin/env bash
set -eu
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
source <(sed -n '/^cli_read() {/,/^}/p' .github/scripts/stage4-production-preflight.sh)
fail(){ exit 1; }
cli=fake
fake(){ echo 'CLI update available' >&2; printf '%s' "$fixture"; }
for mode in baseline deployed; do
  v=3; [[ "$mode" == baseline ]] || v=4
  fixture="[{\"slug\":\"api\",\"version\":$v,\"status\":\"ACTIVE\",\"verify_jwt\":true,\"updated_at\":1795848857778}]"
  cli_read functions
  grep -q 'CLI update' "$temp/functions.err"
  node .github/scripts/check-api.mjs "$temp/functions" "$mode"
  for bad in 'not-json' "${fixture/true/false}" "${fixture/ACTIVE/FAILED}" "${fixture/\"version\":$v/\"version\":1}"; do
    printf '%s' "$bad" >"$temp/functions"
    if node .github/scripts/check-api.mjs "$temp/functions" "$mode" >/dev/null 2>&1; then exit 1; fi
  done
done
