-- Stage 4 uses the existing API envelope. These invoker functions are service-only.
create function civic_private.issue_overdue(i public.issues)
returns boolean language sql stable set search_path = ''
as $$
  select i.status not in ('resolved', 'rejected', 'referred', 'merged')
    and (i.resolution_due_at <= statement_timestamp()
      or (i.acknowledged_at is null and i.ack_due_at <= statement_timestamp()));
$$;

create function civic_private.issue_summary(i public.issues, viewer uuid)
returns jsonb language sql stable set search_path = '' set timezone = 'UTC'
as $$
  select jsonb_build_object(
    'issue_id', i.id, 'reference', i.reference, 'category', i.category,
    'title', i.title, 'status', i.status, 'priority', coalesce(i.official_priority, i.suggested_priority),
    'report_count', (select count(*) from public.reports r where r.issue_id = i.id and r.village_id = i.village_id),
    'vote_count', (select count(*) from public.votes v where v.issue_id = i.id and v.village_id = i.village_id),
    'supported_by_me', exists(select 1 from public.votes v where v.issue_id = i.id and v.village_id = i.village_id and v.user_id = viewer),
    'overdue', civic_private.issue_overdue(i), 'created_at', i.created_at, 'updated_at', i.updated_at,
    -- No public-coordinate approval field exists. Keep exact coordinates private.
    'approximate_location', null, 'version', i.version
  );
$$;

create function civic_private.report_view(r public.reports, i public.issues, viewer uuid)
returns jsonb language sql stable set search_path = '' set timezone = 'UTC'
as $$
  select jsonb_build_object(
    'report_id', r.id, 'reference', r.reference, 'issue', civic_private.issue_summary(i, viewer),
    'ai_status', r.ai_status, 'description', r.description, 'visibility', r.visibility,
    'location', jsonb_build_object(
      'lat', extensions.st_y(r.location::extensions.geometry),
      'lng', extensions.st_x(r.location::extensions.geometry),
      'accuracy_m', r.accuracy_m, 'source', r.location_source, 'landmark', r.landmark
    ),
    'media_ids', coalesce((select jsonb_agg(m.id order by m.created_at, m.id)
      from public.media m where m.report_id = r.id and m.village_id = r.village_id and m.state = 'attached'), '[]'),
    'created_at', r.created_at
  );
$$;

create function civic_private.issue_timeline(i public.issues, staff_view boolean)
returns jsonb language sql stable set search_path = '' set timezone = 'UTC'
as $$
  select coalesce(jsonb_agg(
    jsonb_build_object('id', e.id, 'kind', e.kind, 'from_status', e.from_status,
      'to_status', e.to_status, 'public_note', e.public_note, 'created_at', e.created_at)
    || case when staff_view then jsonb_build_object('internal_note', e.internal_note) else '{}'::jsonb end
    order by e.created_at, e.version_after, e.id), '[]')
  from public.issue_events e where e.issue_id = i.id and e.village_id = i.village_id;
$$;

create function civic_private.recommended_team(
  village uuid, category public.issue_category, point extensions.geography
)
returns text language sql stable set search_path = ''
as $$
  select t.name_en || ' / ' || t.name_ta || ' (' || t.id || ')'
  from public.routing_rules r
  join public.service_teams t on t.village_id = r.village_id and t.id = r.team_id and t.active
  join public.villages v on v.id = r.village_id and v.active
  where r.village_id = $1 and r.category = $2
    and (v.boundary is null or extensions.st_covers(v.boundary, $3));
$$;

create function public.civic_report_action(
  actor_id uuid, action_name text, operation_id uuid, input jsonb,
  payload_hash text default null, verified_media jsonb default '{}', ai_enabled boolean default false
)
returns jsonb language plpgsql set search_path = '' set timezone = 'UTC'
as $$
declare
  actor alias for actor_id;
  action alias for action_name;
  village uuid;
  member_role public.member_role;
  staff boolean;
  i public.issues;
  r public.reports;
  media_row public.media;
  receipt public.request_receipts;
  resolution public.resolutions;
  rule public.routing_rules;
  point extensions.geography;
  category_value public.issue_category;
  next_status public.issue_status;
  old_status public.issue_status;
  team uuid;
  assignee uuid;
  picked_team text;
  internal_note text;
  public_note text;
  reason text;
  outside_boundary boolean;
  ai_state public.ai_status;
  severity int;
  score int;
  image_ids uuid[];
  image_count int;
  result jsonb;
  saved_entity uuid;
  receipt_id uuid;
  count_limit int := least(50, greatest(1, coalesce((input->>'limit')::int, 20)));
  cursor_payload jsonb;
  cursor_time timestamptz;
  cursor_id uuid;
  window_size interval;
  quota int;
  attempts int;
  clock_time timestamptz;
