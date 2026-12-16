-- Scheduler for the scheduled-sync server function (run once per Supabase project, in the SQL editor).
-- Not part of schema.sql: it needs the pg_cron and pg_net extensions and this project's URL.
--   * every 6 hours (05:45, 11:45, 17:45, 23:45 IST): pull ShipStation orders and re-check OHQ event dates
--   * weekdays 10:00 IST: the same, then post the orders that need shipping to Slack (SLACK_WEBHOOK_URL)
--   * Mondays 10:05 IST: the low-stock message with "Mark as ordered" buttons
-- The secret the scheduler sends is made here, kept only in Supabase Vault, and checked by cron_secret_ok.
-- To change the times, run cron.unschedule('<job name>') and schedule it again. Times are UTC.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- A fresh random secret, only if there isn't one yet.
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'scheduled_sync_secret',
                           'Sent by pg_cron to the scheduled-sync function')
 where not exists (select 1 from vault.secrets where name = 'scheduled_sync_secret');

create or replace function public._run_scheduled_sync(p_alert boolean) returns bigint
language sql security definer set search_path = public as $$
  select net.http_post(
    url := 'https://jycrhomjigeyyhfwrklx.supabase.co/functions/v1/scheduled-sync',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-sync-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'scheduled_sync_secret')),
    body := jsonb_build_object('alert', p_alert),
    timeout_milliseconds := 150000);
$$;
revoke execute on function public._run_scheduled_sync(boolean) from public, anon, authenticated;

select cron.schedule('apac-shipstation-sync-6h', '15 0,6,12,18 * * *', 'select public._run_scheduled_sync(false)');
select cron.schedule('apac-slack-orders-to-ship', '30 4 * * 1-5', 'select public._run_scheduled_sync(true)');

-- Mondays 10:05 IST: the weekly low-stock message with "Mark as ordered" buttons (added 2026-12-16).
create or replace function public._run_low_stock_report() returns bigint
language sql security definer set search_path = public as $$
  select net.http_post(
    url := 'https://jycrhomjigeyyhfwrklx.supabase.co/functions/v1/scheduled-sync',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-sync-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'scheduled_sync_secret')),
    body := '{"low_stock": true}'::jsonb,
    timeout_milliseconds := 60000);
$$;
revoke execute on function public._run_low_stock_report() from public, anon, authenticated;
select cron.schedule('apac-slack-low-stock', '35 4 * * 1', 'select public._run_low_stock_report()');
