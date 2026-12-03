create table public.reward_ledger (
  id uuid primary key default gen_random_uuid(),
  village_id uuid not null, user_id uuid not null,
  event_key text not null unique, points integer not null, reason text not null,
  report_id uuid, issue_id uuid not null, created_at timestamptz not null default now(),
  foreign key(village_id,user_id) references public.memberships(village_id,user_id),
  foreign key(village_id,issue_id) references public.issues(village_id,id),
  foreign key(village_id,report_id) references public.reports(village_id,id),
  check ((reason='verified_report' and points=10 and report_id is not null) or
         (reason='accepted_feedback' and points=2) or (reason='reversal' and points in (-10,-2)))
);
create unique index reward_one_verified_report on public.reward_ledger(village_id,user_id,issue_id) where reason='verified_report';
create index reward_history on public.reward_ledger(village_id,user_id,created_at desc,id desc);

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(), user_id uuid not null,village_id uuid not null,
  token_or_fid text not null unique check(length(token_or_fid) between 1 and 4096),
  enabled boolean not null default true,last_seen_at timestamptz not null default now(),
  foreign key(village_id,user_id) references public.memberships(village_id,user_id)
);
create table public.notification_outbox (
  id uuid primary key default gen_random_uuid(),notification_id uuid not null references public.notifications(id),
  subscription_id uuid not null references public.push_subscriptions(id),state text not null default 'pending'
    check(state in ('pending','sending','sent','failed')),
  attempts integer not null default 0,next_run_at timestamptz not null default now(), unique(notification_id,subscription_id)
);
create index outbox_due on public.notification_outbox(next_run_at,id) where state in ('pending','sending');
alter table public.reward_ledger enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.notification_outbox enable row level security;
revoke all on public.reward_ledger,public.push_subscriptions,public.notification_outbox from public,anon,authenticated,service_role;
grant select,insert on public.reward_ledger,public.push_subscriptions,public.notification_outbox to service_role;
grant update(enabled,last_seen_at) on public.push_subscriptions to service_role;
grant update(state,attempts,next_run_at) on public.notification_outbox to service_role;

-- A staff-confirmed resolution validates the canonical report. Merged submissions
-- do not automatically earn a second award. Feedback requires explicit acceptance.
create function civic_private.record_reward() returns trigger language plpgsql set search_path='' as $$
begin
  if tg_table_name='resolutions' then
    insert into public.reward_ledger(village_id,user_id,issue_id,report_id,event_key,points,reason)
    select new.village_id,r.reporter_id,new.issue_id,r.id,'report:'||r.id||':verified',10,'verified_report'
    from public.reports r where r.issue_id=new.issue_id and r.village_id=new.village_id
    order by r.created_at,r.id limit 1 on conflict do nothing;
  elsif tg_table_name='feedback' then
    if new.review_state='accepted' then
      insert into public.reward_ledger(village_id,user_id,issue_id,event_key,points,reason)
      values(new.village_id,new.user_id,new.issue_id,'feedback:'||new.id||':accepted',2,'accepted_feedback') on conflict do nothing;
    elsif old.review_state='accepted' then
      insert into public.reward_ledger(village_id,user_id,issue_id,event_key,points,reason)
      select village_id,user_id,issue_id,'reverse:'||event_key,-points,'reversal' from public.reward_ledger
      where event_key='feedback:'||new.id||':accepted' on conflict do nothing;
    end if;
  elsif new.status='rejected' then
    insert into public.reward_ledger(village_id,user_id,issue_id,report_id,event_key,points,reason)
    select village_id,user_id,issue_id,report_id,'reverse:'||event_key,-points,'reversal' from public.reward_ledger
    where issue_id=new.id and reason <> 'reversal' on conflict do nothing;
  end if;
  return new;
end;
$$;
create trigger resolution_reward after insert on public.resolutions for each row execute function civic_private.record_reward();
create trigger feedback_reward after update of review_state on public.feedback for each row execute function civic_private.record_reward();
create trigger rejection_reward after update of status on public.issues for each row when(new.status='rejected') execute function civic_private.record_reward();
create function civic_private.queue_push() returns trigger language plpgsql set search_path='' as $$
begin
  insert into public.notification_outbox(notification_id,subscription_id)
  select new.id,s.id from public.push_subscriptions s where s.enabled and s.user_id=new.user_id and s.village_id=new.village_id
  on conflict do nothing;
  return new;
end;
$$;
create trigger push_notification after insert on public.notifications for each row execute function civic_private.queue_push();
revoke all on function civic_private.queue_push(),civic_private.record_reward() from public,anon,authenticated,service_role;

