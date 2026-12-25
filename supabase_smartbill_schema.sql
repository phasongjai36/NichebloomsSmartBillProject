-- Smart Bill Hub Supabase Schema
-- Run in Supabase SQL Editor

create table if not exists smartbill_customers (
  id text primary key,
  name text not null,
  phone text default '',
  messenger text default '',
  note text default '',
  created_at timestamp with time zone default now()
);

create table if not exists smartbill_contracts (
  id text primary key,
  customer_id text not null references smartbill_customers(id),
  item text not null,
  monthly_amount numeric not null,
  total_periods integer not null,
  due_day integer not null,
  down_payment numeric default 0,
  start_date text not null,
  note text default '',
  closed_at timestamp with time zone,
  created_at timestamp with time zone default now()
);

create table if not exists smartbill_installments (
  id uuid primary key default gen_random_uuid(),
  contract_id text not null references smartbill_contracts(id) on delete cascade,
  no integer not null,
  due_date text not null,
  amount numeric not null,
  status text default 'due',
  paid_at timestamp with time zone,
  payment_id text,
  unique(contract_id, no)
);

create table if not exists smartbill_payments (
  id text primary key,
  contract_id text not null,
  customer_id text not null,
  installment_no integer not null,
  amount numeric not null,
  late_fee numeric default 0,
  method text default 'cash',
  receipt_no text not null,
  paid_at timestamp with time zone not null,
  note text default ''
);

create table if not exists smartbill_settings (
  key text primary key,
  value jsonb not null
);

-- The API reads key = 'main'. Without this row every endpoint fails, so seed it here.
insert into smartbill_settings (key, value)
values ('main', '{"promptpayId":"","promptpayName":"ชื่อผู้รับเงิน","lateFeePerDay":50,"collectionFee":100}'::jsonb)
on conflict (key) do nothing;

-- RLS enabled: server uses service role; no anon policies.
alter table smartbill_customers enable row level security;
alter table smartbill_contracts enable row level security;
alter table smartbill_installments enable row level security;
alter table smartbill_payments enable row level security;
alter table smartbill_settings enable row level security;
