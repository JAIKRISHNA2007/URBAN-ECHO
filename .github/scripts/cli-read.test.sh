#!/usr/bin/env bash
# Exercise the production wrapper with fictional CLI output, without credentials.
set -euo pipefail
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
sed -n '/^cli_read() {/,/^}/p' .github/scripts/stage4-production-preflight.sh >"$temp/wrapper"
source "$temp/wrapper"
cli=fake_cli
fake_cli() {
  printf '%s\n' "$fixture" >&"$stream"
  return "$code"
}
fail() { echo "$1"; exit 1; }
code=7
while IFS='|' read -r category message; do
  for stream in 1 2; do
    fixture="{\"error\":{\"message\":\"$message: private-marker\"}}"
    if output=$(cli_read functions functions list); then exit 1; fi
    test "$output" = "functions CLI read failed (category=$category exit=7)"
  done
done <<'CASES'
authentication|unexpected list functions status 401
permission|unexpected list functions status 403
resource_not_found|unexpected list functions status 404
rate_limited|unexpected list functions status 429
upstream_service|unexpected list functions status 503
response_format|unexpected list functions status 200:
response_format|failed to list functions: response body did not match the expected function array shape
tls|certificate verify failed
network|FunctionsListNetworkError
cli_configuration|CliConfigParseError
unclassified|unexpected condition
CASES
code=0
fixture='[]'
stream=1
test -z "$(cli_read functions functions list)"
test "$(cat "$temp/functions")" = '[]'
echo 'PASS sanitized CLI error categories, private streams and successful stdout'
