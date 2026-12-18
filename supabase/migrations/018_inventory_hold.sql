begin;

-- 018: Stock calculations on hold while the physical count is awaited.
--  * app_settings.inventory_on_hold (true here: the physical stock isn't entered yet). Admins switch it in
--    Settings (set_inventory_on_hold). While it's on, the app shows a notice on every page and the weekly
--    low-stock Slack post is skipped.
--  * orders.shipstation_closed_at: a full ShipStation pull now also marks orders the app saw there before
--    but that ShipStation no longer lists as awaiting (shipped or cancelled there). If they come back, the
--    mark is cleared.
--  * order_summary.progress gets 'shipped_in_shipstation' for those orders while stock is on hold, so they
--    leave "To pack", the Ship now filter and the daily Slack "orders to ship" message.

alter table public.orders add column shipstation_closed_at timestamptz;
insert into public.app_settings (key, value) values ('inventory_on_hold', 'true')
on conflict (key) do update set value = excluded.value, updated_at = now();

drop function public.mark_shipstation_seen(jsonb);
-- Stock calculations on hold (018): until the physical count is in, the app's stock numbers aren't
-- trusted, so orders follow ShipStation: an order ShipStation no longer lists as awaiting counts as
-- shipped there. An admin turns this off once the physical stock has been entered.
create function public._inventory_on_hold() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select value = 'true'::jsonb from public.app_settings where key = 'inventory_on_hold'), false)
$$;
revoke execute on function public._inventory_on_hold() from public, anon;
grant execute on function public._inventory_on_hold() to authenticated, service_role;

create function public.set_inventory_on_hold(p_on boolean) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_perm('manage_users', 'Only an admin can put stock calculations on hold or turn them back on.');
  insert into public.app_settings (key, value, updated_at) values ('inventory_on_hold', to_jsonb(coalesce(p_on, false)), now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
  return coalesce(p_on, false);
end $$;
revoke execute on function public.set_inventory_on_hold(boolean) from public, anon;
grant execute on function public.set_inventory_on_hold(boolean) to authenticated;

-- A full ShipStation pull lists every order still waiting there (awaiting shipment or on hold).
-- Those get shipstation_seen_at = now() and lose any "closed" mark. Orders the app has seen there
-- before that are no longer listed (for the pulled countries) get shipstation_closed_at: shipped
-- or cancelled in ShipStation. An empty list closes nothing, so a failed pull can't close everything.
create function public.mark_shipstation_seen(p_order_numbers jsonb, p_countries jsonb default null) returns integer
language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  perform public._require_perm('ship', 'You don''t have permission to update orders. Ask an admin.');
  if p_order_numbers is null or jsonb_typeof(p_order_numbers) <> 'array' then
    raise exception 'Order numbers must be a list.';
  end if;
  if p_countries is not null and jsonb_typeof(p_countries) <> 'array' then
    raise exception 'Countries must be a list.';
  end if;
  update public.orders o set shipstation_seen_at = now(), shipstation_closed_at = null
   where lower(o.order_number) in (select lower(btrim(x)) from jsonb_array_elements_text(p_order_numbers) x);
  get diagnostics v_n = row_count;
  if jsonb_array_length(p_order_numbers) > 0 then
    update public.orders o set shipstation_closed_at = now()
     where o.shipstation_closed_at is null and o.shipstation_seen_at is not null and o.shipstation_seen_at < now()
       and o.status <> 'cancelled'
       and (p_countries is null or jsonb_array_length(p_countries) = 0
            or upper(coalesce(o.country, '')) in (select upper(btrim(c)) from jsonb_array_elements_text(p_countries) c));
  end if;
  return v_n;
end $$;
revoke execute on function public.mark_shipstation_seen(jsonb, jsonb) from public, anon;
grant execute on function public.mark_shipstation_seen(jsonb, jsonb) to authenticated, service_role;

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
    -- 018: while stock calculations are on hold, an order ShipStation no longer lists counts as shipped there
    when o.shipstation_closed_at is not null and not coalesce(l.all_done, false)
         and public._inventory_on_hold()           then 'shipped_in_shipstation'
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
grant select on public.order_summary to authenticated, service_role;

create or replace function public.view_link_snapshot(p_token text, p_secret text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_row public.view_links;
begin
  update public.view_links set last_seen_at = now()
   where token_hash = public._view_hash(p_token)
     and (multi_use or secret_hash = public._view_hash(p_secret))
     and claimed_at is not null and revoked_at is null and expires_at > now()
  returning * into v_row;
  if v_row.id is null then raise exception 'This view-only link has expired. Ask for a new one.'; end if;
  return jsonb_build_object(
    'expires_at', v_row.expires_at,
    'include_addresses', v_row.include_addresses,
    'inventory_on_hold', public._inventory_on_hold(),
    'stock', coalesce((select jsonb_agg(to_jsonb(s) order by s.name) from public.stock_levels s), '[]'),
    'movements', coalesce((select jsonb_agg(x.j order by x.created_at desc, x.id desc) from (
        select m.created_at, m.id, to_jsonb(m) || jsonb_build_object('item',
          case when i.id is null then null else jsonb_build_object('name', i.name, 'sku', i.sku, 'unit', i.unit, 'category', i.category) end) as j
        from public.movements m left join public.items i on i.id = m.item_id
        order by m.created_at desc, m.id desc limit 5000) x), '[]'),
    'products', coalesce((select jsonb_agg(to_jsonb(p) order by p.name) from public.products p), '[]'),
    'orders', coalesce((select jsonb_agg(to_jsonb(o) order by o.order_date desc nulls last, o.created_at desc) from public.order_summary o), '[]'),
    'lines', coalesce((select jsonb_agg(to_jsonb(l) order by l.line_no) from public.order_line_status l), '[]'),
    'addresses', case when not v_row.include_addresses then '[]'::jsonb else
      coalesce((select jsonb_agg(jsonb_build_object('order_id', a.order_id, 'name', a.name, 'city', a.city,
        'address1', a.address1, 'address2', a.address2, 'address3', a.address3, 'state', a.state, 'postal_code', a.postal_code,
        'phone', a.phone)) from public.order_addresses a), '[]') end);
end $$;

commit;
