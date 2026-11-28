create extension if not exists postgis with schema extensions;
create extension if not exists vector with schema extensions;

create type public.member_role as enum ('resident', 'staff', 'admin');
create type public.issue_category as enum ('roads', 'streetlights', 'waste', 'water_supply', 'drainage', 'other');
create type public.issue_status as enum (
  'received', 'under_review', 'assigned', 'in_progress', 'resolved',
  'reopened', 'referred', 'rejected', 'merged'
);
create type public.issue_priority as enum ('low', 'medium', 'high', 'urgent');
create type public.ai_status as enum ('pending', 'processing', 'completed', 'failed', 'disabled');
create type public.report_visibility as enum ('anonymous', 'named');

create table public.villages (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name_en text not null,
  name_ta text not null,
  active boolean not null default true,
  center_lat double precision not null check (center_lat between -90 and 90),
  center_lng double precision not null check (center_lng between -180 and 180),
  enrollment_code_hash text not null,
  boundary extensions.geography(MultiPolygon, 4326),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.profiles (
  user_id uuid primary key references auth.users (id),
  display_name text not null check (length(btrim(display_name)) > 0),
  preferred_language text not null default 'en' check (preferred_language in ('en', 'ta')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.memberships (
  village_id uuid not null references public.villages (id),
  user_id uuid not null references auth.users (id),
  role public.member_role not null default 'resident',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (village_id, user_id)
);

create unique index memberships_one_active_village on public.memberships (user_id) where active;

create table public.service_teams (
  id uuid primary key default gen_random_uuid(),
  village_id uuid not null references public.villages (id),
  name_en text not null,
  name_ta text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (village_id, id)
);

create table public.routing_rules (
  village_id uuid not null references public.villages (id),
  category public.issue_category not null,
  team_id uuid,
  acknowledgement_hours integer not null check (acknowledgement_hours > 0),
  resolution_hours integer not null check (resolution_hours > 0),
  escalation_role public.member_role not null default 'admin' check (escalation_role = 'admin'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (village_id, category),
  foreign key (village_id, team_id) references public.service_teams (village_id, id)
);

create table public.issues (
  id uuid primary key default gen_random_uuid(),
  village_id uuid not null references public.villages (id),
  reference text not null unique check (reference ~ '^I-[0-9A-F]{12}$'),
  category public.issue_category not null,
  title text not null,
  public_summary text,
  public_visible boolean not null default false,
  status public.issue_status not null default 'received',
  location extensions.geography(Point, 4326) not null,
  landmark text,
  assigned_team_id uuid,
  assigned_user_id uuid,
  suggested_priority public.issue_priority not null,
  official_priority public.issue_priority,
  priority_score integer not null check (priority_score between 0 and 100),
  suggested_severity smallint check (suggested_severity between 1 and 5),
  verified_severity smallint check (verified_severity between 1 and 5),
  acknowledged_at timestamptz,
  ack_due_at timestamptz not null,
  resolution_due_at timestamptz not null,
  resolved_at timestamptz,
  merged_into_issue_id uuid,
  version integer not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (village_id, id),
  foreign key (village_id, assigned_team_id) references public.service_teams (village_id, id),
  foreign key (village_id, assigned_user_id) references public.memberships (village_id, user_id),
  foreign key (village_id, merged_into_issue_id) references public.issues (village_id, id),
  check ((status = 'merged') = (merged_into_issue_id is not null)),
  check (merged_into_issue_id <> id),
  check (not extensions.st_isempty(location::extensions.geometry))
);

create table public.reports (
  id uuid primary key default gen_random_uuid(),
  issue_id uuid not null,
  village_id uuid not null,
  reporter_id uuid not null,
  reference text not null unique check (reference ~ '^R-[0-9A-F]{12}$'),
  client_request_id uuid not null,
  category public.issue_category not null,
  description text not null check (char_length(description) <= 1000),
  visibility public.report_visibility not null default 'anonymous',
  location extensions.geography(Point, 4326) not null,
  accuracy_m double precision check (accuracy_m >= 0 and accuracy_m < 'Infinity'::double precision),
  location_source text not null check (location_source in ('gps', 'manual')),
  landmark text,
  user_severity smallint check (user_severity between 1 and 5),
  ai_status public.ai_status not null default 'disabled',
  ai_consent boolean not null default false,
  source_language text not null check (source_language in ('en', 'ta', 'und')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (village_id, id),
  unique (reporter_id, client_request_id),
  foreign key (village_id, issue_id) references public.issues (village_id, id),
  foreign key (village_id, reporter_id) references public.memberships (village_id, user_id),
  check (ai_consent or ai_status = 'disabled'),
  check (not extensions.st_isempty(location::extensions.geometry))
);

create table public.resolutions (
  id uuid primary key default gen_random_uuid(),
  issue_id uuid not null,
  village_id uuid not null,
  resolved_by uuid not null,
  action_summary text not null check (length(btrim(action_summary)) > 0),
  created_at timestamptz not null default now(),
  unique (village_id, id),
  unique (village_id, issue_id, id),
  foreign key (village_id, issue_id) references public.issues (village_id, id),
  foreign key (village_id, resolved_by) references public.memberships (village_id, user_id)
);

create table public.media (
  id uuid primary key default gen_random_uuid(),
  village_id uuid not null,
  uploader_id uuid not null,
  report_id uuid,
  resolution_id uuid,
  storage_path text not null unique,
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  byte_size integer not null check (byte_size between 1 and 5242880),
  sha256 text check (sha256 ~ '^[0-9a-f]{64}$'),
  state text not null default 'reserved' check (state in ('reserved', 'attached', 'expired')),
  purpose text not null check (purpose in ('report', 'resolution')),
  expires_at timestamptz default (now() + interval '24 hours'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (village_id, uploader_id) references public.memberships (village_id, user_id),
  foreign key (village_id, report_id) references public.reports (village_id, id),
  foreign key (village_id, resolution_id) references public.resolutions (village_id, id),
  check (
    storage_path = village_id::text || '/' || uploader_id::text || '/' || id::text ||
      case mime_type when 'image/jpeg' then '.jpg' when 'image/png' then '.png' else '.webp' end
  ),
  check (state <> 'reserved' or (expires_at is not null and expires_at > created_at)),
  check (
    (state <> 'attached' and report_id is null and resolution_id is null)
    or (state = 'attached' and sha256 is not null and (
      (purpose = 'report' and report_id is not null and resolution_id is null)
      or (purpose = 'resolution' and resolution_id is not null and report_id is null)
    ))
  )
);

create table public.ai_results (
  report_id uuid primary key references public.reports (id),
  category_suggestion public.issue_category,
  severity_suggestion smallint check (severity_suggestion between 1 and 5),
  model_id text not null,
  embedding_model_id text,
  prompt_version text not null,
  explanation text not null check (char_length(explanation) <= 300),
  review_flags text[] not null default '{}',
  text_vector extensions.vector(768),
  image_vector extensions.vector(768),
  processed_at timestamptz not null default now(),
  latency_ms integer not null check (latency_ms >= 0),
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((text_vector is null and image_vector is null) or embedding_model_id is not null)
);

create table public.duplicate_candidates (
  report_id uuid not null references public.reports (id),
  candidate_issue_id uuid not null references public.issues (id),
  candidate_report_id uuid not null references public.reports (id),
  distance_m double precision not null check (distance_m >= 0 and distance_m < 'Infinity'::double precision),
  text_similarity double precision check (text_similarity between 0 and 1),
  image_similarity double precision check (image_similarity between 0 and 1),
  score double precision not null check (score between 0 and 1),
  algorithm_version text not null,
  decision text not null default 'pending' check (decision in ('pending', 'accepted', 'rejected')),
  decided_by uuid references auth.users (id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (report_id, candidate_issue_id),
  check (report_id <> candidate_report_id),
  check (
    (decision = 'pending' and decided_by is null and decided_at is null)
    or (decision <> 'pending' and decided_by is not null and decided_at is not null)
  )
);

create table public.ai_jobs (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null unique references public.reports (id),
  state text not null default 'pending' check (state in ('pending', 'processing', 'done', 'failed')),
  attempts integer not null default 0 check (attempts >= 0),
  next_run_at timestamptz not null default now(),
  lease_until timestamptz,
  claim_token uuid,
  last_error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (state = 'processing' and lease_until is not null and claim_token is not null)
    or (state <> 'processing' and lease_until is null and claim_token is null)
  )
);

create table public.issue_events (
  id uuid primary key default gen_random_uuid(),
  issue_id uuid not null,
  village_id uuid not null,
  actor_id uuid,
  kind text not null,
  from_status public.issue_status,
  to_status public.issue_status,
  public_note text,
  internal_note text,
  version_after integer not null check (version_after > 0),
  created_at timestamptz not null default now(),
  foreign key (village_id, issue_id) references public.issues (village_id, id),
  foreign key (village_id, actor_id) references public.memberships (village_id, user_id)
);

create table public.votes (
  issue_id uuid not null,
  village_id uuid not null,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (issue_id, user_id),
  foreign key (village_id, issue_id) references public.issues (village_id, id),
  foreign key (village_id, user_id) references public.memberships (village_id, user_id)
);

create table public.feedback (
  id uuid primary key default gen_random_uuid(),
  issue_id uuid not null,
  resolution_id uuid not null,
  village_id uuid not null,
  user_id uuid not null,
  rating smallint check (rating between 1 and 5),
  decision text not null check (decision in ('confirmed', 'reopen_requested')),
  comment text,
  review_state text not null default 'pending' check (review_state in ('pending', 'accepted', 'rejected')),
  reviewed_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (resolution_id, user_id),
  foreign key (village_id, issue_id, resolution_id) references public.resolutions (village_id, issue_id, id),
  foreign key (village_id, user_id) references public.memberships (village_id, user_id),
  foreign key (village_id, reviewed_by) references public.memberships (village_id, user_id),
  check ((review_state = 'pending') = (reviewed_by is null))
);

create table public.escalations (
  id uuid primary key default gen_random_uuid(),
  issue_id uuid not null,
  village_id uuid not null,
  kind text not null check (kind in ('acknowledgement', 'resolution')),
  deadline_at timestamptz not null,
  recipient_id uuid not null,
  state text not null default 'sent' check (state in ('sent', 'read')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (issue_id, kind, deadline_at, recipient_id),
  foreign key (village_id, issue_id) references public.issues (village_id, id),
  foreign key (village_id, recipient_id) references public.memberships (village_id, user_id)
);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  village_id uuid not null,
  issue_id uuid,
  kind text not null,
  message_key text not null,
  safe_params jsonb not null default '{}' check (jsonb_typeof(safe_params) = 'object'),
  read_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (village_id, issue_id) references public.issues (village_id, id),
  foreign key (village_id, user_id) references public.memberships (village_id, user_id)
);

create table public.audit_log (
  id uuid primary key default gen_random_uuid(),
  village_id uuid not null references public.villages (id),
  actor_id uuid,
  action text not null,
  entity_id uuid not null,
  request_id uuid not null,
  safe_metadata jsonb not null default '{}' check (jsonb_typeof(safe_metadata) = 'object'),
  created_at timestamptz not null default now(),
  foreign key (village_id, actor_id) references public.memberships (village_id, user_id)
);

create table public.request_receipts (
  actor_id uuid not null references auth.users (id),
  action text not null,
  request_id uuid not null,
  request_hash text not null,
  response jsonb not null check (jsonb_typeof(response) = 'object'),
  created_at timestamptz not null default now(),
  primary key (actor_id, action, request_id)
);

create index issues_village_status_updated on public.issues (village_id, status, updated_at desc, id desc);
create index issues_village_updated on public.issues (village_id, updated_at desc, id desc);
create index issues_ack_deadline on public.issues (ack_due_at)
  where acknowledged_at is null and status not in ('resolved', 'rejected', 'referred', 'merged');
create index issues_resolution_deadline on public.issues (resolution_due_at)
  where status not in ('resolved', 'rejected', 'referred', 'merged');
create index issues_location on public.issues using gist (location);
create index reports_location on public.reports using gist (location);
create index reports_issue on public.reports (issue_id);
create index reports_reporter_created on public.reports (reporter_id, created_at desc, id desc);
create index issue_events_issue_created on public.issue_events (issue_id, created_at, id);
create index notifications_user_read on public.notifications (user_id, read_at);
create index notifications_user_created on public.notifications (user_id, created_at desc, id desc);
create index ai_jobs_state_next_run on public.ai_jobs (state, next_run_at);
create index ai_jobs_expired_lease on public.ai_jobs (lease_until) where state = 'processing';
create index media_expiring on public.media (expires_at) where state = 'reserved';
create index media_report on public.media (report_id) where report_id is not null;
create index media_resolution on public.media (resolution_id) where resolution_id is not null;
create index receipts_created on public.request_receipts (created_at);

-- Protect the domain even if deployment stops before the access migration.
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
    execute format('alter table public.%I enable row level security', table_name);
    execute format(
      'revoke all on table public.%I from public, anon, authenticated, service_role',
      table_name
    );
  end loop;
end;
$$;
