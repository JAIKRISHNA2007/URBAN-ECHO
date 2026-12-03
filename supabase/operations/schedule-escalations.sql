-- Run as the migration owner after enabling Supabase Cron and reviewing a
-- staging execution. A named job updates the existing schedule on repeated setup.
select cron.schedule('civic-escalate-overdue','*/15 * * * *',
  'select civic_private.escalate_overdue()');