create function public.civic_engagement(actor_id uuid,action_name text,operation_id uuid,input jsonb,payload_hash text)
returns jsonb language plpgsql set search_path='' as $$
declare village uuid; balance bigint; result jsonb; enabled_flag boolean; receipt public.request_receipts;
begin
  perform pg_advisory_xact_lock(hashtextextended(actor_id::text,0));
  select m.village_id into village from public.memberships m join public.villages v on v.id=m.village_id
  where m.user_id=actor_id and m.active and v.active for share of m,v;
  if not found then return jsonb_build_object('error','forbidden'); end if;
  if action_name='rewards_get' then
    select coalesce(sum(points),0) into balance from public.reward_ledger where village_id=village and user_id=actor_id;
    select jsonb_build_object('points',balance,'badges',to_jsonb(array(select 'verified_'||threshold from unnest(array[10,50,100]) threshold where balance>=threshold)),
      'history',jsonb_build_object('items',coalesce(jsonb_agg(to_jsonb(h)-'id' order by created_at desc,id desc),'[]'),'next_cursor',null))
      into result from (select points,reason,created_at,id from public.reward_ledger where village_id=village and user_id=actor_id order by created_at desc,id desc limit 50) h;
    return jsonb_build_object('data',result);
  end if;
  if action_name not in ('push_register','push_unregister') or payload_hash is null or payload_hash !~ '^[a-f0-9]{64}$'
     or length(input->>'token_or_fid') not between 1 and 4096 then return jsonb_build_object('error','invalid_request'); end if;
  select r.* into receipt from public.request_receipts r where r.actor_id=civic_engagement.actor_id and r.action=action_name and r.request_id=operation_id;
  if found then
    if receipt.response->>'village_id'<>village::text then return jsonb_build_object('error','forbidden'); end if;
    if receipt.request_hash<>payload_hash then return jsonb_build_object('error','request_conflict'); end if;
    return receipt.response-'village_id';
  end if;
  if not civic_private.allow_workflow_write(actor_id,action_name) then return jsonb_build_object('error','rate_limited'); end if;
  enabled_flag:=action_name='push_register';
  if enabled_flag then
    if (select count(*) from public.push_subscriptions where user_id=actor_id and enabled)>=8
       and not exists(select 1 from public.push_subscriptions where user_id=actor_id and enabled and token_or_fid=input->>'token_or_fid') then
      return jsonb_build_object('error','rate_limited');
    end if;
    insert into public.push_subscriptions as s(user_id,village_id,token_or_fid) values(actor_id,village,input->>'token_or_fid')
    on conflict(token_or_fid) do update set enabled=true,last_seen_at=now() where s.user_id=actor_id and s.village_id=village;
    if not found then return jsonb_build_object('error','request_conflict'); end if;
  else
    update public.push_subscriptions set enabled=false,last_seen_at=now() where user_id=actor_id and village_id=village and token_or_fid=input->>'token_or_fid';
    update public.notification_outbox o set state='failed' from public.push_subscriptions s where s.id=o.subscription_id
      and s.user_id=actor_id and s.village_id=village and s.token_or_fid=input->>'token_or_fid' and o.state in ('pending','sending');
  end if;
  result:=jsonb_build_object('enabled',enabled_flag);
  insert into public.request_receipts values(actor_id,action_name,operation_id,payload_hash,jsonb_build_object('data',result,'village_id',village),now());
  return jsonb_build_object('data',result);
end;
$$;

-- Claim one bounded lease. The attempt number fences late completions.
create function public.civic_claim_push() returns table(job_id uuid,attempt integer,token text)
language sql set search_path='' as $$
  with exhausted as (
    update public.notification_outbox set state='failed' where state='sending' and attempts>=5 and next_run_at<=now()
  ), eligible as (
    select o.id,s.token_or_fid from public.notification_outbox o join public.push_subscriptions s on s.id=o.subscription_id
    join public.notifications n on n.id=o.notification_id and n.user_id=s.user_id and n.village_id=s.village_id
    join public.memberships m on m.user_id=s.user_id and m.village_id=s.village_id and m.active
    join public.villages v on v.id=m.village_id and v.active
    where s.enabled and o.state in ('pending','sending') and o.attempts<5 and o.next_run_at<=now()
    order by o.next_run_at,o.id limit 1 for update of o skip locked
  )
  update public.notification_outbox o set state='sending',attempts=attempts+1,next_run_at=now()+interval '5 minutes'
  from eligible e where o.id=e.id returning o.id,o.attempts,e.token_or_fid
$$;
create function public.civic_finish_push(job_id uuid,attempt integer,outcome text) returns void
language plpgsql set search_path='' as $$
declare sub uuid;
begin
  if outcome not in ('sent','retry','unregistered','failed') then raise exception 'invalid outcome'; end if;
  update public.notification_outbox set state=case when outcome='sent' then 'sent' when outcome='retry' and attempt<5 then 'pending' else 'failed' end,
    next_run_at=now()+make_interval(mins=>attempt*2)
  where id=job_id and attempts=attempt and state='sending' returning subscription_id into sub;
  if found and outcome='unregistered' then update public.push_subscriptions set enabled=false where id=sub; end if;
end;
$$;
revoke all on function public.civic_engagement(uuid,text,uuid,jsonb,text),public.civic_claim_push(),public.civic_finish_push(uuid,integer,text)
from public,anon,authenticated;
grant execute on function public.civic_engagement(uuid,text,uuid,jsonb,text),public.civic_claim_push(),public.civic_finish_push(uuid,integer,text) to service_role;
