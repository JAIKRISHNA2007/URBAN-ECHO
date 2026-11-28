begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(24);

insert into auth.users (id)
select ('a0000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
from generate_series(1, 7) n;

insert into public.villages (id, code, name_en, name_ta, center_lat, center_lng, enrollment_code_hash)
values
  ('b0000000-0000-4000-8000-000000000001', 'AUTH-A', 'Village A', 'கிராமம் அ', 12, 80, 'hmac-sha256:' || repeat('a',64)),
  ('b0000000-0000-4000-8000-000000000002', 'AUTH-B', 'Village B', 'கிராமம் ஆ', 13, 81, 'hmac-sha256:' || repeat('b',64));

insert into public.memberships (village_id,user_id,role,active)
values
 ('b0000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000001','admin',true),
 ('b0000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000002','staff',true),
 ('b0000000-0000-4000-8000-000000000002','a0000000-0000-4000-8000-000000000003','resident',true),
 ('b0000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000004','resident',false);

create function pg_temp.auth_action(actor integer, action text, operation integer, payload jsonb default '{}', fingerprint text default 'a')
returns jsonb language sql as $$
  select public.civic_auth_action(
    ('a0000000-0000-4000-8000-' || lpad(actor::text,12,'0'))::uuid,
    action, ('c0000000-0000-4000-8000-' || lpad(operation::text,12,'0'))::uuid,
    payload, repeat(fingerprint,64)
  );
$$;

select ok(not has_function_privilege('anon','public.civic_auth_action(uuid,text,uuid,jsonb,text)','EXECUTE'),
  'Anonymous users cannot call the service RPC');
select ok(not has_function_privilege('authenticated','public.civic_auth_action(uuid,text,uuid,jsonb,text)','EXECUTE'),
  'Authenticated users cannot spoof the RPC actor');
select ok(not has_schema_privilege('authenticated','civic_private','USAGE'),
  'Browser roles cannot access internal quota state');

set local role service_role;
select is(pg_temp.auth_action(5,'me',1)->'data'->>'role', null, 'A signed-in newcomer has no role');
select is(pg_temp.auth_action(4,'me',1)->'data'->>'village_id', null, 'Inactive members have no current village');
select is(pg_temp.auth_action(5,'profile_update',2,'{"display_name":"Pending"}')->>'error', 'forbidden',
  'Profile writes require active membership');
select is(pg_temp.auth_action(5,'join_village',3,jsonb_build_object(
  'enrollment_digest','hmac-sha256:' || repeat('a',64),'display_name','Fictional Resident','language','ta','role','admin'
))->'data'->>'role', 'resident', 'Enrollment always assigns resident');
select is(pg_temp.auth_action(5,'join_village',3)->'data'->>'display_name','Fictional Resident',
  'A matching receipt is returned on retry');
select is(pg_temp.auth_action(5,'join_village',3,'{}','b')->>'error','request_conflict',
  'A reused request ID with a changed fingerprint conflicts');
select is(pg_temp.auth_action(5,'join_village',4)->>'error','request_conflict',
  'An active member cannot join a second village');
select is(pg_temp.auth_action(4,'join_village',5,jsonb_build_object(
  'enrollment_digest','hmac-sha256:' || repeat('b',64),'display_name','Fictional Inactive','language','en'
))->>'error','forbidden','An inactive account cannot reenroll using a different code');
select is(pg_temp.auth_action(5,'profile_update',6,'{"language":"en"}')->'data'->>'display_name',
  'Fictional Resident','Profile changes preserve omitted fields');
select is(pg_temp.auth_action(5,'admin_membership_set',7,'{"user_id":"a0000000-0000-4000-8000-000000000005","role":"admin","active":true}')->>'error',
  'forbidden','Residents cannot self-promote');
select is(pg_temp.auth_action(2,'admin_staff_list',8)->>'error','forbidden','Staff cannot use the admin-only membership directory');
select is(jsonb_array_length(pg_temp.auth_action(1,'admin_staff_list',9)->'data'->'items'),4,
  'The admin directory contains only its own village members');
select is(pg_temp.auth_action(1,'admin_membership_set',10,'{"user_id":"a0000000-0000-4000-8000-000000000003","role":"staff","active":true}')->>'error',
  'not_found','Cross-village targets are inaccessible');
select is(pg_temp.auth_action(1,'admin_membership_set',11,'{"user_id":"a0000000-0000-4000-8000-000000000001","role":"staff","active":true}')->>'error',
  'last_admin','The last active admin cannot be demoted');
select is(pg_temp.auth_action(1,'admin_membership_set',12,'{"user_id":"a0000000-0000-4000-8000-000000000005","role":"staff","active":false}')->'data'->>'active',
  'false','An admin can deactivate an existing same-village member');
select is(pg_temp.auth_action(5,'profile_update',6,'{"language":"en"}')->>'error','forbidden',
  'Authorization is rechecked before returning a profile receipt');
select results_eq(
  $$select pg_temp.auth_action(6,'join_village',100+n,jsonb_build_object(
      'enrollment_digest','hmac-sha256:' || repeat('c',64),'display_name','Fictional','language','en'
    ))->>'error' from generate_series(1,6) n$$,
  $$values ('forbidden'::text),('forbidden'),('forbidden'),('forbidden'),('forbidden'),('rate_limited')$$,
  'Failed guesses consume quota and the sixth attempt is denied'
);
select is(pg_temp.auth_action(6,'me',1)->'data'->>'village_id',null,'Failed enrollment creates no membership');
select is(pg_temp.auth_action(7,'join_village',13,jsonb_build_object(
  'enrollment_digest','hmac-sha256:' || repeat('b',64),'display_name','Another Resident','language','en'
))->'data'->>'village_id','b0000000-0000-4000-8000-000000000002','Enrollment selects the village from the approved code');
reset role;

select is((select count(*) from public.audit_log where village_id in ('b0000000-0000-4000-8000-000000000001','b0000000-0000-4000-8000-000000000002')),
  4::bigint, 'Only successful new mutations are audited');
select is_empty($$select 1 from public.audit_log where village_id = 'b0000000-0000-4000-8000-000000000001'
  and safe_metadata ?| array['display_name','enrollment_digest','enrollment_code']$$, 'Audit metadata omits profile data and codes');

select * from finish();
rollback;
