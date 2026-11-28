-- Internal quota state is separate from request receipts and contains no codes or PII.
create table civic_private.auth_write_limits (
  actor_id uuid not null references auth.users (id) on delete cascade,
  action text not null,
  window_start timestamptz not null,
  attempts integer not null check (attempts > 0),
  primary key (actor_id, action)
);
alter table civic_private.auth_write_limits enable row level security;
revoke all on table civic_private.auth_write_limits from public, anon, authenticated, service_role;
grant usage on schema civic_private to service_role;
grant select, insert, update on civic_private.auth_write_limits to service_role;
create unique index villages_enrollment_digest
  on public.villages (enrollment_code_hash)
  where enrollment_code_hash ~ '^hmac-sha256:[0-9a-f]{64}$';

create function civic_private.auth_me(actor uuid)
returns jsonb language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'user_id', actor, 'display_name', coalesce(p.display_name, ''),
    'language', coalesce(p.preferred_language, 'en'), 'role', m.role,
    'village_id', m.village_id,
    'village_name', case when p.preferred_language = 'ta' then m.name_ta else m.name_en end
  )
  from (select actor as user_id) a
  left join public.profiles p on p.user_id = a.user_id
  left join lateral (
    select m.role, m.village_id, v.name_en, v.name_ta
    from public.memberships m join public.villages v on v.id = m.village_id
    where m.user_id = a.user_id and m.active and v.active
  ) m on true;
$$;

revoke all on function civic_private.auth_me(uuid) from public, anon, authenticated, service_role;
grant execute on function civic_private.auth_me(uuid) to service_role;

-- This RPC is SECURITY INVOKER and service-only. The Edge API supplies actor_id
-- from verified Auth. Tenant and privilege checks happen again in the transaction.
create function public.civic_auth_action(
  actor_id uuid, action_name text, operation_id uuid, input jsonb, payload_hash text default null
)
returns jsonb language plpgsql set search_path = ''
as $$
declare
  actor alias for actor_id;
  operation alias for action_name;
  village uuid;
  actor_role public.member_role;
  target public.memberships%rowtype;
  next_role public.member_role;
  next_active boolean;
  requested_name text := input->>'display_name';
  requested_language text := input->>'language';
  enrollment_digest text := input->>'enrollment_digest';
  receipt public.request_receipts%rowtype;
  response_data jsonb;
  attempts integer;
  clock_time timestamptz := statement_timestamp();
