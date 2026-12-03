-- Fixture setup for a fresh disposable database with migrations and fictional seed.
-- Require an isolated socket and an explicitly named benchmark database.
begin;
do $$begin
  if current_database() <> 'civic_volume_fixture' or inet_server_addr() is not null
    or exists(select from public.issues) then raise exception 'Expected empty disposable socket database'; end if;
end$$;
insert into auth.users(id) values ('61000000-0000-4000-8000-000000000001'),('61000000-0000-4000-8000-000000000002');
insert into memberships(village_id,user_id,role)
select id, case code when 'DEMO-A' then '61000000-0000-4000-8000-000000000001'::uuid
else '61000000-0000-4000-8000-000000000002'::uuid end,'admin' from villages where code in ('DEMO-A','DEMO-B');
insert into issues(village_id,reference,category,title,location,suggested_priority,priority_score,ack_due_at,resolution_due_at,public_visible,created_at,updated_at)
select v.id,'I-'||lpad(upper(to_hex(n)),12,'0'),'roads','Fictional repair',
extensions.st_setsrid(extensions.st_makepoint(80+(n%40)*0.001,12+(n%13)*0.001),4326),'low',10,
now()+interval '1 day',now()+interval '2 days',n%3<>0,now()-n*interval '1 minute',now()-n*interval '1 minute'
from generate_series(1,10000)n join villages v on v.code=case when n%5=0 then 'DEMO-B' else 'DEMO-A' end;
insert into reports(issue_id,village_id,reporter_id,reference,client_request_id,category,description,location,location_source,source_language)
select i.id,i.village_id,m.user_id,replace(i.reference,'I-','R-'),gen_random_uuid(),i.category,'Fictional report',i.location,'manual','en'
from issues i join memberships m on m.village_id=i.village_id;
analyze issues;
analyze reports;
commit;
