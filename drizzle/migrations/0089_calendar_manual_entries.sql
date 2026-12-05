-- Manual calendar entries on crm_tasks.
--
-- The appointment calendar (appointments table, migration 0036) only holds
-- customer visits: it requires a lead, a phone number and a property address,
-- and its guard trigger forces one-hour, on-the-hour, Monday-Saturday
-- 8 AM-6 PM Eastern slots. The owner also needs to put his own entries on
-- that calendar (a lunch-time task, a personal call, an errand) at any time
-- of day, with no lead attached. Those entries live on crm_tasks instead:
-- a task already carries a title, a due time, an optional lead and a company,
-- and tasks already surface in Follow-ups, the dashboard "Tasks requiring
-- attention" panel, the overdue follow-up alert and the shell notification
-- center (open tasks due within 24 hours). Flagging a task as a calendar
-- event makes the appointment calendar render it next to the booked visits,
-- visually tagged as a manual entry.
--
-- No uniqueness is added on (company_id, due_at): any number of entries may
-- share a date or a start time. ends_at, when present, must be after due_at.
ALTER TABLE public.crm_tasks
  ADD COLUMN IF NOT EXISTS ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS all_day boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS notes text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS calendar_event boolean NOT NULL DEFAULT false;

ALTER TABLE public.crm_tasks
  DROP CONSTRAINT IF EXISTS crm_tasks_entry_window_check;
ALTER TABLE public.crm_tasks
  ADD CONSTRAINT crm_tasks_entry_window_check
  CHECK (ends_at IS NULL OR ends_at > due_at);

CREATE INDEX IF NOT EXISTS crm_tasks_calendar_entries_idx
  ON public.crm_tasks (company_id, due_at)
  WHERE calendar_event;

COMMENT ON COLUMN public.crm_tasks.ends_at IS
  'Optional end time for a calendar entry; due_at is its start. NULL means a point-in-time entry.';
COMMENT ON COLUMN public.crm_tasks.all_day IS
  'Calendar entries flagged all-day render without a time and span their whole start date.';
COMMENT ON COLUMN public.crm_tasks.notes IS
  'Free-form notes for a task or calendar entry.';
COMMENT ON COLUMN public.crm_tasks.calendar_event IS
  'When true, the task is a manual entry shown on the appointment calendar.';