begin
  if actor is null or operation_id is null or operation is null or
    operation not in ('me', 'join_village', 'profile_update', 'admin_staff_list', 'admin_membership_set')
  then
    return jsonb_build_object('error', 'invalid_request');
  end if;

  if operation = 'me' then
    return jsonb_build_object('data', civic_private.auth_me(actor));
  end if;

  -- Serialize retries and concurrent joins for the same account. Village locks
  -- serialize membership changes and protect the last-admin invariant.
  if operation <> 'admin_staff_list' then
    perform pg_advisory_xact_lock(hashtextextended(actor::text, 0));
  end if;

  select m.village_id into village
  from public.memberships m join public.villages v on v.id = m.village_id
  where m.user_id = actor and m.active and v.active;

  if village is null and operation = 'join_village' then
    -- A deactivated member cannot self-reactivate or move to another village.
    if exists (select 1 from public.memberships m where m.user_id = actor) then
      return jsonb_build_object('error', 'forbidden');
    end if;
  elsif village is null then
    return jsonb_build_object('error', 'forbidden');
  else
    perform 1 from public.villages v where v.id = village and v.active
    for share;
    if not found then return jsonb_build_object('error', 'forbidden'); end if;
    if operation = 'admin_membership_set' then
      -- Use a distinct village advisory lock before any membership row locks.
      perform pg_advisory_xact_lock(hashtextextended(village::text, 1));
    end if;
    select m.role into actor_role from public.memberships m
    where m.user_id = actor and m.village_id = village and m.active
    for share;
    if not found or (operation in ('admin_staff_list', 'admin_membership_set') and actor_role <> 'admin') then
      return jsonb_build_object('error', 'forbidden');
    end if;
  end if;

  if operation = 'admin_staff_list' then
    return jsonb_build_object('data', jsonb_build_object(
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'user_id', m.user_id, 'role', m.role, 'active', m.active,
          'display_name', coalesce(p.display_name, '')
        ) order by m.user_id)
        from public.memberships m left join public.profiles p on p.user_id = m.user_id
        where m.village_id = village
      ), '[]'::jsonb),
      'teams', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', t.id, 'name_en', t.name_en, 'name_ta', t.name_ta, 'active', t.active
        ) order by t.id)
        from public.service_teams t where t.village_id = village
      ), '[]'::jsonb)
    ));
  end if;

  if payload_hash is null or payload_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('error', 'invalid_request');
  end if;

  select r.* into receipt from public.request_receipts r
  where r.actor_id = actor and r.action = operation and r.request_id = operation_id;
  if found then
    if village is null or (receipt.response->>'village_id')::uuid is distinct from village then
      return jsonb_build_object('error', 'forbidden');
    end if;
    if receipt.request_hash <> payload_hash then
      return jsonb_build_object('error', 'request_conflict');
    end if;
    return jsonb_build_object('data', receipt.response->'data');
  end if;

  if operation = 'join_village' and village is not null then
    return jsonb_build_object('error', 'request_conflict');
  end if;

  -- Count failed code guesses too. A handled failure returns normally so
  -- the quota update commits even when enrollment is denied.
  insert into civic_private.auth_write_limits as l (actor_id, action, window_start, attempts)
  values (actor, operation, clock_time, 1)
  on conflict on constraint auth_write_limits_pkey do update set
    window_start = case when l.window_start <= clock_time - interval '15 minutes' then clock_time else l.window_start end,
    attempts = case when l.window_start <= clock_time - interval '15 minutes' then 1 else least(l.attempts + 1, 61) end
  returning l.attempts into attempts;

  if attempts > (case when operation = 'join_village' then 5 else 60 end) then
    return jsonb_build_object('error', 'rate_limited');
  end if;

  if (requested_name is not null and (requested_name <> btrim(requested_name) or char_length(requested_name) not between 1 and 100))
    or (requested_language is not null and requested_language not in ('en', 'ta')) then
    return jsonb_build_object('error', 'invalid_request');
  end if;

  if operation = 'join_village' then
    if requested_name is null or requested_language is null or enrollment_digest is null
      or enrollment_digest !~ '^hmac-sha256:[0-9a-f]{64}$' then
      return jsonb_build_object('error', 'invalid_request');
    end if;

    select v.id into village from public.villages v
    where v.active and v.enrollment_code_hash ~ '^hmac-sha256:[0-9a-f]{64}$'
      and v.enrollment_code_hash = enrollment_digest
    for share;
    if not found then return jsonb_build_object('error', 'forbidden'); end if;

    insert into public.memberships (village_id, user_id, role, active)
    values (village, actor, 'resident', true);
  elsif operation = 'admin_membership_set' then
    next_role := (input->>'role')::public.member_role;
    next_active := (input->>'active')::boolean;
    if next_role is null or next_active is null then
      return jsonb_build_object('error', 'invalid_request');
    end if;

    select m.* into target from public.memberships m
    where m.village_id = village and m.user_id = (input->>'user_id')::uuid
    for update;
    if not found then return jsonb_build_object('error', 'not_found'); end if;

    if target.active and target.role = 'admin' and (not next_active or next_role <> 'admin')
      and not exists (
        select 1 from public.memberships m
        where m.village_id = village and m.user_id <> target.user_id and m.active and m.role = 'admin'
      ) then
      return jsonb_build_object('error', 'last_admin');
    end if;

    begin
      update public.memberships m set role = next_role, active = next_active
      where m.village_id = village and m.user_id = target.user_id;
    exception when unique_violation then
      return jsonb_build_object('error', 'request_conflict');
    end;

    response_data := jsonb_build_object('user_id', target.user_id, 'role', next_role, 'active', next_active);
  end if;

  if operation in ('join_village', 'profile_update') then
    if requested_name is not null or requested_language is not null then
      -- Pre-provisioned memberships may have no profile yet.
      insert into public.profiles as p (user_id, display_name, preferred_language)
      values (actor, coalesce(requested_name, 'Resident'), coalesce(requested_language, 'en'))
      on conflict on constraint profiles_pkey do update set
        display_name = coalesce(requested_name, p.display_name),
        preferred_language = coalesce(requested_language, p.preferred_language);
    end if;
    response_data := civic_private.auth_me(actor);
  end if;

  insert into public.audit_log (village_id, actor_id, action, entity_id, request_id, safe_metadata)
  values (village, actor, operation, coalesce(target.user_id, actor), operation_id,
    case when operation = 'admin_membership_set'
      then jsonb_build_object('previous_role', target.role, 'previous_active', target.active, 'role', next_role, 'active', next_active)
      else '{}'::jsonb end);

  insert into public.request_receipts (actor_id, action, request_id, request_hash, response)
  values (actor, operation, operation_id, payload_hash, jsonb_build_object('village_id', village, 'data', response_data));

  return jsonb_build_object('data', response_data);
end;
$$;

revoke all on function public.civic_auth_action(uuid, text, uuid, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.civic_auth_action(uuid, text, uuid, jsonb, text)
  to service_role;
