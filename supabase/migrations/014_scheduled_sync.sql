begin;

-- 014: Scheduled ShipStation sync and the Slack "orders to ship" alert.
--  * orders.shipstation_seen_at: when ShipStation last listed the order as awaiting shipment or on hold
--    (set by every sync), so the alert can tell "still waiting in ShipStation" from "shipped there but
--    never packed in the app". order_summary is recreated to include it.
--  * app_settings: ship_lead_days (10): orders should ship at least this many days before the event.
--  * sync_runs: one row per scheduled sync (when, what it found, whether Slack was told).
--  * The scheduled-sync server function runs with Supabase's service role. Only Supabase's own servers
--    hold that key; _require_perm now lets it through so it can use the same checked functions as people
--    (it could already change any table directly).
--  * cron_secret_ok: the scheduled-sync function checks the scheduler's secret against Supabase Vault.

alter table public.orders add column shipstation_seen_at timestamptz;

create function public._is_service() returns boolean
language sql stable set search_path = public as $$ select coalesce(auth.jwt() ->> 'role', '') = 'service_role' $$;

create or replace function public._require_perm(p text, p_message text) returns void
language plpgsql stable set search_path = public as $$
begin
  if public._is_service() then return; end if;   -- Supabase's own server functions (service role)
  perform public._require_user();
  if not public.has_perm(p) then
    raise exception '%', p_message;
  end if;
end $$;

drop view public.order_summary;
create view public.order_summary with (security_invoker = true) as
select
  o.*,
  coalesce(l.line_count, 0)::int      as line_count,
  coalesce(l.requested, 0)::int       as requested,
  coalesce(l.unmatched, 0)::int       as unmatched_lines,
  coalesce(sh.packed, 0)::int         as shipped,
  sh.last_packed_at                   as last_shipped_at,
  case
    when o.status = 'cancelled'                    then 'cancelled'
    when coalesce(sh.packed, 0) = 0                then 'open'
    when coalesce(l.all_done, false)               then 'packed'
    else 'partly_packed'
  end                                 as progress,
  (o.event_date is not null and o.original_event_date is not null
    and o.event_date <> o.original_event_date) as event_date_changed,
  coalesce(o.ohq_event_status in ('cancelled', 'canceled'), false) as event_cancelled
from public.orders o
left join lateral (
  select count(*) as line_count, sum(s.quantity) as requested,
         count(*) filter (where s.item_id is null and s.product_id is null) as unmatched,
         bool_and(s.shipped >= s.quantity) as all_done
  from public.order_line_status s where s.order_id = o.id
) l on true
left join lateral (
  select -sum(mv.qty_change) as packed, max(mv.created_at) as last_packed_at
  from public.movements mv where mv.order_id = o.id
) sh on true;
revoke all on public.order_summary from anon, authenticated;
grant select on public.order_summary to authenticated;

-- Every order number ShipStation listed in this pull gets shipstation_seen_at = now(). Packing & shipping.
create function public.mark_shipstation_seen(p_order_numbers jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  perform public._require_perm('ship', 'You don''t have permission to update orders. Ask an admin.');
  if p_order_numbers is null or jsonb_typeof(p_order_numbers) <> 'array' then
    raise exception 'Order numbers must be a list.';
  end if;
  update public.orders o set shipstation_seen_at = now()
   where lower(o.order_number) in (select lower(btrim(x)) from jsonb_array_elements_text(p_order_numbers) x);
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke execute on function public.mark_shipstation_seen(jsonb) from public, anon;
grant execute on function public.mark_shipstation_seen(jsonb) to authenticated;

create table public.app_settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);
insert into public.app_settings (key, value) values ('ship_lead_days', '10');
alter table public.app_settings enable row level security;
create policy "active users can read settings" on public.app_settings for select to authenticated using (public.has_access());
revoke all on public.app_settings from anon, authenticated;
grant select on public.app_settings to authenticated;

create table public.sync_runs (
  id          bigint generated always as identity primary key,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  ok          boolean,
  summary     jsonb,
  error       text
);
alter table public.sync_runs enable row level security;
create policy "active users can see sync runs" on public.sync_runs for select to authenticated using (public.has_access());
revoke all on public.sync_runs from anon, authenticated;
grant select on public.sync_runs to authenticated;

-- The scheduler's secret lives only in Supabase Vault (name 'scheduled_sync_secret'); see supabase/cron.sql.
create function public.cron_secret_ok(p_secret text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare v text;
begin
  begin
    execute 'select decrypted_secret from vault.decrypted_secrets where name = ''scheduled_sync_secret'' limit 1' into v;
  exception when others then return false;   -- no Vault (local tests)
  end;
  return v is not null and length(v) >= 32 and p_secret is not null and p_secret = v;
end $$;
revoke execute on function public.cron_secret_ok(text) from public, anon, authenticated;
revoke execute on function public._is_service() from public, anon;
grant execute on function public._is_service() to authenticated;

commit;
