# Sourced only after the pinned four-migration, RPC, TLS and Stage 4 binary baseline.
ops=20261202090000_civic_operations
eng=20261202090100_civic_engagement
printf '%s  %s\n' 48f03810fa0236c46a0b19e70771a86553fe5ccfbcbef878d1265dcd2fc160c9 "supabase/migrations/$ops.sql" \
  e2c22be228f30bc4273e7d99d7c84ec0790186e501d008504ff5a0c93125bd7d "supabase/migrations/$eng.sql" | sha256sum --check --status || fail 'new migration source mismatch'
test "$(db -c "select to_regprocedure('public.civic_operations(uuid,text,uuid,jsonb,text,jsonb)') is null and to_regprocedure('public.civic_engagement(uuid,text,uuid,jsonb,text)') is null and to_regclass('public.reward_ledger') is null and to_regclass('public.push_subscriptions') is null and to_regclass('public.notification_outbox') is null")" = t || fail 'unexpected release objects'
"$cli" db push --remote="$CIVIC_DB_URL" --dry-run >"$temp/dry" 2>&1 || fail 'migration dry run failed'
pending=$(grep -oE '[0-9]{14}_[a-zA-Z0-9_]+\.sql' "$temp/dry" | awk '!seen[$0]++')
test "$pending" = "$(printf '%s.sql\n' "$ops" "$eng")" || fail 'migration plan mismatch'
"$cli" db push --remote="$CIVIC_DB_URL" --yes >"$temp/migration" 2>&1 || fail 'migration failed; inspect history before recovery'
after=$(history)
test "$(head -4 <<<"$after")" = "$recorded" || fail 'prior migration history drift'
test "$(tail -n +5 <<<"$after" | cut -d' ' -f1,2)" = "$(printf '%s\n' '20261202090000 civic_operations' '20261202090100 civic_engagement')" || fail 'new migration history mismatch'
test "$(db -c "select count(*)=3 and bool_and(relrowsecurity) from pg_class where relnamespace='public'::regnamespace and relname in ('reward_ledger','push_subscriptions','notification_outbox')")" = t || fail 'RLS verification failed'
test "$(db -c "select bool_and(has_function_privilege('service_role',sig,'execute') and not has_function_privilege('authenticated',sig,'execute') and not has_function_privilege('anon',sig,'execute')) from unnest(array['public.civic_operations(uuid,text,uuid,jsonb,text,jsonb)','public.civic_engagement(uuid,text,uuid,jsonb,text)','public.civic_claim_push()','public.civic_finish_push(uuid,integer,text)']) sig")" = t || fail 'service RPC verification failed'
pass 'migration versions, RLS and role grants verified'
