-- Run as the migration owner through Supabase Cron (see deployment runbook).
create function civic_private.escalate_overdue() returns bigint
language sql set search_path = '' as $$
  with due as (
    select i.id, i.village_id, d.kind, d.deadline, m.user_id
    from public.issues i
    join public.villages v on v.id=i.village_id and v.active
    join public.memberships m on m.village_id=v.id and m.active and m.role='admin'
    cross join lateral (values
      ('acknowledgement',case when i.acknowledged_at is null then i.ack_due_at end),
      ('resolution',i.resolution_due_at)
    ) d(kind,deadline)
    where d.deadline <= now() and i.status not in ('resolved','merged','rejected','referred')
    for share of i,m,v
  ), added as (
    insert into public.escalations(issue_id,village_id,kind,deadline_at,recipient_id)
    select * from due on conflict do nothing returning *
  ), notified as (
    insert into public.notifications(user_id,village_id,issue_id,kind,message_key)
    select recipient_id,village_id,issue_id,'escalation','notifications.escalation_'||kind from added
  ), audited as (
    insert into public.audit_log(village_id,action,entity_id,request_id)
    select village_id,'escalation_sent',issue_id,id from added
  ) select count(*) from added
$$;
revoke all on function civic_private.escalate_overdue() from public,anon,authenticated,service_role;

create function civic_private.allow_workflow_write(actor uuid, operation text) returns boolean
language sql set search_path='' as $$
  insert into civic_private.auth_write_limits as l(actor_id,action,window_start,attempts)
  values(actor,operation,now(),1)
  on conflict on constraint auth_write_limits_pkey do update set
    window_start=case when l.window_start<=now()-interval '15 minutes' then now() else l.window_start end,
    attempts=case when l.window_start<=now()-interval '15 minutes' then 1 else least(l.attempts+1,61) end
  returning attempts<=60
$$;
revoke all on function civic_private.allow_workflow_write(uuid,text) from public,anon,authenticated;
grant execute on function civic_private.allow_workflow_write(uuid,text) to service_role;

create function civic_private.refresh_priority(target uuid) returns void language sql set search_path='' as $$
  with score as (
    select i.id,coalesce(i.verified_severity,i.suggested_severity,(select r.user_severity from public.reports r where r.issue_id=i.id order by r.created_at,r.id limit 1),2) as severity,
      least(15,3*(select count(*) from public.votes v join public.memberships m on m.village_id=v.village_id and m.user_id=v.user_id and m.active
        where v.issue_id=i.id and not exists(select from public.reports r where r.issue_id=i.id and r.reporter_id=v.user_id)))+
      least(10,2*greatest(0,(select count(distinct r.reporter_id)-1 from public.reports r where r.issue_id=i.id)))+
      least(15,greatest(0,floor(extract(epoch from now()-i.created_at)/86400)*3)) as extra
    from public.issues i where i.id=target
  ), bands as (select id,severity,least(100,severity*12+extra)::int as points from score)
  update public.issues i set priority_score=b.points,suggested_priority=(case when b.severity=5 or b.points>=75 then 'urgent'
    when b.points>=55 then 'high' when b.points>=35 then 'medium' else 'low' end)::public.issue_priority
  from bands b where i.id=b.id
$$;
revoke all on function civic_private.refresh_priority(uuid) from public,anon,authenticated;
grant execute on function civic_private.refresh_priority(uuid) to service_role;

create function public.civic_operations(actor_id uuid, action_name text, operation_id uuid, input jsonb, payload_hash text, verified_media jsonb default null)
returns jsonb language plpgsql set search_path='' as $$
declare
  preparing boolean := action_name='resolution_media_prepare';
  source_id uuid; other_issue public.issues; feedback_row public.feedback; rule public.routing_rules; issue public.issues; resolution uuid; evidence uuid[]; n int;
  village uuid; member_role public.member_role; result jsonb; target uuid;
  receipt public.request_receipts; entry public.notifications;
  page_size int := least(50,greatest(1,coalesce((input->>'limit')::int,20)));
