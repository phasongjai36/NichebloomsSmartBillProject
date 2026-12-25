
-- NicheBlooms Supabase Schema
-- Run in Supabase SQL Editor

create table page_users (
  psid text primary key,
  linked_customer_id text,
  fb_name text,
  created_at timestamp with time zone default now(),
  updated_at timestamp with time zone default now()
);

create table payment_history (
  id uuid primary key default gen_random_uuid(),
  customer_id text not null,
  item text not null,
  amount integer not null,
  slip_url text,
  ocr_data jsonb,
  due_day text,
  trans_ref text, -- SlipOK transaction reference (ใช้สำหรับ idempotency)
  created_at timestamp with time zone default now()
);

create table sent_log (
  id text primary key, -- format: cus-2-dueDay 25-2026-11
  customer_id text not null,
  due_day text not null,
  month_key text not null,
  sent_at timestamp with time zone default now()
);

-- Indexes
create index idx_payment_history_customer on payment_history(customer_id);
create unique index idx_payment_history_trans_ref on payment_history(trans_ref) where trans_ref is not null;
create index idx_sent_log_customer on sent_log(customer_id);
create index idx_page_users_linked on page_users(linked_customer_id);

-- RLS enabled: server uses service role; no anon policies.
alter table page_users enable row level security;
alter table payment_history enable row level security;
alter table sent_log enable row level security;
