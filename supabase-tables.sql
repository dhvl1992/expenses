-- Expenses: tables + privacy locks
-- Run ONCE in Supabase → SQL Editor → New query → Run  (same project as MyBrain). Safe to run again.
--
-- Who can do what:
--   you (logged in) : read / add / edit / delete YOUR rows only
--   anyone else     : nothing (not logged out visitors, not the momentum bot)

-- 1. Every money movement: Paytm rows + manual entries + recurring entries
create table if not exists exp_transactions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  txn_date    date not null,
  txn_time    time,
  type        text not null check (type in ('expense', 'income', 'investment', 'transfer')),
  amount      numeric(12,2) not null check (amount > 0),          -- always positive; type says the direction
  is_refund   boolean not null default false,                     -- money back: reduces expense
  payee       text not null default '',                           -- "Swiggy"
  payee_key   text not null default '',                           -- UPI ID / account no (stable, used by rules)
  account     text not null default '',                           -- "Your Account" in Paytm, or picked for manual
  category    text not null default '',                           -- '' = needs review
  note        text not null default '',
  source      text not null check (source in ('paytm', 'manual', 'recurring')),
  ext_id      text not null,                                      -- UPI Ref No / Order ID / 'man-…' / 'rec-…'
  raw         jsonb,                                              -- original Paytm row, for debugging
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (user_id, ext_id)                                        -- duplicate lock: same row can never be saved twice
);
create index if not exists exp_transactions_user_date on exp_transactions (user_id, txn_date desc);

-- 2. Rules: "this payee is always this category"
create table if not exists exp_rules (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  payee_key   text not null,
  type        text not null check (type in ('expense', 'income', 'investment', 'transfer')),
  category    text not null,
  created_at  timestamptz not null default now(),
  unique (user_id, payee_key)
);

-- 3. Recurring entries: salary, SIPs …
create table if not exists exp_recurring (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  name        text not null,                                      -- "Salary", "Nifty ETF SIP"
  type        text not null check (type in ('expense', 'income', 'investment', 'transfer')),
  amount      numeric(12,2) not null check (amount > 0),
  category    text not null,
  account     text not null default '',
  day         smallint not null default 1 check (day between 1 and 28),
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

-- 4. Settings: one row per user (category lists, "My accounts")
create table if not exists exp_settings (
  user_id     uuid primary key default auth.uid() references auth.users on delete cascade,
  data        jsonb not null default '{}',
  updated_at  timestamptz not null default now()
);

-- 5. API access: only logged-in users, nothing for logged-out visitors
grant usage on schema public to authenticated;
grant select, insert, update, delete on exp_transactions, exp_rules, exp_recurring, exp_settings to authenticated;
revoke all on exp_transactions, exp_rules, exp_recurring, exp_settings from anon;

-- 6. Privacy locks: each user sees only their own rows
alter table exp_transactions enable row level security;
alter table exp_rules        enable row level security;
alter table exp_recurring    enable row level security;
alter table exp_settings     enable row level security;

drop policy if exists "own rows" on exp_transactions;
drop policy if exists "own rows" on exp_rules;
drop policy if exists "own rows" on exp_recurring;
drop policy if exists "own rows" on exp_settings;

create policy "own rows" on exp_transactions for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own rows" on exp_rules        for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own rows" on exp_recurring    for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own rows" on exp_settings     for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- 7. Check (shows 4 rows, all with rowsecurity = true)
select tablename, rowsecurity from pg_tables where tablename like 'exp\_%' order by tablename;