begin
  if preparing then action_name:='admin_resolve'; end if;
  select m.village_id,m.role into village,member_role from public.memberships m
  join public.villages v on v.id=m.village_id and v.active
  where m.user_id=actor_id and m.active for share of m,v;
  if not found or (action_name like 'admin_%' and member_role='resident')
    or (action_name in ('admin_team_set','admin_routing_set') and member_role<>'admin') then
    return jsonb_build_object('error','forbidden');
  end if;
  if action_name in ('admin_team_set','admin_routing_set','notification_read','admin_resolve','feedback_create','admin_feedback_decide','vote_set','admin_duplicate_decide') then
    if operation_id is null or payload_hash is null or payload_hash !~ '^[a-f0-9]{64}$' then
      return jsonb_build_object('error','invalid_request');
    end if;
    perform pg_advisory_xact_lock(hashtextextended(actor_id::text,0));
    select q.* into receipt from public.request_receipts q where q.actor_id=civic_operations.actor_id
      and q.action=action_name and q.request_id=operation_id;
    if found then
      if receipt.response->>'village_id' <> village::text then return jsonb_build_object('error','forbidden'); end if;
      if receipt.request_hash<>payload_hash then return jsonb_build_object('error','request_conflict'); end if;
      if preparing then return jsonb_build_object('data',jsonb_build_object('receipt',receipt.response->'data')); end if;
      return receipt.response - 'village_id';
    end if;
    if not civic_private.allow_workflow_write(actor_id,case when preparing then 'resolution_media_prepare' else action_name end) then
      return jsonb_build_object('error','rate_limited');
    end if;
  end if;
  case action_name
    when 'feed_list' then
      if input ? 'cursor' then
        select * into issue from public.issues where village_id=village and public_visible and status not in ('merged','rejected') and id=(input->>'cursor')::uuid;
        if not found then return jsonb_build_object('error','invalid_request'); end if;
      end if;
      with page as (
        select i.id,i.updated_at,civic_private.issue_summary(i,actor_id) as item from public.issues i
        where i.village_id=village and i.public_visible and i.status not in ('merged','rejected')
          and (not input ? 'category' or i.category=(input->>'category')::public.issue_category)
          and (not input ? 'status' or i.status=(input->>'status')::public.issue_status)
          and (issue.id is null or (i.updated_at,i.id)<(issue.updated_at,issue.id))
        order by i.updated_at desc,i.id desc limit page_size+1
      ), shown as(select * from page order by updated_at desc,id desc limit page_size)
      select jsonb_build_object('items',coalesce(jsonb_agg(item order by updated_at desc,id desc),'[]'),
        'next_cursor',case when (select count(*) from page)>page_size then (select id from shown order by updated_at,id limit 1) end)
      into result from shown;
    when 'vote_set' then
      select * into issue from public.issues where id=(input->>'issue_id')::uuid and village_id=village and public_visible and status not in ('merged','rejected') for update;
      if not found then return jsonb_build_object('error','not_found'); end if;
      target:=issue.id;
      if (input->>'supported')::boolean then
        insert into public.votes(issue_id,village_id,user_id) values(target,village,actor_id) on conflict do nothing;
      else delete from public.votes where issue_id=target and user_id=actor_id; end if;
      perform civic_private.refresh_priority(target);
      result:=jsonb_build_object('issue_id',target,'supported_by_me',(input->>'supported')::boolean,'vote_count',(select count(*) from public.votes where issue_id=target));
    when 'admin_duplicate_decide' then
      select r.issue_id into source_id from public.reports r where r.village_id=village and r.id=(input->>'report_id')::uuid;
      target:=(input->>'candidate_issue_id')::uuid;
      if source_id is null then return jsonb_build_object('error','not_found'); end if;
      if target=source_id then return jsonb_build_object('error','invalid_transition'); end if;
      perform 1 from public.issues where village_id=village and id in (source_id,target) order by id for update;
      get diagnostics n=row_count;
      if n<>2 then return jsonb_build_object('error','not_found'); end if;
      select * into issue from public.issues where id=source_id;
      select * into other_issue from public.issues where id=target;
      if issue.version<>(input->>'source_expected_version')::int or other_issue.version<>(input->>'target_expected_version')::int then
        return jsonb_build_object('error','stale_version'); end if;
      perform 1 from public.duplicate_candidates c join public.reports r on r.id=c.report_id and r.issue_id=source_id
        join public.reports dest on dest.id=c.candidate_report_id and dest.issue_id=target
        where c.report_id=(input->>'report_id')::uuid and c.candidate_issue_id=target and c.decision='pending' for update of c;
      if not found then return jsonb_build_object('error','not_found'); end if;
      if input->>'decision'='accepted' and (issue.status<>'under_review' or other_issue.status in ('resolved','merged','rejected','referred')
         or (select count(*) from public.reports where issue_id=source_id)<>1
         or exists(select from public.issue_events where issue_id=source_id and (to_status not in ('received','under_review') or kind='admin_assign'))) then
        return jsonb_build_object('error','invalid_transition'); end if;
      update public.duplicate_candidates set decision=input->>'decision',decided_by=actor_id,decided_at=now()
        where report_id=(input->>'report_id')::uuid and candidate_issue_id=target;
      if input->>'decision'='accepted' then
        delete from public.duplicate_candidates where decision='pending' and (candidate_issue_id=source_id or report_id=(input->>'report_id')::uuid);
        update public.reports set issue_id=target where id=(input->>'report_id')::uuid;
        insert into public.votes(issue_id,user_id,village_id) select target,user_id,village_id from public.votes where issue_id=source_id on conflict do nothing;
        delete from public.votes where issue_id=source_id;
        update public.issues set merged_into_issue_id=target,status='merged',public_visible=false where id=source_id;
        update public.issues set ack_due_at=least(ack_due_at,issue.ack_due_at),resolution_due_at=least(resolution_due_at,issue.resolution_due_at) where id=target;
        perform civic_private.refresh_priority(target);
      end if;
      update public.issues set version=version+1 where id in (source_id,target);
      insert into public.issue_events(issue_id,village_id,actor_id,kind,from_status,to_status,internal_note,version_after)
      select i.id,village,actor_id,'duplicate_review',case when i.id=source_id then issue.status else other_issue.status end,
        i.status,input->>'reason',i.version from public.issues i where i.id in (source_id,target);
      insert into public.notifications(user_id,village_id,issue_id,kind,message_key)
      select distinct r.reporter_id,village,r.issue_id,'workflow_changed','notifications.workflow_changed' from public.reports r
        join public.memberships m on m.user_id=r.reporter_id and m.village_id=village and m.active where r.issue_id in (source_id,target);
      result:=jsonb_build_object('source_issue_id',source_id,'target_issue_id',target,'source_version',issue.version+1,
        'target_version',other_issue.version+1,'decision',input->>'decision');
    when 'feedback_create','admin_feedback_decide' then
      select * into issue from public.issues where village_id=village and id=(input->>'issue_id')::uuid for update;
      if not found then return jsonb_build_object('error','not_found'); end if;
      select id into resolution from public.resolutions where issue_id=issue.id and village_id=village order by created_at desc,id desc limit 1;
      target:=issue.id;
      if action_name='feedback_create' then
        if not exists(select 1 from public.reports where issue_id=issue.id and reporter_id=actor_id and village_id=village) then
          return jsonb_build_object('error','not_found');
        end if;
        if issue.status<>'resolved' or resolution is distinct from (input->>'resolution_id')::uuid then
          return jsonb_build_object('error','invalid_transition');
        end if;
        insert into public.feedback(village_id,issue_id,resolution_id,user_id,rating,decision,comment)
        values(village,issue.id,resolution,actor_id,(input->>'rating')::int,input->>'decision',input->>'comment')
        on conflict(resolution_id,user_id) do nothing returning * into feedback_row;
        if not found then return jsonb_build_object('error','request_conflict'); end if;
        result:=jsonb_build_object('feedback_id',feedback_row.id,'review_state','pending');
      else
        if issue.version<>(input->>'expected_version')::int then return jsonb_build_object('error','stale_version'); end if;
        select * into feedback_row from public.feedback where id=(input->>'feedback_id')::uuid and issue_id=issue.id and village_id=village for update;
        if not found then return jsonb_build_object('error','not_found'); end if;
        if issue.status<>'resolved' or feedback_row.resolution_id<>resolution or feedback_row.review_state<>'pending' then return jsonb_build_object('error','invalid_transition'); end if;
        update public.feedback set reviewed_by=actor_id,review_state=input->>'decision' where id=feedback_row.id;
        if input->>'decision'='accepted' and feedback_row.decision='reopen_requested' then
          select * into rule from public.routing_rules where village_id=village and category=issue.category;
          update public.issues set status='reopened',acknowledged_at=null,resolved_at=null,assigned_team_id=null,assigned_user_id=null,
            ack_due_at=now()+make_interval(hours=>coalesce(rule.acknowledgement_hours,24)),
            resolution_due_at=now()+make_interval(hours=>coalesce(rule.resolution_hours,168)) where id=issue.id;
        end if;
        update public.issues set version=version+1 where id=issue.id returning * into issue;
        insert into public.issue_events(village_id,issue_id,actor_id,kind,from_status,to_status,internal_note,version_after)
        values(village,issue.id,actor_id,'feedback_review','resolved',issue.status,input->>'reason',issue.version);
        insert into public.notifications(user_id,village_id,issue_id,kind,message_key)
        values(feedback_row.user_id,village,issue.id,'workflow_changed','notifications.workflow_changed');
        result:=jsonb_build_object('issue_id',issue.id,'version',issue.version,'status',issue.status);
      end if;
    when 'admin_resolve' then
      select * into issue from public.issues where village_id=village and id=(input->>'issue_id')::uuid for update;
      if not found then return jsonb_build_object('error','not_found'); end if;
      if issue.version<>(input->>'expected_version')::int then return jsonb_build_object('error','stale_version'); end if;
      if issue.status<>'in_progress' then return jsonb_build_object('error','invalid_transition'); end if;
      select coalesce(array_agg(value::uuid order by value::uuid),'{}') into evidence from jsonb_array_elements_text(input->'media_ids');
      if cardinality(evidence)>3 or cardinality(evidence)<>(select count(distinct x) from unnest(evidence)x) then
        return jsonb_build_object('error','invalid_media');
      end if;
      if cardinality(evidence)=0 and (member_role<>'admin' or nullif(btrim(input->>'exception_reason'),'') is null) then
        return jsonb_build_object('error','invalid_media');
      end if;
      perform 1 from public.media m where m.id=any(evidence) and m.village_id=village and m.uploader_id=actor_id
        and m.state='reserved' and m.purpose='resolution' and m.expires_at>clock_timestamp() order by m.id for update;
      get diagnostics n=row_count;
      if n<>cardinality(evidence) then return jsonb_build_object('error','invalid_media'); end if;
      if preparing then
        select jsonb_build_object('media',coalesce(jsonb_agg(jsonb_build_object('media_id',id,'storage_path',storage_path,
          'mime_type',mime_type,'byte_size',byte_size)),'[]')) into result from public.media where id=any(evidence);
        return jsonb_build_object('data',result);
      end if;
      if exists(select from unnest(evidence) x where coalesce(verified_media->>x::text,'') !~ '^[0-9a-f]{64}$') then
        return jsonb_build_object('error','invalid_media');
      end if;
      insert into public.resolutions(village_id,issue_id,resolved_by,action_summary)
        values(village,issue.id,actor_id,input->>'action_summary') returning id into resolution;
      update public.media set resolution_id=resolution,state='attached',sha256=verified_media->>id::text where id=any(evidence);
      update public.issues set status='resolved',resolved_at=now(),version=version+1 where id=issue.id returning * into issue;
      insert into public.issue_events(village_id,issue_id,actor_id,kind,from_status,to_status,public_note,internal_note,version_after)
      values(village,issue.id,actor_id,'resolved','in_progress','resolved',input->>'action_summary' ||
        case when cardinality(evidence)=0 then ' (Evidence exception approved)' else '' end,input->>'exception_reason',issue.version);
      insert into public.notifications(user_id,village_id,issue_id,kind,message_key)
      select distinct reporter_id,village,issue.id,'workflow_changed','notifications.workflow_changed' from public.reports where issue_id=issue.id;
      target:=issue.id;
      result:=jsonb_build_object('issue_id',target,'version',issue.version,'status','resolved','resolution_id',resolution);
    when 'admin_routing_list' then
      select jsonb_build_object('items',coalesce(jsonb_agg(to_jsonb(r)-array['village_id','created_at','updated_at'] order by category),'[]'))
      into result from public.routing_rules r where r.village_id=village;
    when 'admin_team_set' then
      target := coalesce((input->>'id')::uuid,gen_random_uuid());
      if input ? 'id' then
        update public.service_teams set name_en=input->>'name_en', name_ta=input->>'name_ta',active=(input->>'active')::boolean
        where village_id=village and id=target;
        if not found then return jsonb_build_object('error','not_found'); end if;
      else
        insert into public.service_teams(id,village_id,name_en,name_ta,active)
        values(target,village,input->>'name_en',input->>'name_ta',(input->>'active')::boolean);
      end if;
      result := input || jsonb_build_object('id',target);
    when 'admin_routing_set' then
      target := (input->>'team_id')::uuid;
      if target is not null then
        perform 1 from public.service_teams where id=target and village_id=village and active for share;
        if not found then return jsonb_build_object('error','not_found'); end if;
      end if;
      insert into public.routing_rules(village_id,category,team_id,acknowledgement_hours,resolution_hours)
      values(village,(input->>'category')::public.issue_category,target,(input->>'acknowledgement_hours')::int,(input->>'resolution_hours')::int)
      on conflict(village_id,category) do update set team_id=excluded.team_id,
      acknowledgement_hours=excluded.acknowledgement_hours,resolution_hours=excluded.resolution_hours;
      result := input;
    when 'notifications_list' then
      if input ? 'cursor' then
        select * into entry from public.notifications n where n.id=(input->>'cursor')::uuid
          and n.user_id=actor_id and n.village_id=village;
        if not found then return jsonb_build_object('error','invalid_request'); end if;
      end if;
      with page as (
        select id,kind,message_key,safe_params,issue_id,read_at,created_at from public.notifications n
        where n.user_id=actor_id and n.village_id=village and
          (entry.id is null or (n.created_at,n.id)<(entry.created_at,entry.id))
        order by created_at desc,id desc limit page_size+1
      ), shown as (select * from page order by created_at desc,id desc limit page_size)
      select jsonb_build_object('items',coalesce(jsonb_agg(to_jsonb(shown) order by created_at desc,id desc),'[]'),
        'next_cursor',case when (select count(*) from page)>page_size then
        (select id from shown order by created_at,id limit 1) end) into result from shown;
    when 'notification_read' then
      update public.notifications n set read_at=coalesce(n.read_at,now())
      where n.id=(input->>'notification_id')::uuid and n.village_id=village and n.user_id=actor_id returning n.* into entry;
      if not found then return jsonb_build_object('error','not_found'); end if;
      target := entry.id;
      result := jsonb_build_object('id',target,'read_at',entry.read_at);
    when 'admin_analytics' then
      if (input->>'from')::timestamptz >= (input->>'to')::timestamptz then return jsonb_build_object('error','invalid_request'); end if;
      with filtered as (
        select i.*,civic_private.issue_overdue(i) as overdue from public.issues i where i.village_id=village
          and i.created_at >= (input->>'from')::timestamptz and i.created_at < (input->>'to')::timestamptz
          and (not input ? 'category' or i.category=(input->>'category')::public.issue_category)
          and i.status not in ('merged','rejected')
      ), categories as (select category,count(*) from filtered group by category order by category),
      statuses as (select status,count(*) from filtered group by status order by status),
      cells as (
        select round(extensions.st_y(location::extensions.geometry)::numeric,3) as lat,
          round(extensions.st_x(location::extensions.geometry)::numeric,3) as lng,count(*)
        from filtered where public_visible group by 1,2 order by 1,2
      )
      select jsonb_build_object('total',count(*),'open',count(*) filter(where status not in ('resolved','referred')),
        'resolved',count(*) filter(where status='resolved'),'overdue',count(*) filter(where overdue),
        'median_ack_hours',percentile_cont(0.5) within group(order by extract(epoch from acknowledged_at-created_at)/3600),
        'median_resolution_hours',percentile_cont(0.5) within group(order by extract(epoch from resolved_at-created_at)/3600),
        'by_category',coalesce((select jsonb_agg(to_jsonb(c)) from categories c),'[]'),
        'by_status',coalesce((select jsonb_agg(to_jsonb(s)) from statuses s),'[]'),
        'hotspots',coalesce((select jsonb_agg(to_jsonb(c)) from cells c),'[]')) into result from filtered;
    else return jsonb_build_object('error','invalid_request');
  end case;
  if action_name in ('admin_team_set','admin_routing_set','notification_read','admin_resolve','feedback_create','admin_feedback_decide','vote_set','admin_duplicate_decide') then
    insert into public.request_receipts values(actor_id,action_name,operation_id,payload_hash,
      jsonb_build_object('data',result,'village_id',village),now());
    insert into public.audit_log(village_id,actor_id,action,entity_id,request_id)
      values(village,actor_id,action_name,coalesce(target,village),operation_id);
  end if;
  return jsonb_build_object('data',result);
exception when invalid_text_representation or numeric_value_out_of_range or check_violation then
  return jsonb_build_object('error','invalid_request');
end;
$$;
revoke all on function public.civic_operations(uuid,text,uuid,jsonb,text,jsonb) from public, anon, authenticated;
grant execute on function public.civic_operations(uuid,text,uuid,jsonb,text,jsonb) to service_role;
