#!/usr/bin/env bash
# Sourced from the reviewed workflow checkout. Runs only production reads.
fail() { printf '::error::Stage 4 preflight: %s\n' "$1" >&2; exit 1; }
pass() { printf 'PASS: %s\n' "$1"; }

[[ "$PROJECT" == ryhkgewtloifyohswxhk ]] || fail 'unexpected project reference'
expected_release=e7d8b9bb0c6a1678001bc070dd208302fbceeb25
if [[ "${1:-pending}" == consolidated ]]; then expected_release=f990e039da89c6a6dfdacc0cb8888e990325b410; fi
[[ "$(git rev-parse HEAD)" == "$expected_release" ]] || fail 'release SHA mismatch'
test -n "${SUPABASE_ACCESS_TOKEN:-}" || fail 'SUPABASE_ACCESS_TOKEN is unavailable'
test -n "${CIVIC_DB_URL:-}" || fail 'CIVIC_DB_URL is unavailable'
pass 'both environment credentials are present'

# Only the approved pooler hostname may be written to a private scratch file.
ca_source=.deployment-control/.github/certs/ryhkgewtloifyohswxhk-ca.crt
test -s "$ca_source" || fail 'reviewed Supabase project CA is missing'
install -m 600 "$ca_source" "$temp/project-ca.crt"
node - "$temp" >"$temp/host" <<'JS'
const die = (message) => {
  console.error('::error::Stage 4 preflight: ' + message);
  process.exit(1);
};
const value = process.env.CIVIC_DB_URL;
if (!value) die('CIVIC_DB_URL is unavailable to the URI validator');
if (/^\s*(?:export\s+)?CIVIC_DB_URL\s*=/.test(value))
  die('save the URI alone without a variable assignment');
