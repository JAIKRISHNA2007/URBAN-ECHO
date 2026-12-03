begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public,extensions;
select no_plan();
insert into auth.users(id) values ('61000000-0000-4000-8000-000000000001'),('61000000-0000-4000-8000-000000000002'),('61000000-0000-4000-8000-000000000003');
insert into memberships(village_id,user_id,role)
select v.id,u.id,case when right(u.id::text,1)='2' then 'resident' else 'admin' end::member_role
from villages v,auth.users u where left(u.id::text,2)='61' and
v.code=case when right(u.id::text,1)='3' then 'DEMO-B' else 'DEMO-A' end;
insert into issues(village_id,reference,category,title,location,suggested_priority,priority_score,ack_due_at,resolution_due_at,public_visible)
select id,'I-000123000123','roads','Road','POINT(80 12)','low',10,now()-interval '2 days',now()-interval '1 day',true
from villages where code='DEMO-A';
select is(civic_private.escalate_overdue(),2::bigint,'both overdue deadlines reach only local admins');
select is(civic_private.escalate_overdue(),0::bigint,'repeat run emits nothing');
select is((select count(*) from audit_log where action='escalation_sent'),2::bigint,'both escalations audited');
select ok(not has_function_privilege('authenticated','public.civic_operations(uuid,text,uuid,jsonb,text,jsonb)','execute'),'browser denied RPC');
create function pg_temp.call_op(n int, act text,p jsonb default '{}', hash text default 'a') returns jsonb
language sql as $$select public.civic_operations(('61000000-0000-4000-8000-00000000000'||n)::uuid,act,
 '61111111-0000-4000-8000-000000000000',p,repeat(hash,64))$$;
set local role service_role;
select is(jsonb_array_length(pg_temp.call_op(1,'notifications_list')->'data'->'items'),2,'admin receives both notifications');
select is(jsonb_array_length(pg_temp.call_op(3,'notifications_list')->'data'->'items'),0,'other village excluded');
select is(pg_temp.call_op(2,'admin_analytics')->>'error','forbidden','resident denied analytics');
select is(pg_temp.call_op(1,'admin_analytics','{"from":"2000-01-01","to":"2100-01-01"}')->'data'->>'overdue','1','overdue counts canonical issues once');
select is(pg_temp.call_op(1,'admin_analytics','{"from":"2000-01-01","to":"2100-01-01"}')->'data'->'hotspots'->0->>'lng','80.000','approved historical cell');
select is(pg_temp.call_op(3,'admin_analytics','{"from":"2000-01-01","to":"2100-01-01"}')->'data'->>'total','0','cross-village analytics empty');
select is(pg_temp.call_op(1,'admin_team_set','{"name_en":"Water","name_ta":"நீர்","active":true}')->'data'->>'name_en','Water','admin creates a team');
select is(pg_temp.call_op(1,'admin_team_set','{"name_en":"Other"}','b')->>'error','request_conflict','receipt prevents changed replay');
create function pg_temp.eng(n int, act text,p jsonb default '{}') returns jsonb
language sql as $$select public.civic_engagement(('61000000-0000-4000-8000-00000000000'||n)::uuid,act,
 '61111111-0000-4000-8000-000000000000',p,repeat('c',64))$$;
select is(pg_temp.eng(2,'push_register','{"token_or_fid":"synthetic-device"}')->'data'->>'enabled','true','device registration');
select is(pg_temp.eng(3,'push_register','{"token_or_fid":"synthetic-device"}')->>'error','request_conflict','token cannot be taken by another village');
select ok(not has_function_privilege('authenticated','public.civic_claim_push()','execute'),'browser cannot claim tokens');
insert into reports(issue_id,village_id,reporter_id,reference,client_request_id,category,description,location,location_source,source_language)
select id,village_id,'61000000-0000-4000-8000-000000000002','R-000123000123',gen_random_uuid(),category,'Fictional report',location,'manual','en'
from issues where reference='I-000123000123';
update issues set status='in_progress' where reference='I-000123000123';
create temp table case_payload as select jsonb_build_object('issue_id',id,'expected_version',version,'action_summary','Completed',
  'media_ids','[]'::jsonb,'exception_reason','Fictional equipment failure') as p from issues where reference='I-000123000123';
