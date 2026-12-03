#!/usr/bin/env bash
set -euo pipefail
umask 077

[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
[[ "${GITHUB_REPOSITORY:-}" == JAIKRISHNA2007/URBAN-ECHO && "${GITHUB_REF:-}" == refs/heads/feature/backend ]]
[[ "${RUNNER_TEMP:-}" == /* && -d "$RUNNER_TEMP" ]]
scratch="$RUNNER_TEMP/stage4-storage-integration"
export SUPABASE_HOME="$scratch/cli"
unset SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD SUPABASE_PROJECT_ID
cli=(./node_modules/.bin/supabase)

image_versions() {
  local name image
  while IFS='|' read -r name image; do
    case "$name" in
      supabase_edge_runtime_urban-echo-local|supabase_storage_urban-echo-local)
        printf '%s: %s ' "$name" "$image"
        docker image inspect --format '{{json .RepoDigests}}' "$image" 2>/dev/null || echo '(digest unavailable)'
        ;;
    esac
  done < <(docker ps -a --format '{{.Names}}|{{.Image}}' 2>/dev/null)
}

cleanup() {
  [[ -d "$scratch" ]] || return 0
  local failed=0
  image_versions
  if [[ -s "$scratch/edge.pid" ]]; then
    local pid
    read -r pid < "$scratch/edge.pid"
    if [[ "$pid" =~ ^[0-9]+$ ]]; then kill -TERM -- "-$pid" 2>/dev/null || true; fi
  fi
  if [[ -f "$scratch/stack-started" ]]; then
    timeout 90s "${cli[@]}" stop --project-id urban-echo-local --no-backup > "$scratch/stop.log" 2>&1 || failed=1
  fi
  rm -f -- supabase/functions/api/image-decoder.wasm.br
  rm -rf -- supabase/functions/api/decoder-assets
  rm -rf -- "$scratch"
  if (( failed )); then echo '::error::Local stack cleanup failed. The ephemeral VM will be discarded.'; fi
  return "$failed"
}

case "${1:-}" in
  cleanup) cleanup; exit ;;
  run|staging) ;;
  *) exit 2 ;;
esac

phase=preflight
trap 'code=$?; if (( code )); then echo "::error::Stage 4 runner failed during $phase (exit $code)."; fi; exit "$code"' EXIT
test "$(node --version)" = v22.22.2
command -v psql >/dev/null
command -v openssl >/dev/null
test -z "$(docker ps -aq --filter 'name=^/supabase_.*_urban-echo-local$')"
docker_root=$(docker info --format '{{.DockerRootDir}}')
[[ "$docker_root" == /* ]]
for path in "$GITHUB_WORKSPACE" "$docker_root"; do
  bytes=$(sudo -n df -PB1 -- "$path" | awk 'NR == 2 {print $4}')
  [[ "$bytes" =~ ^[0-9]+$ && "$bytes" -ge 10737418240 ]] || exit 1
done
mkdir "$scratch"
mkdir "$SUPABASE_HOME"
test "$("${cli[@]}" --version 2>"$scratch/version.log")" = 3.4.0

phase=decoder-asset
bash supabase/functions/api/prepare-image-decoder.sh

phase=local-stack-start
touch "$scratch/stack-started"
if timeout 15m "${cli[@]}" start --exclude edge-runtime,studio,postgres-meta > "$scratch/start.log" 2>&1; then
  echo 'PASS local stack startup'
else
  code=$?
  node tests/integration/stack-diagnostic.mjs "$scratch/start.log"
  exit "$code"
fi

phase=local-stack-status
if timeout 60s "${cli[@]}" status --output json > "$scratch/status.json" 2>"$scratch/status.log"; then
  echo 'PASS local stack status'
else
  code=$?
  node tests/integration/stack-diagnostic.mjs "$scratch/status.log" "$scratch/status.json"
  exit "$code"
fi

phase=edge-startup
{
  printf 'CIVIC_AUTH_HMAC_SECRET=%s\n' "$(openssl rand -base64 32)"
  printf '%s\n' 'CIVIC_ALLOWED_ORIGINS=http://127.0.0.1:5173' 'AI_ENABLED=false' 'CIVIC_LOCAL_MEDIA_DIAGNOSTICS=true'
} > "$scratch/edge.env"
setsid "${cli[@]}" functions serve api --env-file "$scratch/edge.env" > "$scratch/edge.log" 2>&1 &
echo "$!" > "$scratch/edge.pid"

phase=storage-matrix
node tests/integration/stage4-storage.mjs "$scratch/status.json" "$1"
