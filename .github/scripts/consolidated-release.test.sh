#!/usr/bin/env bash
# No production access. Test the release gate, including a partial migration failure.
set -euo pipefail
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
root=$(pwd)
cli=fake_cli
CIVIC_DB_URL=fixture
temp=$scratch
recorded=$'1 a digest\n2 b digest\n3 c digest\n4 d digest'
plan=$'20261202090000_civic_operations.sql\n20261202090100_civic_engagement.sql'
history() { printf '%s\n' "$recorded" '20261202090000 civic_operations digest' '20261202090100 civic_engagement digest'; }
db() { echo t; }
fail() { exit 1; }
pass() { :; }
fake_cli() {
  case "${*: -1}" in
    --dry-run) printf '%s\n' "$plan" ;;
    --yes) echo called >>"$scratch/calls"; return "$write_exit" ;;
    *) return 1 ;;
  esac
}
check() (source "$root/.github/scripts/consolidated-migrations.sh")
write_exit=0
check
test "$(wc -l <"$scratch/calls")" = 1
write_exit=1
if check; then exit 1; fi
test "$(wc -l <"$scratch/calls")" = 2
plan=$'20261202090100_civic_engagement.sql\n20261202090000_civic_operations.sql'
if check; then exit 1; fi
test "$(wc -l <"$scratch/calls")" = 2
for mode in stage4-live consolidated-live; do
  if [[ "$mode" == stage4-live ]]; then
    v=5; digest=a1c2f0ce57d7633daaea7f86653c3d12506687d2083240139749b2aa9dd4661d
  else
    v=6; digest=11e028724d5eca53ca258f848c08537378e5cb4349688c2f64db23b1cb45cd03
  fi
  printf '[{"slug":"api","status":"ACTIVE","version":%s,"verify_jwt":true,"ezbr_sha256":"%s"}]' "$v" "$digest" >"$scratch/functions"
  node .github/scripts/check-api.mjs "$scratch/functions" "$mode"
  for wrong_version in "$((v-1))" "$((v+1))"; do
    sed "s/\"version\":$v/\"version\":$wrong_version/" "$scratch/functions" >"$scratch/drift"
    if node .github/scripts/check-api.mjs "$scratch/drift" "$mode" >/dev/null 2>&1; then exit 1; fi
  done
  sed -i 's/"ezbr_sha256":"/"ezbr_sha256":"bad/' "$scratch/functions"
  if node .github/scripts/check-api.mjs "$scratch/functions" "$mode" >/dev/null 2>&1; then exit 1; fi
done
echo 'PASS release order, drift, partial failure and artifact metadata checks'