begin
  if actor is null or operation_id is null or action is null or action not in (
    'report_create', 'report_media_prepare', 'upload_reserve', 'media_read',
    'my_reports', 'my_report_get', 'issue_get',
    'admin_issues', 'admin_issue_get', 'admin_review', 'admin_assign', 'admin_transition'
  ) then return jsonb_build_object('error','invalid_request'); end if;

  if action in ('report_create','upload_reserve','admin_review','admin_assign','admin_transition') then
    -- The same advisory-lock key as civic_auth_action serializes actor writes.
    perform pg_advisory_xact_lock(hashtextextended(actor::text, 0));
  end if;
  select m.village_id, m.role into village, member_role
  from public.memberships m join public.villages v on v.id = m.village_id
  where m.user_id = actor and m.active and v.active
  for share of m, v;
  if not found then return jsonb_build_object('error','forbidden'); end if;
  clock_time := clock_timestamp();
  staff := member_role in ('staff','admin');
  if action like 'admin_%' and not staff then
    return jsonb_build_object('error','forbidden');
  end if;
  if action = 'upload_reserve' and input->>'purpose' = 'resolution' and not staff then
    return jsonb_build_object('error','forbidden');
  end if;

  if action in ('report_create','report_media_prepare','upload_reserve','admin_review','admin_assign','admin_transition') then
    if payload_hash is null or payload_hash !~ '^[0-9a-f]{64}$' then
      return jsonb_build_object('error','invalid_request');
    end if;
    select q.* into receipt from public.request_receipts q
    where q.actor_id = actor and q.request_id = operation_id
      and q.action = case when civic_report_action.action_name = 'report_media_prepare' then 'report_create' else civic_report_action.action_name end;
    if found then
      if (receipt.response->>'village_id')::uuid is distinct from village then
        return jsonb_build_object('error','forbidden');
      end if;
      if receipt.request_hash <> payload_hash then
        return jsonb_build_object('error','request_conflict');
      end if;
      if action = 'report_media_prepare' then
        return jsonb_build_object('data', jsonb_build_object('receipt', receipt.response->'data'));
      end if;
      if action = 'upload_reserve' then
        receipt_id := (receipt.response->'data'->>'media_id')::uuid;
        if not exists (select 1 from public.media d where d.id = receipt_id and d.village_id = village
          and d.uploader_id = actor and d.state = 'reserved' and d.expires_at > clock_time) then
          return jsonb_build_object('error','request_conflict');
        end if;
        select jsonb_build_object('media_id', d.id, 'storage_path', d.storage_path, 'expires_at', d.expires_at)
          into result from public.media d where d.id = receipt_id;
        return jsonb_build_object('data', result);
      end if;
      return jsonb_build_object('data', receipt.response->'data');
    end if;
  end if;

  if action in ('my_reports','admin_issues') and input ? 'cursor' then
    begin
      cursor_payload := convert_from(decode(input->>'cursor', 'base64'), 'UTF8')::jsonb;
      cursor_time := (cursor_payload->>0)::timestamptz;
      cursor_id := (cursor_payload->>1)::uuid;
      if jsonb_typeof(cursor_payload) <> 'array' or jsonb_array_length(cursor_payload) <> 5
        or cursor_time is null or not isfinite(cursor_time) or cursor_id is null
        or cursor_payload->>2 is distinct from action
        or cursor_payload->>3 is distinct from village::text
        or cursor_payload->>4 is distinct from actor::text then
        return jsonb_build_object('error','invalid_request');
      end if;
    exception when data_exception then
      return jsonb_build_object('error','invalid_request');
    end;
  end if;

  if action = 'my_reports' then
    with page as (
      select rr.id, rr.created_at, civic_private.report_view(rr, ii, actor) as item
      from public.reports rr join public.issues ii on ii.id = rr.issue_id and ii.village_id = rr.village_id
      where rr.village_id = village and rr.reporter_id = actor
        and (cursor_time is null or (rr.created_at, rr.id) < (cursor_time, cursor_id))
      order by rr.created_at desc, rr.id desc limit count_limit + 1
    ), visible as (select * from page order by created_at desc, id desc limit count_limit)
    select jsonb_build_object('items', coalesce(jsonb_agg(item order by created_at desc, id desc), '[]'),
      'next_cursor', case when (select count(*) from page) > count_limit then
        (select replace(encode(convert_to(jsonb_build_array(created_at,id,action,village,actor)::text, 'UTF8'), 'base64'), E'\n', '')
          from visible order by created_at, id limit 1) end)
    into result from visible;
  elsif action = 'admin_issues' then
    with page as (
      select ii.id, ii.updated_at, civic_private.issue_summary(ii,actor) as item
      from public.issues ii where ii.village_id = village
        and (not input ? 'category' or ii.category = (input->>'category')::public.issue_category)
        and (not input ? 'status' or ii.status = (input->>'status')::public.issue_status)
        and (not input ? 'priority' or coalesce(ii.official_priority,ii.suggested_priority) = (input->>'priority')::public.issue_priority)
        and (not input ? 'overdue' or civic_private.issue_overdue(ii) = (input->>'overdue')::boolean)
        and (cursor_time is null or (ii.updated_at, ii.id) < (cursor_time, cursor_id))
      order by ii.updated_at desc, ii.id desc limit count_limit + 1
    ), visible as (select * from page order by updated_at desc, id desc limit count_limit)
    select jsonb_build_object('items', coalesce(jsonb_agg(item order by updated_at desc, id desc), '[]'),
      'next_cursor', case when (select count(*) from page) > count_limit then
        (select replace(encode(convert_to(jsonb_build_array(updated_at,id,action,village,actor)::text, 'UTF8'), 'base64'), E'\n', '')
          from visible order by updated_at, id limit 1) end)
    into result from visible;
  elsif action = 'my_report_get' then
    select rr.* into r from public.reports rr where rr.id = (input->>'report_id')::uuid
      and rr.village_id = village and rr.reporter_id = actor;
    if not found then return jsonb_build_object('error','not_found'); end if;
    select ii.* into strict i from public.issues ii where ii.id = r.issue_id and ii.village_id = village;
    select rr.* into resolution from public.resolutions rr where rr.issue_id = i.id and rr.village_id = village
      order by rr.created_at desc, rr.id desc limit 1;
    result := jsonb_build_object('report', civic_private.report_view(r,i,actor),
      'timeline', civic_private.issue_timeline(i,false),
      -- Until redacted resolution media can be recorded, share summary only.
      'resolution', case when resolution.id is not null then
        jsonb_build_object('id', resolution.id, 'summary', resolution.action_summary, 'media_ids','[]'::jsonb) end);
  elsif action = 'issue_get' then
    select ii.* into i from public.issues ii where ii.id = (input->>'issue_id')::uuid
      and ii.village_id = village and ii.public_visible and ii.status not in ('rejected','merged');
    if not found then return jsonb_build_object('error','not_found'); end if;
    result := jsonb_build_object('issue',civic_private.issue_summary(i,actor), 'public_summary',i.public_summary,
      'timeline',civic_private.issue_timeline(i,false),
      'resolution_summary',case when i.status = 'resolved' then (
        select rr.action_summary from public.resolutions rr where rr.issue_id=i.id and rr.village_id=village
        order by rr.created_at desc, rr.id desc limit 1) end);
  elsif action = 'admin_issue_get' then
    select ii.* into i from public.issues ii where ii.id = (input->>'issue_id')::uuid and ii.village_id = village;
    if not found then return jsonb_build_object('error','not_found'); end if;
    select rr.* into r from public.reports rr where rr.issue_id=i.id and rr.village_id=village
      order by rr.created_at, rr.id limit 1;
    result := jsonb_build_object(
      'issue',civic_private.issue_summary(i,actor), 'exact_location',jsonb_build_object(
        'lat',extensions.st_y(i.location::extensions.geometry),'lng',extensions.st_x(i.location::extensions.geometry),
        'accuracy_m',r.accuracy_m,'source',coalesce(r.location_source,'manual'),'landmark',i.landmark),
      'public_visible',i.public_visible,'public_summary',i.public_summary,
      'assigned_team_id',i.assigned_team_id,'assigned_user_id',i.assigned_user_id,
      'ack_due_at',i.ack_due_at,'resolution_due_at',i.resolution_due_at,
      'official_priority',i.official_priority,'suggested_priority',i.suggested_priority,
      'priority_score',i.priority_score,'verified_severity',i.verified_severity,
      'reports',coalesce((select jsonb_agg(civic_private.report_view(rr,i,actor) ||
        case when rr.visibility='named' and p.display_name is not null
          then jsonb_build_object('reporter_display_name',p.display_name) else '{}'::jsonb end
        order by rr.created_at,rr.id)
        from public.reports rr left join public.profiles p on p.user_id=rr.reporter_id and rr.visibility='named'
        where rr.issue_id=i.id and rr.village_id=village),'[]'),
      'ai_results',coalesce((select jsonb_agg(jsonb_build_object(
        'report_id',a.report_id,'ai_status',rr.ai_status,'category_suggestion',a.category_suggestion,
        'severity_suggestion',a.severity_suggestion,'explanation',a.explanation,'review_flags',a.review_flags,
        'suggested_priority',i.suggested_priority,'priority_score',i.priority_score,
        'model_id',a.model_id,'processed_at',a.processed_at) order by a.report_id)
        from public.ai_results a join public.reports rr on rr.id=a.report_id where rr.issue_id=i.id and rr.village_id=village),'[]'),
      'candidates',coalesce((select jsonb_agg(jsonb_build_object(
        'candidate_issue_id',d.candidate_issue_id,'candidate_report_id',d.candidate_report_id,
        'distance_m',d.distance_m,'text_similarity',d.text_similarity,'image_similarity',d.image_similarity,
        'score',d.score,'decision',d.decision) order by d.score desc,d.candidate_issue_id)
        from public.duplicate_candidates d join public.reports rr on rr.id=d.report_id
        join public.issues target on target.id=d.candidate_issue_id and target.village_id=village
        where rr.issue_id=i.id and rr.village_id=village),'[]'),
      'events',civic_private.issue_timeline(i,true),
      'feedback',coalesce((select jsonb_agg(jsonb_build_object(
        'id',f.id,'resolution_id',f.resolution_id,'rating',f.rating,'decision',f.decision,
        'comment',f.comment,'review_state',f.review_state,'created_at',f.created_at) order by f.created_at,f.id)
        from public.feedback f where f.issue_id=i.id and f.village_id=village),'[]')
    );
  elsif action = 'media_read' then
    select d.* into media_row from public.media d where d.id=(input->>'media_id')::uuid and d.village_id=village
      and d.state='attached' and (staff or exists (
        select 1 from public.reports rr where rr.id=d.report_id and rr.village_id=village and rr.reporter_id=actor));
    if not found then return jsonb_build_object('error','not_found'); end if;
    result := jsonb_build_object('storage_path',media_row.storage_path);
  end if;
  if result is not null then return jsonb_build_object('data',result); end if;

  -- Count by actor and action. Reservation quotas also cap abandoned uploads.
  window_size := case when action in ('report_create','upload_reserve') then interval '1 hour' else interval '15 minutes' end;
  quota := case action when 'report_create' then 10 when 'upload_reserve' then 30 else 60 end;
  insert into civic_private.auth_write_limits as l(actor_id,action,window_start,attempts)
  values (actor,action,clock_time,1)
  on conflict on constraint auth_write_limits_pkey do update set
    window_start=case when l.window_start<=clock_time-window_size then clock_time else l.window_start end,
    attempts=case when l.window_start<=clock_time-window_size then 1 else least(l.attempts+1,61) end
  returning l.attempts into attempts;
  if attempts>quota then return jsonb_build_object('error','rate_limited'); end if;

  if action in ('report_create','report_media_prepare') then
    select coalesce(array_agg(value::uuid order by value::uuid),'{}') into image_ids
      from jsonb_array_elements_text(input->'media_ids');
    image_count := cardinality(image_ids);
    if image_count > 3 or (select count(distinct id) from unnest(image_ids) as ids(id)) <> image_count then
      return jsonb_build_object('error','invalid_request');
    end if;
    if action = 'report_media_prepare' then
      select coalesce(jsonb_agg(jsonb_build_object(
        'media_id',d.id,'storage_path',d.storage_path,'mime_type',d.mime_type,'byte_size',d.byte_size
      ) order by d.id),'[]') into result from public.media d
      where d.id=any(image_ids) and d.village_id=village and d.uploader_id=actor
        and d.state='reserved' and d.purpose='report' and d.expires_at>clock_time;
      if jsonb_array_length(result) <> image_count then return jsonb_build_object('error','invalid_media'); end if;
      return jsonb_build_object('data',jsonb_build_object('media',result));
    end if;
  end if;

  if action = 'upload_reserve' then
    media_row.id := gen_random_uuid();
    insert into public.media (id,village_id,uploader_id,storage_path,mime_type,byte_size,purpose)
    values(media_row.id,village,actor,village::text||'/'||actor::text||'/'||media_row.id::text||
      case input->>'mime_type' when 'image/jpeg' then '.jpg' when 'image/png' then '.png' else '.webp' end,
      input->>'mime_type',(input->>'byte_size')::int,input->>'purpose') returning * into media_row;
    saved_entity := media_row.id;
    result := jsonb_build_object('media_id',media_row.id,'storage_path',media_row.storage_path,'expires_at',media_row.expires_at);
  elsif action = 'report_create' then
    perform 1 from public.media d where d.id=any(image_ids) and d.village_id=village and d.uploader_id=actor
      and d.state='reserved' and d.purpose='report' and d.expires_at>clock_time order by d.id for update;
    get diagnostics attempts = row_count;
    if attempts <> image_count or exists (
      select 1 from unnest(image_ids) as ids(id) where coalesce(verified_media->>id::text,'') !~ '^[0-9a-f]{64}$'
    ) then return jsonb_build_object('error','invalid_media'); end if;

    category_value := (input->>'category')::public.issue_category;
    point := extensions.st_setsrid(extensions.st_makepoint(
      (input->'location'->>'lng')::double precision,(input->'location'->>'lat')::double precision
    ),4326)::extensions.geography;
    select v.boundary is not null and not extensions.st_covers(v.boundary,point)
      into outside_boundary from public.villages v where v.id=village;
    select rr.* into rule from public.routing_rules rr where rr.village_id=village and rr.category=category_value;
    picked_team := civic_private.recommended_team(village,category_value,point);
    severity := (input->>'user_severity')::int;
    score := 12 * coalesce(severity,2);
    ai_state := case when ai_enabled and (input->>'ai_consent')::boolean then 'pending' else 'disabled' end;
    for collision_attempt in 1..5 loop
      insert into public.issues (village_id,reference,category,title,location,landmark,suggested_priority,
        priority_score,ack_due_at,resolution_due_at)
      values(village,'I-'||upper(left(replace(gen_random_uuid()::text,'-',''),12)),category_value,
        initcap(replace(category_value::text,'_',' ')),point,input->'location'->>'landmark',
        case when score<35 then 'low'::public.issue_priority when score<55 then 'medium' else 'high' end,score,
        clock_time+make_interval(hours=>coalesce(rule.acknowledgement_hours,24)),
        clock_time+make_interval(hours=>coalesce(rule.resolution_hours,168)))
      on conflict(reference) do nothing returning * into i;
      exit when found;
    end loop;
    if i.id is null then raise exception 'Issue reference allocation failed'; end if;
    for collision_attempt in 1..5 loop
      insert into public.reports (issue_id,village_id,reporter_id,reference,client_request_id,category,description,
        visibility,location,accuracy_m,location_source,landmark,user_severity,ai_status,ai_consent,source_language)
      values (i.id,village,actor,'R-'||upper(left(replace(gen_random_uuid()::text,'-',''),12)),operation_id,
        category_value,input->>'description',(input->>'visibility')::public.report_visibility,point,
        (input->'location'->>'accuracy_m')::double precision,input->'location'->>'source',input->'location'->>'landmark',
        severity,ai_state,(input->>'ai_consent')::boolean,input->>'source_language')
      on conflict(reference) do nothing returning * into r;
      exit when found;
    end loop;
    if r.id is null then raise exception 'Report reference allocation failed'; end if;
    update public.media d set state='attached',report_id=r.id,sha256=verified_media->>d.id::text
      where d.id=any(image_ids) and d.village_id=village;
    if ai_state='pending' then insert into public.ai_jobs (report_id) values(r.id); end if;
    insert into public.issue_events(issue_id,village_id,actor_id,kind,to_status,internal_note,version_after)
    values(i.id,village,actor,'received','received',case
      when outside_boundary then 'Outside the village boundary. Review for referral.'
      when picked_team is not null then 'Suggested routing: '||picked_team
      else 'No eligible team. Review without assignment.' end,i.version);
    saved_entity := r.id;
    result := jsonb_build_object('report_id',r.id,'reference',r.reference,'issue_id',i.id,
      'issue_reference',i.reference,'status',i.status,'ai_status',r.ai_status);
  else
    select ii.* into i from public.issues ii where ii.id=(input->>'issue_id')::uuid
      and ii.village_id=village for update;
    if not found then return jsonb_build_object('error','not_found'); end if;
    if i.version is distinct from (input->>'expected_version')::int then
      return jsonb_build_object('error','stale_version');
    end if;
    old_status := i.status;
    next_status := i.status;
    reason := input->>'reason';
    internal_note := nullif(concat_ws(E'\n',reason,input->>'internal_note',input->>'referral_details'),'');
    public_note := nullif(btrim(regexp_replace(input->>'public_note','[[:cntrl:]]',' ','g')),'');
    if action='admin_review' then
      if i.status not in ('received','under_review') then return jsonb_build_object('error','invalid_transition'); end if;
      next_status := 'under_review';
      category_value := (input->>'category')::public.issue_category;
      severity := (input->>'verified_severity')::int;
      score := least(100, 12 * coalesce(severity,i.suggested_severity,
        (select rr.user_severity from public.reports rr where rr.issue_id=i.id and rr.village_id=village
          order by rr.created_at,rr.id limit 1),2)
        + least(15,3*(select count(*) from public.votes vv
          join public.memberships mm on mm.user_id=vv.user_id and mm.village_id=village and mm.active
          where vv.issue_id=i.id and vv.village_id=village and not exists(
            select 1 from public.reports rr where rr.issue_id=i.id and rr.village_id=village and rr.reporter_id=vv.user_id)))
        + least(10,2*greatest(0,(select count(distinct rr.reporter_id) from public.reports rr where rr.issue_id=i.id and rr.village_id=village)-1))
        + least(15,greatest(0,floor(extract(epoch from clock_time-i.created_at)/86400)*3)));
      picked_team := civic_private.recommended_team(village,category_value,i.location);
      internal_note := concat_ws(E'\n',internal_note,case when picked_team is not null
        then 'Suggested routing: '||picked_team else 'No eligible team. Review without assignment.' end);
      update public.issues ii set status=next_status,category=category_value,
        title=initcap(replace(category_value::text,'_',' ')),
        public_summary=nullif(btrim(regexp_replace(input->>'public_summary','[[:cntrl:]]',' ','g')),''),
        public_visible=(input->>'public_visible')::boolean, verified_severity=severity,
        official_priority=(input->>'official_priority')::public.issue_priority,
        priority_score=score,suggested_priority=case when severity=5 or i.suggested_severity=5 or score>=75
          then 'urgent'::public.issue_priority when score>=55 then 'high' when score>=35 then 'medium' else 'low' end,
        acknowledged_at=coalesce(ii.acknowledged_at,clock_time),version=ii.version+1
        where ii.id=i.id returning * into i;
    elsif action='admin_assign' then
      if i.status not in ('under_review','assigned','in_progress') then
        return jsonb_build_object('error','invalid_transition');
      end if;
      team := (input->>'team_id')::uuid;
      assignee := (input->>'user_id')::uuid;
      perform 1 from public.service_teams t where t.id=team and t.village_id=village and t.active for share;
      if not found then return jsonb_build_object('error','not_found'); end if;
      if assignee is not null then
        perform 1 from public.memberships a where a.user_id=assignee and a.village_id=village
          and a.active and a.role in ('staff','admin') for share;
        if not found then return jsonb_build_object('error','not_found'); end if;
      end if;
      if internal_note is null and civic_private.recommended_team(village,i.category,i.location) is not null
        and exists(select 1 from public.routing_rules rr where rr.village_id=village
          and rr.category=i.category and rr.team_id is distinct from team) then
        return jsonb_build_object('error','invalid_request');
      end if;
      if i.status='under_review' then next_status := 'assigned'; end if;
      update public.issues ii set status=next_status,assigned_team_id=team,assigned_user_id=assignee,
        version=ii.version+1 where ii.id=i.id returning * into i;
    else
      next_status := (input->>'to_status')::public.issue_status;
      if not (
        (i.status='received' and next_status='under_review') or
        (i.status='under_review' and next_status in ('rejected','referred')) or
        (i.status='assigned' and next_status in ('in_progress','under_review','referred')) or
        (i.status='in_progress' and next_status in ('under_review','referred')) or
        (i.status='resolved' and next_status='reopened') or
        (i.status in ('reopened','referred') and next_status='under_review') or
        (i.status='rejected' and next_status='under_review' and member_role='admin')
      ) then return jsonb_build_object('error','invalid_transition'); end if;
      if next_status='referred' and nullif(btrim(input->>'referral_details'),'') is null then
        return jsonb_build_object('error','invalid_request');
      end if;
      if next_status='reopened' then
        select rr.* into rule from public.routing_rules rr where rr.village_id=village and rr.category=i.category;
      end if;
      update public.issues ii set status=next_status, version=ii.version+1,
        acknowledged_at=case when next_status='reopened' then null
          when next_status='under_review' then coalesce(ii.acknowledged_at,clock_time) else ii.acknowledged_at end,
        ack_due_at=case when next_status='reopened' then clock_time+make_interval(hours=>coalesce(rule.acknowledgement_hours,24)) else ii.ack_due_at end,
        resolution_due_at=case when next_status='reopened' then clock_time+make_interval(hours=>coalesce(rule.resolution_hours,168)) else ii.resolution_due_at end,
        resolved_at=case when next_status='reopened' then null else ii.resolved_at end,
        assigned_team_id=case when next_status in ('under_review','reopened','referred') then null else ii.assigned_team_id end,
        assigned_user_id=case when next_status in ('under_review','reopened','referred') then null else ii.assigned_user_id end,
        public_visible=case when next_status='rejected' then false else ii.public_visible end
        where ii.id=i.id returning * into i;
    end if;
    insert into public.issue_events(issue_id,village_id,actor_id,kind,from_status,to_status,public_note,internal_note,version_after)
    values(i.id,village,actor,action,old_status,i.status,public_note,internal_note,i.version);
    insert into public.notifications(user_id,village_id,issue_id,kind,message_key,safe_params)
    select distinct rr.reporter_id,village,i.id,'workflow_changed','notifications.workflow_changed',
      jsonb_build_object('reference',i.reference,'status',i.status)
    from public.reports rr join public.memberships mem on mem.user_id=rr.reporter_id and mem.village_id=village and mem.active
    where rr.issue_id=i.id and rr.village_id=village;
    saved_entity := i.id;
    result := jsonb_build_object('issue_id',i.id,'version',i.version,'status',i.status);
  end if;

  insert into public.audit_log(village_id,actor_id,action,entity_id,request_id,safe_metadata)
  values(village,actor,action,saved_entity,operation_id,
    case when action like 'admin_%' then jsonb_build_object('from_status',old_status,'to_status',i.status,'version',i.version)
      else '{}'::jsonb end);
  insert into public.request_receipts(actor_id,action,request_id,request_hash,response)
  values(actor,action,operation_id,payload_hash,jsonb_build_object('village_id',village,'data',
    case when action='upload_reserve' then result-'expires_at' else result end));
  return jsonb_build_object('data',result);
end;
$$;

revoke all on function civic_private.issue_overdue(public.issues),
  civic_private.issue_summary(public.issues,uuid),
  civic_private.report_view(public.reports,public.issues,uuid),
  civic_private.issue_timeline(public.issues,boolean),
  civic_private.recommended_team(uuid,public.issue_category,extensions.geography),
  public.civic_report_action(uuid,text,uuid,jsonb,text,jsonb,boolean)
from public, anon, authenticated, service_role;

grant execute on function civic_private.issue_overdue(public.issues),
  civic_private.issue_summary(public.issues,uuid),
  civic_private.report_view(public.reports,public.issues,uuid),
  civic_private.issue_timeline(public.issues,boolean),
  civic_private.recommended_team(uuid,public.issue_category,extensions.geography),
  public.civic_report_action(uuid,text,uuid,jsonb,text,jsonb,boolean)
to service_role;
