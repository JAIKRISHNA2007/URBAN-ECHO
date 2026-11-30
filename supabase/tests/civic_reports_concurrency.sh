#!/usr/bin/env bash
# Run only on a disposable, migrated PostgreSQL database with the fictional seed.
set -euo pipefail
socket=${1:?Pass the local PostgreSQL socket directory}
port=${2:?Pass the PostgreSQL port}
user=${3:?Pass the isolated database fixture administrator}
[[ "$socket" = /* && "$port" =~ ^[0-9]+$ && -S "$socket/.s.PGSQL.$port" ]]
[[ -z "${PGSERVICE:-}" ]]
psql_local=(psql -X -h "$socket" -p "$port" -U "$user" -d postgres -Atq -v ON_ERROR_STOP=1)
resident=75000000-0000-4000-8000-000000000001
staff=75000000-0000-4000-8000-000000000002
village=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa
report_request=75000000-0000-4000-8000-000000000003
review_a=75000000-0000-4000-8000-000000000004
review_b=75000000-0000-4000-8000-000000000005
second_staff=75000000-0000-4000-8000-000000000006
"${psql_local[@]}" <<SQL
begin;
do \$\$
begin
  if not exists (select 1 from public.villages where id='$village' and code='DEMO-A') then
    raise exception 'Fictional fixture database required';
  end if;
end;
\$\$;
insert into auth.users(id) values ('$resident'),('$staff'),('$second_staff');
insert into public.memberships(village_id,user_id,role,active)
values ('$village','$resident','resident',true),('$village','$staff','staff',true),
  ('$village','$second_staff','staff',true);
commit;
SQL

results=$(mktemp -d)
trap 'rm -rf -- "$results"' EXIT
report_call="select public.civic_report_action('$resident','report_create','$report_request',
  '{\"category\":\"roads\",\"description\":\"Concurrent fictional complaint\",
  \"location\":{\"lat\":12.9,\"lng\":80,\"accuracy_m\":10,\"source\":\"gps\",\"landmark\":null},
  \"visibility\":\"anonymous\",\"media_ids\":[],\"user_severity\":3,\"ai_consent\":false,\"source_language\":\"en\"}',repeat('a',64));"
run_pair() {
  : > "$results/first"
  # Emit the first result before committing, so the second session must wait.
  "${psql_local[@]}" -c 'begin; set local role service_role;' -c "$1" \
    -c 'do $$begin perform pg_sleep(3); end;$$;' -c 'commit;' > "$results/first" &
  local first_pid=$!
  for ((poll=0; poll<50; poll++)); do
    [[ -s "$results/first" ]] && break
    sleep 0.05
  done
  if [[ ! -s "$results/first" ]]; then
    wait "$first_pid" || true
    return 1
  fi
  "${psql_local[@]}" -c "set role service_role; $2" > "$results/second" &
  local second_pid=$!
  local failed=0
  wait "$first_pid" || failed=1
  wait "$second_pid" || failed=1
  [[ "$failed" = 0 ]]
}

run_pair "$report_call" "$report_call"
cmp "$results/first" "$results/second"
[[ $("${psql_local[@]}" -c "select count(*) from public.reports where reporter_id='$resident'") = 1 ]]
grep -q '"report_id"' "$results/first"
echo 'PASS: overlapping report retries create exactly one report and replay one response'

issue=$("${psql_local[@]}" -c "select issue_id from public.reports where reporter_id='$resident'")
review_call() {
  local request_id=$1
  local actor=$2
  echo "select public.civic_report_action('$actor','admin_review','$request_id',jsonb_build_object(
    'issue_id','$issue','expected_version',1,'category','roads','public_summary','Fictional review',
    'public_visible',true,'verified_severity',3,'official_priority','medium','reason','Fictional reason'),repeat('b',64));"
}
run_pair "$(review_call "$review_a" "$staff")" "$(review_call "$review_b" "$second_staff")"
cat "$results/first" "$results/second" > "$results/combined"
[[ $(grep -c '"stale_version"' "$results/combined") = 1 ]]
[[ $(grep -c '"version": 2' "$results/combined") = 1 ]]
[[ $("${psql_local[@]}" -c "select count(*) from public.issue_events where issue_id='$issue'") = 2 ]]
echo 'PASS: overlapping versioned staff edits record one review and reject one stale version'

media=$("${psql_local[@]}" -c "set role service_role;
  select public.civic_report_action('$resident','upload_reserve','75000000-0000-4000-8000-000000000007',
    '{\"purpose\":\"report\",\"mime_type\":\"image/png\",\"byte_size\":176}',repeat('c',64))->'data'->>'media_id';")
attachment_call() {
  local request_id=$1
  echo "select public.civic_report_action('$resident','report_create','$request_id',
    jsonb_build_object('category','roads','description','Concurrent evidence fixture',
      'location',jsonb_build_object('lat',12.9,'lng',80,'source','manual'),
      'visibility','anonymous','media_ids',jsonb_build_array('$media'),'ai_consent',false,'source_language','en'),
    repeat('d',64),jsonb_build_object('$media',repeat('e',64)));"
}
attach_first=75000000-0000-4000-8000-000000000008
attach_second=75000000-0000-4000-8000-000000000009
run_pair "$(attachment_call "$attach_first")" "$(attachment_call "$attach_second")"
grep -q '"report_id"' "$results/first"
grep -q '"invalid_media"' "$results/second"
[[ $("${psql_local[@]}" -c "select count(*) from public.media where id='$media' and state='attached' and report_id is not null") = 1 ]]
[[ $("${psql_local[@]}" -c "select count(*) from public.reports where client_request_id in ('$attach_first','$attach_second')") = 1 ]]
[[ $("${psql_local[@]}" -c "select count(*) from public.issues where village_id='$village'") = 2 ]]
[[ $("${psql_local[@]}" -c "select count(*) from public.request_receipts where actor_id='$resident' and request_id in ('$attach_first','$attach_second')") = 1 ]]
echo 'PASS: two requests racing for the same reservation create one attachment and one successful receipt'
