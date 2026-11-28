begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(47);

-- Each test run has its own fictional village and passwordless database-only
-- identities. The transaction rolls these fixtures back after testing.
insert into auth.users (id) values
  ('10000000-0000-4000-8000-000000000001'),
  ('10000000-0000-4000-8000-000000000002'),
  ('10000000-0000-4000-8000-000000000003'),
  ('10000000-0000-4000-8000-000000000004'),
  ('10000000-0000-4000-8000-000000000005'),
  ('10000000-0000-4000-8000-000000000006');

insert into public.villages (id, code, name_en, name_ta, center_lat, center_lng, enrollment_code_hash)
values
  ('20000000-0000-4000-8000-000000000001', 'TEST-A', 'Test A', 'சோதனை அ', 12, 80, 'disabled'),
  ('20000000-0000-4000-8000-000000000002', 'TEST-B', 'Test B', 'சோதனை ஆ', 13, 81, 'disabled');

insert into public.memberships (village_id, user_id, role, active)
values
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'resident', true),
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', 'resident', true),
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000003', 'admin', true),
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004', 'resident', false),
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000005', 'resident', true),
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000006', 'staff', true);

insert into public.service_teams (id, village_id, name_en, name_ta)
values ('21000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', 'Test team', 'சோதனை குழு');

