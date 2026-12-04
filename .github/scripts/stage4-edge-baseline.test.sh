#!/usr/bin/env bash
# Exercise the same release-baseline guards the protected workflow sources.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
git archive e7d8b9bb0c6a1678001bc070dd208302fbceeb25 supabase/migrations | tar -x -C "$scratch"
cd "$scratch"
sed -n '/^expected_history() {/,/^cli=/p' "$root/.github/scripts/stage4-production-preflight.sh" | sed '$d' > guards
files=(supabase/migrations/*.sql)
history() { printf '%s\n' "$fixture"; }
db() { case "$2" in *relrowsecurity*) echo 19;; *has_function_privilege*) echo "$rpc";; *) return 1;; esac; }
fail() { exit 1; }
pass() { :; }
prior=$(for file in "${files[@]:0:3}"; do base=${file##*/}; name=${base#*_}; read -r hash _ < <(sha256sum "$file"); echo "${base%%_*} ${name%.sql} $hash"; done)
four="$prior"$'\n20261130052954 civic_reports 365d98c20a7e360b7f02121b30df29e911d725dcb71296dd252112c69580ed2a'
check() (source ./guards edge-recovery)
rpc=t
fixture=$four
check
for fixture in "$prior" "${four%a}0" "$four"$'\nextra'; do
  if check; then exit 1; fi
done
fixture=$four
rpc=f
if check; then exit 1; fi
echo 'PASS exact four-entry history and negative digest, count and RPC privilege checks'
