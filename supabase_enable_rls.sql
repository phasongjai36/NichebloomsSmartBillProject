-- Apply once in the Supabase SQL Editor for an existing project.
-- The server API uses the service role, which bypasses RLS. No anon policies are added,
-- so the public anon key cannot read customer or payment data directly.
--
-- Tables are enabled one by one and only when they exist: a fresh Smart Bill project
-- has no legacy page_users/payment_history/sent_log, and a plain ALTER on a missing
-- table would abort the whole script before the smartbill_* tables are protected.

do $$
declare
  t text;
begin
  foreach t in array array[
    'page_users',
    'payment_history',
    'sent_log',
    'smartbill_customers',
    'smartbill_contracts',
    'smartbill_installments',
    'smartbill_payments',
    'smartbill_settings'
  ]
  loop
    if to_regclass('public.' || t) is not null then
      execute format('alter table public.%I enable row level security', t);
      raise notice 'RLS enabled on %', t;
    else
      raise notice 'skip % (table not found)', t;
    end if;
  end loop;
end $$;