select is(pg_temp.call_op(2,'admin_resolve',(select p from case_payload))->>'error','forbidden','resident cannot resolve');
select is(pg_temp.call_op(1,'admin_resolve',(select p-'exception_reason' from case_payload))->>'error','invalid_media','missing proof denied');
select is(pg_temp.call_op(1,'admin_resolve',(select p from case_payload))->'data'->>'status','resolved','admin documents proof exception');
select is(pg_temp.call_op(1,'admin_resolve',(select p from case_payload))->'data'->>'version','2','replayed resolution has same version');
select is(pg_temp.eng(2,'rewards_get')->'data'->>'points','10','single resolution credit');
select is(pg_temp.eng(3,'rewards_get')->'data'->>'points','0','reward account isolated');
create temp table claimed as select * from public.civic_claim_push();
select is((select token from claimed),'synthetic-device','queue contains only matching opted-in device');
select is((select count(*) from public.civic_claim_push()),0::bigint,'lease prevents overlapping send');
select public.civic_finish_push(job_id,attempt,'unregistered') from claimed;
select is((select enabled from public.push_subscriptions where token_or_fid='synthetic-device'),false,'unregistered token disabled');
create temp table fb as select pg_temp.call_op(2,'feedback_create',jsonb_build_object('issue_id',issue_id,'resolution_id',id,
  'decision','reopen_requested','comment','Still needs work','rating',2))->'data' as d from resolutions;
select is((select d->>'review_state' from fb),'pending','feedback requires review');
select is(pg_temp.call_op(1,'admin_feedback_decide',jsonb_build_object('feedback_id',(select d->>'feedback_id' from fb),
 'issue_id',(select p->>'issue_id' from case_payload),'expected_version',2,'decision','accepted','reason','Verified'))->'data'->>'status','reopened','accepted feedback reopens with new deadlines');
select is(pg_temp.eng(2,'rewards_get')->'data'->>'points','12','accepted feedback credited once');
select is(jsonb_array_length(pg_temp.call_op(3,'feed_list')->'data'->'items'),0,'feed excludes neighboring villages');
select is(pg_temp.call_op(2,'vote_set',(select jsonb_build_object('issue_id',p->>'issue_id','supported',true) from case_payload))->'data'->>'vote_count','1','support recorded once');
select is(pg_temp.call_op(2,'vote_set',(select jsonb_build_object('issue_id',p->>'issue_id','supported',true) from case_payload))->'data'->>'vote_count','1','retry returns same support count');
select is(pg_temp.call_op(3,'admin_duplicate_decide',(select jsonb_build_object('report_id',id,'candidate_issue_id',issue_id,'decision','accepted') from reports limit 1))->>'error','not_found','other village cannot decide a duplicate');
-- Exercise the resolution transaction independently of Storage signing and decoding.
update issues set status='in_progress' where reference='I-000123000123';
update memberships set role='staff' where user_id='61000000-0000-4000-8000-000000000001';
create temp table photo_case as
select i.id as issue_id,i.version,gen_random_uuid() as media_id,m.user_id,m.village_id
from issues i join memberships m on m.village_id=i.village_id
where i.reference='I-000123000123' and m.user_id='61000000-0000-4000-8000-000000000001';
insert into media(id,village_id,uploader_id,storage_path,mime_type,byte_size,purpose)
select media_id,village_id,user_id,concat(village_id,'/',user_id,'/',media_id,'.png'),'image/png',192,'resolution'
from photo_case;
create temp table photo_request as select *,jsonb_build_object('issue_id',issue_id,
 'expected_version',version,'media_ids',jsonb_build_array(media_id),'action_summary','Repair complete') as payload from photo_case;
select is((select public.civic_operations(user_id,'resolution_media_prepare',gen_random_uuid(),payload,repeat('a',64))
 ->'data'->'media'->0->>'media_id' from photo_request),(select media_id::text from photo_request),'staff preparation returns owned reservation');
select is((select pg_temp.call_op(2,'resolution_media_prepare',payload)->>'error' from photo_request),'forbidden','resident cannot prepare resolution media');
select is((select pg_temp.call_op(3,'resolution_media_prepare',payload)->>'error' from photo_request),'not_found','neighbor cannot prepare resolution media');
select is((select public.civic_operations(user_id,'resolution_media_prepare',gen_random_uuid(),
 payload||jsonb_build_object('expected_version',version-1),repeat('a',64))->>'error' from photo_request),'stale_version','stale preparation rejected');
select is((select public.civic_operations(user_id,'admin_resolve',gen_random_uuid(),payload,repeat('a',64),'{}')->>'error'
 from photo_request),'invalid_media','missing verified digest denies attachment');
select is((select state from media join photo_request p on p.media_id=media.id),'reserved','failed attempts leave evidence unattached');
create temp table photo_result as select public.civic_operations(user_id,'admin_resolve',gen_random_uuid(),
 jsonb_build_object('issue_id',issue_id,'expected_version',version,'media_ids',jsonb_build_array(media_id),
 'action_summary','Fictional repair photographed'),repeat('a',64),jsonb_build_object(media_id::text,repeat('b',64))) as response
 from photo_case;
select is((select response->'data'->>'status' from photo_result),'resolved','staff can resolve with verified proof');
select ok(exists(select from media m join photo_case f on f.media_id=m.id join resolutions r on r.id=m.resolution_id
 where r.issue_id=f.issue_id and m.state='attached' and m.sha256=repeat('b',64)),'proof attached to the correct resolution with verified digest');
select * from finish();
rollback;
