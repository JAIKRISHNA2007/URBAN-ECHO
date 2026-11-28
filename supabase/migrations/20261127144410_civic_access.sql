create schema civic_private;
revoke all on schema civic_private from public, anon, authenticated, service_role;

-- This role can only read the columns needed by the notification policy.
do $$
begin
  -- Database resets can recreate schemas while retaining PostgreSQL roles.
  if not exists (select 1 from pg_roles where rolname = 'civic_notification_reader') then
    create role civic_notification_reader nologin noinherit;
  elsif exists (
    select 1 from pg_roles
    where rolname = 'civic_notification_reader'
      and (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication)
  ) then
    raise exception 'Existing notification reader role has unexpected privileges';
  end if;
end;
$$;
grant civic_notification_reader to postgres with inherit false, set true;
grant usage on schema public to civic_notification_reader;
grant select (village_id, user_id, active) on public.memberships to civic_notification_reader;
grant select (id, active) on public.villages to civic_notification_reader;

-- Only the policy can reach this helper. It derives the identity in caller
-- context from auth.uid(), so the helper owner needs no access to Auth.
create function civic_private.has_active_membership(viewer_id uuid, target_village_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    join public.villages v on v.id = m.village_id
    where m.user_id = viewer_id
      and m.village_id = target_village_id
      and m.active and v.active
  );
$$;

revoke all on function civic_private.has_active_membership(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function civic_private.has_active_membership(uuid, uuid) to authenticated;

grant usage, create on schema civic_private to civic_notification_reader;
alter function civic_private.has_active_membership(uuid, uuid) owner to civic_notification_reader;
revoke create on schema civic_private from civic_notification_reader;

create function civic_private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := statement_timestamp();
  return new;
end;
$$;

-- Candidate links are checked at creation. A historical candidate can retain the
-- original target report ID after a subsequent staff-approved report move.
create function civic_private.check_duplicate_candidate()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  source_report public.reports%rowtype;
  target_report public.reports%rowtype;
  reviewer_role public.member_role;
begin
  if tg_op = 'INSERT' then
    perform 1 from public.reports
    where id in (new.report_id, new.candidate_report_id)
    order by id for share;

    select * into source_report from public.reports where id = new.report_id;
    select * into target_report from public.reports where id = new.candidate_report_id;

    if source_report.id is null or target_report.id is null
      or source_report.village_id <> target_report.village_id
      or target_report.issue_id <> new.candidate_issue_id
      or source_report.issue_id = new.candidate_issue_id then
      raise exception using errcode = '23514', message = 'Candidate reports must link distinct issues within one village';
    end if;
  end if;

  if new.decided_by is not null then
    select m.role into reviewer_role
    from public.memberships m
    join public.reports r on r.village_id = m.village_id
    where r.id = new.report_id and m.user_id = new.decided_by and m.active
    for share of m;

    if reviewer_role is null or reviewer_role not in ('staff', 'admin') then
      raise exception using errcode = '23514', message = 'Candidate reviewer must be active same-village staff';
    end if;
  end if;

  return new;
end;
$$;

create trigger check_duplicate_candidate
before insert or update of decision, decided_by on public.duplicate_candidates
for each row execute function civic_private.check_duplicate_candidate();

revoke all on function civic_private.set_updated_at() from public, anon, authenticated, service_role;
revoke all on function civic_private.check_duplicate_candidate() from public, anon, authenticated, service_role;

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'villages', 'profiles', 'memberships', 'service_teams', 'routing_rules',
    'issues', 'reports', 'resolutions', 'media', 'ai_results', 'duplicate_candidates',
    'ai_jobs', 'issue_events', 'votes', 'feedback', 'escalations', 'notifications',
    'audit_log', 'request_receipts'
  ] loop
    execute format('grant select, insert on table public.%I to service_role', table_name);
  end loop;

  foreach table_name in array array[
    'villages', 'profiles', 'memberships', 'service_teams', 'routing_rules',
    'issues', 'reports', 'media', 'ai_results', 'duplicate_candidates',
    'ai_jobs', 'feedback', 'escalations', 'notifications'
  ] loop
    execute format(
      'create trigger set_updated_at before update on public.%I for each row execute function civic_private.set_updated_at()',
      table_name
    );
  end loop;
end;
$$;

-- Explicit write grants preserve references, tenant links and append-only records.
grant update (name_en, name_ta, active, center_lat, center_lng, enrollment_code_hash, boundary)
  on public.villages to service_role;
grant update (display_name, preferred_language) on public.profiles to service_role;
grant update (role, active) on public.memberships to service_role;
grant update (name_en, name_ta, active) on public.service_teams to service_role;
grant update (team_id, acknowledgement_hours, resolution_hours, escalation_role)
  on public.routing_rules to service_role;
grant update (
  category, title, public_summary, public_visible, status, location, landmark,
  assigned_team_id, assigned_user_id, suggested_priority, official_priority,
  priority_score, suggested_severity, verified_severity, acknowledged_at, ack_due_at,
  resolution_due_at, resolved_at, merged_into_issue_id, version
) on public.issues to service_role;
grant update (issue_id, ai_status) on public.reports to service_role;
grant update (report_id, resolution_id, sha256, state) on public.media to service_role;
grant update (
  category_suggestion, severity_suggestion, model_id, embedding_model_id, prompt_version,
  explanation, review_flags, text_vector, image_vector, processed_at, latency_ms, error_code
) on public.ai_results to service_role;
grant update (distance_m, text_similarity, image_similarity, score, algorithm_version, decision, decided_by, decided_at)
  on public.duplicate_candidates to service_role;
grant update (state, attempts, next_run_at, lease_until, claim_token, last_error_code)
  on public.ai_jobs to service_role;
grant update (review_state, reviewed_by) on public.feedback to service_role;
grant update (state) on public.escalations to service_role;
grant update (read_at) on public.notifications to service_role;
grant delete on public.votes, public.duplicate_candidates to service_role;

create policy notification_reader_memberships on public.memberships
for select to civic_notification_reader using (active);

create policy notification_reader_villages on public.villages
for select to civic_notification_reader using (active);

grant select on public.notifications to authenticated;
create policy notifications_select_own_active_village on public.notifications
for select to authenticated
using (
  user_id = (select auth.uid())
  and civic_private.has_active_membership((select auth.uid()), village_id)
);

alter publication supabase_realtime add table public.notifications;

-- Hosted Postgres does not own storage.objects. Private Storage denies client
-- object operations by default when RLS is enabled and there are no permissive
-- policies. Fail closed if the project already has policies to review.
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'storage.objects'::pg_catalog.regclass and relrowsecurity
  ) or exists (
    select 1 from pg_catalog.pg_policies
    where schemaname = 'storage' and tablename = 'objects' and permissive = 'PERMISSIVE'
  ) then
    raise exception 'issue-media requires Storage RLS and no permissive object policies at deployment';
  end if;
end;
$$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('issue-media', 'issue-media', false, 5242880, array['image/jpeg', 'image/png', 'image/webp']);
