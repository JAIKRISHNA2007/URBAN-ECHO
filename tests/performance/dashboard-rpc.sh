#!/usr/bin/env bash
# Run after dashboard-volume.sql in the isolated, socket-only fixture cluster.
set -euo pipefail
[[ "${PGHOST:-}" == /* && "${PGDATABASE:-}" == civic_volume_fixture ]]
[[ "$(psql -XAtqc "select current_role='service_role' and inet_server_addr() is null")" == t ]]
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
for action in admin_issues admin_analytics; do
  if [[ "$action" == admin_issues ]]; then
    rpc=civic_report_action
    payload='{"limit":20}'
    check="jsonb_array_length(x->'data'->'items')=20"
  else
    rpc=civic_operations
    payload='{"from":"2020-01-01","to":"2040-01-01"}'
    check="(x->'data'->>'total')::int=8000"
  fi
  # Make any unexpected business response a SQL error, including missing data.
  echo "select 1/coalesce(($check)::int,0) from (select public.$rpc('61000000-0000-4000-8000-000000000001','$action',gen_random_uuid(),'$payload',null) as x) q;" > "$temp/query"
  pgbench -n -c 4 -j 4 -t 50 -l --log-prefix="$temp/$action" -f "$temp/query"
  awk '{print $3}' "$temp/$action".* | sort -n | awk -v name="$action" 'NR==100 {p50=$1} NR==190 {p95=$1} END {if(NR!=200)exit 1; print name,"p50",p50/1000,"ms p95",p95/1000,"ms"}'
done
