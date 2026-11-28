-- Fictional local setup. The placeholder hashes intentionally cannot enroll users.
-- Database tests create their own passwordless, transactional Auth references.
insert into public.villages (id, code, name_en, name_ta, center_lat, center_lng, enrollment_code_hash)
values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'DEMO-A', 'Fictional Village A', 'கற்பனை கிராமம் அ', 12.900, 80.000, 'disabled'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'DEMO-B', 'Fictional Village B', 'கற்பனை கிராமம் ஆ', 12.950, 80.050, 'disabled');

insert into public.service_teams (id, village_id, name_en, name_ta)
values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Demo maintenance A', 'மாதிரி பராமரிப்பு அ'),
  ('bbbbbbbb-0000-4000-8000-000000000001', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Demo maintenance B', 'மாதிரி பராமரிப்பு ஆ');

-- Demo elapsed hours. These do not represent official service deadlines.
insert into public.routing_rules (village_id, category, team_id, acknowledgement_hours, resolution_hours)
select teams.village_id, categories.category, teams.id, 24, 168
from public.service_teams teams
cross join unnest(enum_range(null::public.issue_category)) as categories(category)
where teams.id in ('aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001');