if (/^\s*["'`]|["'`]\s*$/.test(value))
  die('save the URI without surrounding quotes or backticks');
if (/\p{Cf}/u.test(value)) die('URI contains an invisible Unicode formatting character');
if (/[\p{Cc}\p{Z}]/u.test(value)) die('URI contains whitespace or a control character');
if (!value.startsWith('postgresql://')) die('URI must start with postgresql://');
let u;
try { u = new URL(value); }
catch { die('URI parse failed; check host and port syntax and password escaping'); }
if (u.protocol !== 'postgresql:') die('expected postgresql URI scheme');
if (!/^[a-z0-9.-]+\.pooler\.supabase\.com$/.test(u.hostname)) die('expected Supabase pooler hostname');
if (u.port !== '5432') die('expected Session pooler port 5432');
if (u.username !== 'postgres.' + process.env.PROJECT || u.pathname !== '/postgres')
  die('pooler user or database does not match approved project');
if (!u.password || u.hash) die('missing encoded password or unexpected URI fragment');
try { decodeURIComponent(u.password); } catch { die('invalid password percent-encoding'); }
if (u.searchParams.get('sslmode') !== 'verify-full') die('sslmode must be verify-full');
if (u.searchParams.get('sslrootcert') !== '/etc/ssl/certs/ca-certificates.crt')
  die('sslrootcert must reference the runner CA bundle');
if ([...u.searchParams].length !== 2) die('unexpected or duplicate URI parameters');
const fs = require('node:fs');
const { X509Certificate } = require('node:crypto');
const caPath = process.argv[2] + '/project-ca.crt';
try {
  const cert = new X509Certificate(fs.readFileSync(caPath));
  if (!cert.ca || Date.now() < Date.parse(cert.validFrom) || Date.now() >= Date.parse(cert.validTo))
    die('project CA is invalid or outside its validity period');
} catch { die('project CA cannot be parsed'); }
// Preserve the original encoded credentials. Replace only the validated query.
const query = new URLSearchParams({sslmode: 'verify-full', sslrootcert: caPath});
fs.writeFileSync(process.argv[2] + '/db-uri', value.slice(0, value.indexOf('?')) + '?' + query, {mode: 0o600});
console.log(u.hostname);
JS
CIVIC_DB_URL=$(<"$temp/db-uri")
export CIVIC_DB_URL
rm -- "$temp/db-uri"
pass 'pooler URI uses verify-full and the reviewed project CA'
read -r pooler < "$temp/host"
getent ahosts "$pooler" >"$temp/dns" 2>&1 || fail 'pooler DNS lookup failed'
pass 'pooler DNS lookup'
command -v psql >/dev/null || fail 'PostgreSQL client is unavailable'
db() {
  # The validated URI requires verify-full. Disable GSS encryption so this
  # connection must use TLS, and send the pooler hostname through SNI.
  LC_ALL=C PGGSSENCMODE=disable PGSSLSNI=1 PGCONNECT_TIMEOUT=8 \
    psql --dbname="$CIVIC_DB_URL" -XAtqw -v ON_ERROR_STOP=1 \
    -c 'begin read only' "$@" -c 'rollback' 2>"$temp/db.err"
}
if ! db -c 'select 1' >"$temp/connect"; then
  # Never emit raw client output. It may contain connection details.
  if grep -Eiq 'certificate.*(does not match|hostname mismatch)' "$temp/db.err"; then
    fail 'pooler TLS certificate hostname mismatch'
  elif grep -Eiq 'certificate verify failed|root certificate|unable to get.*issuer|self.signed certificate' "$temp/db.err"; then
    fail 'pooler TLS certificate trust verification failed'
  elif grep -Eiq 'password authentication failed|authentication failed|no password supplied' "$temp/db.err"; then
    fail 'pooler database authentication failed'
  elif grep -Eiq 'tenant or user not found|unsupported startup parameter' "$temp/db.err"; then
    fail 'pooler rejected database routing or startup parameters'
  elif grep -Eiq 'timeout expired|timed out|connection refused|network is unreachable|no route to host' "$temp/db.err"; then
    fail 'pooler TCP connection timed out or was refused or unreachable'
  elif grep -Eiq 'SSL error|SSL connection|SSL negotiation|does not support SSL|TLS alert|TLS handshake' "$temp/db.err"; then
    fail 'pooler TLS negotiation failed'
  fi
  fail 'PostgreSQL connection or read-only connectivity query failed'
fi
test "$(cat "$temp/connect")" = 1 || fail 'unexpected database connectivity probe result'
pass 'database connected with verified TLS certificate and hostname, authenticated login and read-only query'
history() {
  db -c "select version || ' ' || name || ' ' || encode(sha256(convert_to(array_to_string(statements,chr(10)),'UTF8')),'hex') from supabase_migrations.schema_migrations order by version"
}
expected_history() {
  for file in "$@"; do
    base=${file##*/}
    version=${base%%_*}
    name=${base#*_}
    read -r hash _ < <(sha256sum "$file")
    printf '%s %s %s\n' "$version" "${name%.sql}" "$hash"
  done
}
migrations=(supabase/migrations/*.sql)
expected_count=4
if [[ "${1:-pending}" == consolidated ]]; then expected_count=6; fi
test "${#migrations[@]}" = "$expected_count" || fail 'unexpected local migration count'
test "${migrations[3]}" = supabase/migrations/20261130052954_civic_reports.sql || fail 'unexpected Stage 4 migration filename'
printf '%s  %s\n' 32c7eaa2a98dfa10f50c8a1bf85c902bce2ec876fcb6c8da48cc051bd04d47bd "${migrations[3]}" | sha256sum --check --status || fail 'Stage 4 source checksum mismatch'
recorded=$(history) || fail 'cannot read hosted migration checksums'
expected=$(expected_history "${migrations[@]:0:3}")
case "${1:-pending}" in
  pending) ;;
  edge-recovery|consolidated)
    # Digest of the CLI-split SQL statements recorded by the successful production migration.
    expected+=$'\n20261130052954 civic_reports 365d98c20a7e360b7f02121b30df29e911d725dcb71296dd252112c69580ed2a'
    ;;
  *) fail 'unknown baseline mode' ;;
esac
test "$recorded" = "$expected" || fail 'hosted migration baseline or checksum mismatch'
test "$(db -c "select count(*) from pg_class where relnamespace='public'::regnamespace and relkind='r' and relrowsecurity")" = 19 || fail 'hosted RLS baseline check failed'
sig='public.civic_report_action(uuid,text,uuid,jsonb,text,jsonb,boolean)'
if [[ "${1:-pending}" != pending ]]; then
  test "$(db -c "select has_function_privilege('service_role','$sig','execute') and not has_function_privilege('anon','$sig','execute') and not has_function_privilege('authenticated','$sig','execute')")" = t || fail 'Stage 4 RPC permissions mismatch'
  pass 'exact four-migration baseline, RLS and Stage 4 RPC permissions'
else
  test "$(db -c "select to_regprocedure('$sig') is null")" = t || fail 'Stage 4 RPC already exists or check failed'
  test "$(db -c "select has_schema_privilege(current_user,'public','create') and has_schema_privilege(current_user,'civic_private','create')")" = t || fail 'database role lacks schema CREATE privileges'
  pass 'migration checksums, pending release, RLS baseline and database privileges'
fi

cli=./node_modules/.bin/supabase
test "$("$cli" --version 2>"$temp/cli.err")" = 3.4.0 || fail 'expected Supabase CLI 3.4.0'
docker info >"$temp/docker" 2>&1 || fail 'Docker is unavailable'
cli_read() {
  local label=$1
  shift
  local rc
  "$cli" "$@" >"$temp/$label" 2>"$temp/$label.err" && return 0
  rc=$?
  # Classify both private streams. Never echo a provider message or command argument.
  local -a streams=("$temp/$label" "$temp/$label.err")
  local category=unclassified
  if grep -Eiq '(status |HTTP |\()401\b|AccessTokenRequiredError|unauthorized' "${streams[@]}"; then
    category=authentication
  elif grep -Eiq '(status |HTTP |\()403\b|forbidden|missing_permissions' "${streams[@]}"; then
    category=permission
  elif grep -Eiq '(status |HTTP |\()404\b' "${streams[@]}"; then
    category=resource_not_found
  elif grep -Eiq '(status |HTTP |\()429\b|Too Many Requests' "${streams[@]}"; then
    category=rate_limited
  elif grep -Eiq '(status |HTTP |\()5[0-9]{2}\b' "${streams[@]}"; then
    category=upstream_service
  elif grep -Eiq 'unexpected list functions status 200:|expected function array shape|failed to list functions: SyntaxError' "${streams[@]}"; then
    category=response_format
  elif grep -Eiq 'certificate verify|certificate has expired|x509:|CERTIFICATE_VERIFY_FAILED' "${streams[@]}"; then
    category=tls
  elif grep -Eiq 'ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|timed out|fetch failed|FunctionsListNetworkError' "${streams[@]}"; then
    category=network
  elif grep -Eiq 'MissingOption|UnknownSubcommand|InvalidValue|CliConfigParseError|unknown flag' "${streams[@]}"; then
    category=cli_configuration
  fi
  fail "$label CLI read failed (category=$category exit=$rc)"
}
cli_read functions functions list --remote="$PROJECT" --output json
api_mode=baseline
if [[ "${1:-pending}" == consolidated ]]; then api_mode=stage4-live; fi
node .deployment-control/.github/scripts/check-api.mjs "$temp/functions" "$api_mode" || fail 'api metadata validation failed'
cli_read secrets secrets list --remote="$PROJECT"
if grep -Eq 'AI_ENABLED|CIVIC_LOCAL_MEDIA_DIAGNOSTICS' "$temp/secrets"; then
  fail 'AI or diagnostics secret is present'
fi
cli_read history migration list --remote="$CIVIC_DB_URL"
pass 'CLI authentication, project read permissions, api baseline and migration connectivity'