insert into public.issues (id, village_id, reference, category, title, location, suggested_priority, priority_score, ack_due_at, resolution_due_at)
values
  ('30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'I-0000000000A1', 'roads', 'Roads', 'SRID=4326;POINT(80 12)', 'low', 24, '2026-11-28 UTC', '2026-12-04 UTC'),
  ('30000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', 'I-0000000000B1', 'roads', 'Roads', 'SRID=4326;POINT(81 13)', 'low', 24, '2026-11-28 UTC', '2026-12-04 UTC'),
  ('30000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000001', 'I-0000000000A2', 'roads', 'Roads', 'SRID=4326;POINT(80 12.01)', 'low', 24, '2026-11-28 UTC', '2026-12-04 UTC');

insert into public.reports (id, village_id, issue_id, reporter_id, reference, client_request_id, category, description, location, location_source, source_language)
values
  ('40000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'R-0000000000A1', '50000000-0000-4000-8000-000000000001', 'roads', 'Demo road report', 'SRID=4326;POINT(80 12)', 'manual', 'en'),
  ('40000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000005', 'R-0000000000B1', '50000000-0000-4000-8000-000000000002', 'roads', 'Demo road report', 'SRID=4326;POINT(81 13)', 'manual', 'en'),
  ('40000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000002', 'R-0000000000A2', '50000000-0000-4000-8000-000000000003', 'roads', 'Demo road report', 'SRID=4326;POINT(80 12.01)', 'manual', 'en');

insert into public.notifications (user_id, village_id, issue_id, kind, message_key)
values
  ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', 'test', 'test.own'),
  ('10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', 'test', 'test.peer'),
  ('10000000-0000-4000-8000-000000000004', '20000000-0000-4000-8000-000000000001', null, 'test', 'test.inactive'),
  ('10000000-0000-4000-8000-000000000005', '20000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000002', 'test', 'test.other_village');

select ok(
  (select count(*) = 19 and bool_and(c.relrowsecurity)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname in (
      'villages', 'profiles', 'memberships', 'service_teams', 'routing_rules',
      'issues', 'reports', 'resolutions', 'media', 'ai_results', 'duplicate_candidates',
      'ai_jobs', 'issue_events', 'votes', 'feedback', 'escalations', 'notifications',
      'audit_log', 'request_receipts'
    )),
  'All 19 P0 domain tables have row-level security'
);
select ok(
  (select not public and file_size_limit = 5242880
    and allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
    from storage.buckets where id = 'issue-media'),
  'The evidence bucket is private and limits types and upload size'
);
select is(
  (select array_agg(tablename::text order by tablename)
    from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'),
  array['notifications'], 'The local publication includes only notifications in public'
);

select throws_ok($$
  insert into public.memberships (village_id, user_id)
  values ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001')
$$, '23505', null, 'A user cannot have two active memberships');

select throws_ok($$
  insert into public.routing_rules (village_id, category, team_id, acknowledgement_hours, resolution_hours)
  values ('20000000-0000-4000-8000-000000000001', 'roads', '21000000-0000-4000-8000-000000000002', 24, 168)
$$, '23503', null, 'Routing cannot use another village team');

select throws_ok($$
  update public.reports set issue_id = '30000000-0000-4000-8000-000000000002'
  where id = '40000000-0000-4000-8000-000000000001'
$$, '23503', null, 'A report cannot move to another village issue');

select throws_ok($$
  update public.issues set priority_score = 101 where id = '30000000-0000-4000-8000-000000000001'
$$, '23514', null, 'Priority is bounded');

select throws_ok($$
  update public.reports set ai_status = 'pending' where id = '40000000-0000-4000-8000-000000000001'
$$, '23514', null, 'A report without AI consent cannot enter AI processing');

select throws_ok($$
  insert into public.reports (issue_id, village_id, reporter_id, reference, client_request_id, category, description, location, location_source, source_language)
  select issue_id, village_id, reporter_id, 'R-0000000000A9', client_request_id, category, description, location, location_source, source_language
  from public.reports where id = '40000000-0000-4000-8000-000000000001'
$$, '23505', null, 'A reporter cannot reuse a report request ID');

select throws_ok($$
  insert into public.duplicate_candidates (report_id, candidate_issue_id, candidate_report_id, distance_m, score, algorithm_version)
  values ('40000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000002',
    '40000000-0000-4000-8000-000000000002', 30, 0.8, 'test')
$$, '23514', null, 'Duplicate candidates cannot cross villages');

select throws_ok($$
  insert into public.duplicate_candidates (report_id, candidate_issue_id, candidate_report_id, distance_m, score, algorithm_version)
  values ('40000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000003',
    '40000000-0000-4000-8000-000000000002', 30, 0.8, 'test')
$$, '23514', null, 'A candidate report must belong to the candidate issue');

set local role service_role;
select lives_ok($$
  insert into public.duplicate_candidates (report_id, candidate_issue_id, candidate_report_id, distance_m, score, algorithm_version)
  values ('40000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000003',
    '40000000-0000-4000-8000-000000000003', 30, 0.8, 'test')
$$, 'Service can record a candidate within the same village');

select throws_ok($$
  update public.duplicate_candidates set decision = 'rejected', decided_at = now(),
    decided_by = '10000000-0000-4000-8000-000000000006'
$$, '23514', null, 'Staff from another village cannot be the recorded reviewer');
select throws_ok($$
  update public.duplicate_candidates set decision = 'rejected', decided_at = now(),
    decided_by = '10000000-0000-4000-8000-000000000001'
$$, '23514', null, 'A resident cannot be the recorded reviewer');
select lives_ok($$
  update public.duplicate_candidates set decision = 'rejected', decided_at = now(),
    decided_by = '10000000-0000-4000-8000-000000000003'
$$, 'The service can record an active same-village admin decision');

select throws_ok($$
  update public.reports set reference = 'R-0000000000FF'
$$, '42501', null, 'The service cannot rewrite an issued report reference');

select throws_ok($$
  delete from public.issue_events
$$, '42501', null, 'The service cannot delete issue history');

select lives_ok($$
  insert into public.votes (issue_id, village_id, user_id)
  values ('30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002')
$$, 'The service can record a same-village vote');
select throws_ok($$
  insert into public.votes (issue_id, village_id, user_id)
  values ('30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002')
$$, '23505', null, 'Each user gets only one vote per issue');

select throws_ok($$
  insert into public.media (id, village_id, uploader_id, storage_path, mime_type, byte_size, purpose, state, sha256)
  values (
    '60000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000001/60000000-0000-4000-8000-000000000001.jpg',
    'image/jpeg', 1024, 'report', 'attached', repeat('a', 64)
  )
$$, '23514', null, 'Attached evidence requires exactly one matching parent');
reset role;

insert into public.resolutions (id, issue_id, village_id, resolved_by, action_summary)
values ('70000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000003', 'Fictional work');
select throws_ok($$
  insert into public.feedback (issue_id, resolution_id, village_id, user_id, decision)
  values ('30000000-0000-4000-8000-000000000003', '70000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'confirmed')
$$, '23503', null, 'Feedback cannot pair a resolution with a different issue');

select throws_ok($$
  insert into public.notifications (user_id, village_id, issue_id, kind, message_key)
  values ('10000000-0000-4000-8000-000000000005', '20000000-0000-4000-8000-000000000002',
    '30000000-0000-4000-8000-000000000001', 'test', 'test.foreign')
$$, '23503', null, 'Notifications cannot contain a cross-village issue link');

insert into public.request_receipts (actor_id, action, request_id, request_hash, response)
values ('10000000-0000-4000-8000-000000000001', 'report_create', '50000000-0000-4000-8000-000000000001', 'fictional-hash', '{}');
select throws_ok($$
  insert into public.request_receipts (actor_id, action, request_id, request_hash, response)
  values ('10000000-0000-4000-8000-000000000001', 'report_create', '50000000-0000-4000-8000-000000000001', 'other-hash', '{}')
$$, '23505', null, 'A mutation can only have one receipt per actor, action and request ID');

insert into public.escalations (issue_id, village_id, kind, deadline_at, recipient_id)
values ('30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001',
  'acknowledgement', '2026-11-28 UTC', '10000000-0000-4000-8000-000000000003');
select throws_ok($$
  insert into public.escalations (issue_id, village_id, kind, deadline_at, recipient_id)
  values ('30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001',
    'acknowledgement', '2026-11-28 UTC', '10000000-0000-4000-8000-000000000003')
$$, '23505', null, 'A second escalation for the same deadline and recipient is rejected');

select ok(
  not has_schema_privilege('civic_notification_reader', 'auth', 'USAGE'),
  'The notification helper owner needs no access to the managed Auth schema'
);
select ok(
  has_function_privilege('authenticated', 'civic_private.has_active_membership(uuid, uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'civic_private.has_active_membership(uuid, uuid)', 'EXECUTE')
  and not has_function_privilege('service_role', 'civic_private.has_active_membership(uuid, uuid)', 'EXECUTE')
  and not has_schema_privilege('authenticated', 'civic_private', 'USAGE'),
  'Only authenticated policy evaluation has execute privileges and the private schema is inaccessible'
);
select ok(
  not pg_has_role('authenticated', 'civic_notification_reader', 'MEMBER'),
  'Authenticated users cannot assume the notification helper owner role'
);
select ok(
  not exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects' and permissive = 'PERMISSIVE'
  ),
  'Storage has no permissive policies that could grant direct object access'
);

set local role service_role;
select lives_ok($$
  insert into storage.objects (bucket_id, name) values
    ('issue-media', '20000000-0000-4000-8000-000000000001/fixture.jpg'),
    ('issue-media', '20000000-0000-4000-8000-000000000002/fixture.jpg')
$$, 'The trusted Storage service role can insert private objects');
reset role;

set local role authenticated;
select is_empty('select id from public.notifications', 'An authenticated role without a JWT subject sees no notifications');
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001';
select results_eq(
  $$select message_key from public.notifications order by message_key$$,
  $$values ('test.own'::text)$$,
  'A resident sees only their own notifications across both villages'
);
select is_empty(
  $$select id from storage.objects where bucket_id = 'issue-media'$$,
  'Residents cannot read evidence objects from their own village or another village'
);
select throws_ok('select * from public.reports', '42501', null, 'Residents cannot directly read reports');
select throws_ok('select * from public.media', '42501', null, 'Residents cannot directly read private evidence metadata');
select throws_ok('update public.memberships set role = ''admin''', '42501', null, 'Residents cannot self-promote');
select throws_ok('update public.notifications set read_at = now()', '42501', null, 'Read state can only be changed via the server');
select throws_ok('select civic_private.has_active_membership(gen_random_uuid(), gen_random_uuid())', '42501', null, 'Membership helper cannot be directly called');
select throws_ok($$
  insert into storage.objects (bucket_id, name) values ('issue-media', 'unsanctioned.jpg')
$$, '42501', null, 'Residents cannot insert evidence directly');

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000004';
select is_empty('select id from public.notifications', 'Inactive membership cannot read its own notification');

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000003';
select throws_ok('select * from public.reports', '42501', null, 'Even a village admin must use the API to read reports');

set local request.jwt.claim.sub = '10000000-0000-4000-8000-000000000005';
select results_eq(
  $$select message_key from public.notifications order by message_key$$,
  $$values ('test.other_village'::text)$$,
  'Village B resident receives their own notification only'
);
reset role;

update public.villages set active = false where id = '20000000-0000-4000-8000-000000000002';
set local role authenticated;
select is_empty('select id from public.notifications', 'Deactivating a village removes notification visibility');
reset role;

set local role service_role;
select is(
  (select count(*) from storage.objects where bucket_id = 'issue-media' and name like '%/fixture.jpg'),
  2::bigint, 'The service can access object metadata for server checks'
);
select throws_ok(
  $$update public.issue_events set public_note = 'changed'$$,
  '42501', null, 'The service cannot rewrite issue history'
);
reset role;

set local role anon;
select is_empty(
  $$select id from storage.objects where bucket_id = 'issue-media'$$,
  'Anonymous clients cannot read private evidence'
);
select throws_ok($$
  insert into storage.objects (bucket_id, name) values ('issue-media', 'anonymous.jpg')
$$, '42501', null, 'Anonymous clients cannot upload evidence directly');
select throws_ok('select * from public.notifications', '42501', null, 'Anonymous clients cannot read notifications');
reset role;

select * from finish();
rollback;
