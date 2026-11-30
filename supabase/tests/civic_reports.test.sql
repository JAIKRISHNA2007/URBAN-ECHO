begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();

insert into auth.users(id)
select ('71000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid from generate_series(1,5) n;
insert into public.villages(id,code,name_en,name_ta,center_lat,center_lng,enrollment_code_hash)
values ('72000000-0000-4000-8000-000000000001','REPORT-A','A','அ',12,80,'disabled'),
       ('72000000-0000-4000-8000-000000000002','REPORT-B','B','ஆ',12,80,'disabled');
insert into public.memberships(village_id,user_id,role,active)
values ('72000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001','resident',true),
       ('72000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000002','staff',true),
       ('72000000-0000-4000-8000-000000000002','71000000-0000-4000-8000-000000000003','staff',true),
       ('72000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000004','resident',true),
       ('72000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000005','resident',false);
insert into public.service_teams(id,village_id,name_en,name_ta)
values ('73000000-0000-4000-8000-000000000001','72000000-0000-4000-8000-000000000001','Fictional Roads','சாலை'),
       ('73000000-0000-4000-8000-000000000002','72000000-0000-4000-8000-000000000002','Fictional B','ஆ');
insert into public.routing_rules(village_id,category,team_id,acknowledgement_hours,resolution_hours)
values ('72000000-0000-4000-8000-000000000001','roads','73000000-0000-4000-8000-000000000001',12,36);

create function pg_temp.case_action(n int, action text, req int, payload jsonb default '{}', fingerprint text default 'a', images jsonb default '{}', ai boolean default false)
returns jsonb language sql as $$
  select public.civic_report_action(
    ('71000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid, action,
    ('74000000-0000-4000-8000-'||lpad(req::text,12,'0'))::uuid,
    payload,repeat(fingerprint,64),images,ai
  );
$$;
create function pg_temp.report_payload(images jsonb default '[]', category_name text default 'roads')
returns jsonb language sql as $$
  select jsonb_build_object('category',category_name,'description','Fictional road complaint',
    'location','{"lat":12,"lng":80,"accuracy_m":10,"source":"gps","landmark":null}'::jsonb,
    'visibility','anonymous','media_ids',images,'user_severity',3,'ai_consent',true,'source_language','en');
$$;

select ok(not has_function_privilege('authenticated','public.civic_report_action(uuid,text,uuid,jsonb,text,jsonb,boolean)','EXECUTE'),
  'Browser accounts cannot invoke the service RPC');

create temp table outcome(key text primary key, value jsonb);
grant all on outcome to service_role;
set local role service_role;

select is(pg_temp.case_action(5,'report_create',1,pg_temp.report_payload())->>'error','forbidden',
  'Inactive accounts cannot submit reports');
select is(pg_temp.case_action(1,'upload_reserve',1,'{"purpose":"resolution","mime_type":"image/png","byte_size":50}')->>'error','forbidden',
  'Residents cannot reserve resolution media');
insert into outcome values ('reservation',pg_temp.case_action(1,'upload_reserve',2,'{"purpose":"report","mime_type":"image/png","byte_size":50}')->'data');
select ok((select value->>'storage_path' like '72000000-0000-4000-8000-000000000001/71000000-0000-4000-8000-000000000001/%.png' from outcome where key='reservation'),
  'Reservation uses server-generated path under actor and village');
select is(pg_temp.case_action(1,'upload_reserve',2,'{"purpose":"report","mime_type":"image/png","byte_size":50}')->'data'->>'media_id',
  (select value->>'media_id' from outcome where key='reservation'),'Reservation retries use the same media ID');
select is(pg_temp.case_action(1,'upload_reserve',2,'{"purpose":"report","mime_type":"image/png","byte_size":51}','b')->>'error','request_conflict',
  'Changed reservation payload cannot reuse request ID');
select is(pg_temp.case_action(4,'report_media_prepare',9,pg_temp.report_payload(
  (select jsonb_build_array(value->>'media_id') from outcome where key='reservation')))->>'error','invalid_media',
  'A different resident cannot attach someone else’s reservation');
select is(pg_temp.case_action(1,'report_create',9,pg_temp.report_payload(
  (select jsonb_build_array(value->>'media_id') from outcome where key='reservation')))->>'error','invalid_media',
  'Missing verified image digest prevents creating the report');
select is((select count(*) from public.reports where village_id='72000000-0000-4000-8000-000000000001'),
  0::bigint,'Failed media validation creates no complaint');
select is((select count(*) from public.issues where village_id='72000000-0000-4000-8000-000000000001'),
  0::bigint,'Failed media validation creates no issue');
select is((select state::text from public.media where id=(select (value->>'media_id')::uuid from outcome where key='reservation')),
  'reserved','Failed media validation consumes no attachment');
select is((select count(*) from public.request_receipts where actor_id='71000000-0000-4000-8000-000000000001'
  and request_id='74000000-0000-4000-8000-000000000009'),0::bigint,'Failed media validation creates no successful receipt');
insert into outcome
select 'report',pg_temp.case_action(1,'report_create',9,pg_temp.report_payload(jsonb_build_array(value->>'media_id')),
  'a',jsonb_build_object(value->>'media_id',repeat('a',64)))->'data'
from outcome where key='reservation';
select matches((select value->>'reference' from outcome where key='report'),'^R-[A-F0-9]{12}$','Report reference is server-generated');
select matches((select value->>'issue_reference' from outcome where key='report'),'^I-[A-F0-9]{12}$','Issue reference is server-generated');
select is((select value->>'ai_status' from outcome where key='report'),'disabled','Manual review is available while AI is disabled');
select is(pg_temp.case_action(1,'report_media_prepare',9,pg_temp.report_payload(
  (select jsonb_build_array(value->>'media_id') from outcome where key='reservation')))->'data'->'receipt',
  (select value from outcome where key='report'),'Replay returns the stored result before rereading attached media');
select is(pg_temp.case_action(1,'report_create',9,pg_temp.report_payload(),'b')->>'error','request_conflict',
  'Changed report payload cannot reuse its request ID');
select is(pg_temp.case_action(1,'upload_reserve',2,'{"purpose":"report","mime_type":"image/png","byte_size":50}')->>'error','request_conflict',
  'Attached reservation cannot mint more upload tokens');

insert into outcome
select 'issue_input', jsonb_build_object('issue_id',value->>'issue_id') from outcome where key='report';
select is(pg_temp.case_action(4,'my_report_get',10,(select jsonb_build_object('report_id',value->>'report_id') from outcome where key='report'))->>'error',
  'not_found','Different resident cannot read a private report');
select is(pg_temp.case_action(1,'my_report_get',10,(select jsonb_build_object('report_id',value->>'report_id') from outcome where key='report'))->'data'->'report'->>'description',
  'Fictional road complaint','Owner can track their report');
select is(pg_temp.case_action(4,'issue_get',10,(select value from outcome where key='issue_input'))->>'error','not_found',
  'Unpublished issue is unavailable in community view');
select is(pg_temp.case_action(1,'admin_issue_get',10,(select value from outcome where key='issue_input'))->>'error','forbidden',
  'Residents cannot use staff issue reads');
select is(pg_temp.case_action(3,'admin_issue_get',10,(select value from outcome where key='issue_input'))->>'error','not_found',
  'Staff in another village cannot access the issue');
select ok((pg_temp.case_action(2,'admin_issue_get',10,(select value from outcome where key='issue_input'))->'data'->'events'->0->>'internal_note') like 'Suggested routing: Fictional Roads%',
  'Eligible category routing appears in the staff timeline');
select is(pg_temp.case_action(2,'admin_issue_get',10,(select value from outcome where key='issue_input'))->'data'->>'assigned_team_id',null,
  'Routing recommendation does not assign the complaint');
select is(pg_temp.case_action(2,'admin_issue_get',10,(select value from outcome where key='issue_input'))->'data'->'reports'->0 ? 'reporter_display_name',
  false,'Anonymous reporter name is omitted from staff detail');
select is(pg_temp.case_action(3,'media_read',10,(select jsonb_build_object('media_id',value->>'media_id') from outcome where key='reservation'))->>'error',
  'not_found','Cross-village staff cannot read evidence');
select ok((pg_temp.case_action(1,'media_read',10,(select jsonb_build_object('media_id',value->>'media_id') from outcome where key='reservation'))->'data'->>'storage_path') is not null,
  'The owner can request a fresh signed read');

insert into outcome values ('review',(select value from outcome where key='issue_input') ||
  '{"expected_version":1,"category":"roads","public_summary":"A reviewed road complaint","public_visible":true,"verified_severity":4,"official_priority":"high","reason":"Reviewed","internal_note":"Private staff note"}');
select is(pg_temp.case_action(2,'admin_review',11,(select value from outcome where key='review'))->'data'->>'status','under_review',
  'Staff review moves a received complaint to under_review');
select is(pg_temp.case_action(2,'admin_review',11,(select value from outcome where key='review'))->'data'->>'version','2',
  'Staff review replay returns stored result without incrementing');
select is(pg_temp.case_action(2,'admin_review',12,(select value from outcome where key='review'))->>'error','stale_version',
  'New write with stale version fails');
select is(pg_temp.case_action(4,'issue_get',10,(select value from outcome where key='issue_input'))->'data'->>'public_summary','A reviewed road complaint',
  'Publication exposes the reviewed summary to the same village');
select ok(not ((pg_temp.case_action(4,'issue_get',10,(select value from outcome where key='issue_input'))->'data'->'timeline'->1) ? 'internal_note'),
  'Public issue timeline omits staff notes');
select is(pg_temp.case_action(2,'admin_assign',13,(select value from outcome where key='issue_input')||
  '{"expected_version":2,"team_id":"73000000-0000-4000-8000-000000000002","user_id":null}')->>'error','not_found',
  'Staff cannot assign a team from another village');
select is(pg_temp.case_action(2,'admin_assign',14,(select value from outcome where key='issue_input')||
  '{"expected_version":2,"team_id":"73000000-0000-4000-8000-000000000001","user_id":null}')->'data'->>'status','assigned',
  'Staff can confirm the recommended active team');
select is(pg_temp.case_action(2,'admin_transition',15,(select value from outcome where key='issue_input')||
  '{"expected_version":3,"to_status":"resolved","reason":"Invalid transition"}')->>'error','invalid_transition',
  'Generic transition cannot bypass the resolution action');
select is(pg_temp.case_action(2,'admin_transition',16,(select value from outcome where key='issue_input')||
  '{"expected_version":3,"to_status":"in_progress","reason":"Started"}')->'data'->>'status','in_progress',
  'Staff can progress an assigned issue');
select is(pg_temp.case_action(2,'admin_transition',17,(select value from outcome where key='issue_input')||
  '{"expected_version":4,"to_status":"referred","reason":"External"}')->>'error','invalid_request',
  'Referral requires internal details');
select is(pg_temp.case_action(2,'admin_transition',18,(select value from outcome where key='issue_input')||
  '{"expected_version":4,"to_status":"referred","reason":"External","referral_details":"Fictional authority"}')->'data'->>'status','referred',
  'Referral is recorded through the state machine');

select is(pg_temp.case_action(1,'report_create',22,pg_temp.report_payload('[]','other'),'a','{}',true)->'data'->>'ai_status','pending',
  'Enqueue work only when AI enabled and consented');
select is(jsonb_array_length(pg_temp.case_action(1,'my_reports',10,'{"limit":1}')->'data'->'items'),1,
  'Owner pagination respects a page size of one');
insert into outcome values ('cursor',pg_temp.case_action(1,'my_reports',10,'{"limit":1}')->'data'->'next_cursor');
select is(jsonb_array_length(pg_temp.case_action(1,'my_reports',10,jsonb_build_object('limit',1,'cursor',
  (select value #>> '{}' from outcome where key='cursor')))->'data'->'items'),1,'Second page returns the other report');
select is(pg_temp.case_action(4,'my_reports',10,jsonb_build_object('cursor',
  (select value #>> '{}' from outcome where key='cursor')))->>'error','invalid_request','A cursor cannot cross accounts');
select is(jsonb_array_length(pg_temp.case_action(3,'admin_issues',10)->'data'->'items'),0,'The staff list never includes another village’s issues');
select is(jsonb_array_length(pg_temp.case_action(2,'admin_issues',10,'{"status":"referred"}')->'data'->'items'),1,
  'Staff issue filters return the matching village issue');

reset role;
select is((select count(*) from public.audit_log where request_id='74000000-0000-4000-8000-000000000009'),1::bigint,
  'Only one audit event for the successful report request');
select ok(not ((select response->'data' from public.request_receipts where action='upload_reserve'
  and actor_id='71000000-0000-4000-8000-000000000001') ?| array['upload_token','url','expires_at']),
  'Upload receipts persist no signed credentials or expiry');
select is((select count(*) from public.ai_jobs j join public.reports rr on rr.id=j.report_id
  where rr.reporter_id='71000000-0000-4000-8000-000000000001'),1::bigint,'Exactly one pending AI job');
select cmp_ok((select extract(epoch from (ack_due_at-created_at)) / 3600 from public.issues where id=
  (select (value->>'issue_id')::uuid from outcome where key='report')), '>=', 12::numeric,
  'Category rule sets the acknowledgement deadline');

-- A reservation can outlive the signed token, but cannot be used after its own deadline.
set local role service_role;
insert into outcome values ('expired',pg_temp.case_action(1,'upload_reserve',40,
  '{"purpose":"report","mime_type":"image/png","byte_size":50}')->'data');
reset role;
update public.media set created_at=now()-interval '25 hours', expires_at=now()-interval '1 hour'
where id=(select (value->>'media_id')::uuid from outcome where key='expired');
set local role service_role;
select is(pg_temp.case_action(1,'upload_reserve',40,
  '{"purpose":"report","mime_type":"image/png","byte_size":50}')->>'error','request_conflict',
  'Expired reservation cannot mint a new token');
select is(pg_temp.case_action(1,'report_media_prepare',41,pg_temp.report_payload(
  (select jsonb_build_array(value->>'media_id') from outcome where key='expired')))->>'error','invalid_media',
  'Expired evidence is denied before any Storage download');
select is(pg_temp.case_action(4,'media_read',42,
  (select jsonb_build_object('media_id',value->>'media_id') from outcome where key='reservation'))->>'error',
  'not_found','Same-village residents cannot sign somebody else’s evidence');
select is(pg_temp.case_action(2,'admin_review',11,(select value from outcome where key='review'),'b')->>'error',
  'request_conflict','Changed staff payload cannot replay an earlier versioned write');
reset role;
select is((select count(*) from public.issues where village_id='72000000-0000-4000-8000-000000000001'
  and category='other' and assigned_team_id is null),1::bigint,'An issue without a routing match stays unassigned');
select ok(not exists(select 1 from public.notifications n
  where n.issue_id=(select (value->>'issue_id')::uuid from outcome where key='report')
    and (n.safe_params - 'reference' - 'status') <> '{}'::jsonb),
  'Workflow notifications contain only the public reference and status');

select * from finish();
rollback;
