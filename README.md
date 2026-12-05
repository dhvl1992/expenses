# Expenses

Monthly money dashboard inside the **dhvl1992** hub: Paytm statement import + manual income / investment entries.
Served at `dhvl1992.github.io/expenses/`. Follows the hub's `DESIGN.md` and uses its `theme.css` + `topbar.js`.

## Privacy
This repo is public and holds **code only**. Your data lives in Supabase (same project and login as MyBrain).
The key in the code is public by design; the row-level security rules in `supabase-tables.sql` make sure only you can read your rows.

## Setup (once)
1. Supabase → SQL Editor → New query → paste `supabase-tables.sql` → Run.
2. The last line should show 4 tables (`exp_recurring`, `exp_rules`, `exp_settings`, `exp_transactions`), each with `rowsecurity = true`.

## Setup step 2 (once) — recurring entries
Supabase → SQL Editor → paste `supabase-2-recurring.sql` → Run. Adds the "starts from" month so salary/SIPs can fill past months.
