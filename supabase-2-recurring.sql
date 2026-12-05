-- Expenses: step 2 — recurring entries can start in a past month (to fill your history)
-- Run ONCE in Supabase → SQL Editor → New query → Run. Safe to run again.
alter table exp_recurring add column if not exists start_month text;   -- "2025-04"

-- Check: shows start_month in the list
select column_name from information_schema.columns where table_name = 'exp_recurring' order by ordinal_position;
