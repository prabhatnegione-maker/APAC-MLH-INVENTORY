-- 012: Event dates for Hack Day pack orders, and orders pulled from the ShipStation API.
--  * orders get the ShipStation order id, the OHQ event id, the event date the order was placed for
--    (original_event_date, from the order's internal note) and the event's current date in OHQ
--    (event_date), the event's OHQ status (ohq_event_status, e.g. approved or cancelled), plus when it
--    was last checked.
--  * order_summary adds event_date_changed and event_cancelled.
--  * set_order_event_dates stores what the shipstation-sync server function found (Packing & shipping).
begin;

alter table public.orders
  add column shipstation_order_id bigint,
  add column ohq_event_id         text check (ohq_event_id ~ '^[0-9]+$'),
  add column original_event_date  date,
  add column event_date           date,
  add column ohq_event_status     text check (ohq_event_status ~ '^[a-z][a-z _-]{0,39}$'),
  add column event_checked_at     timestamptz;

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

-- Event dates for Hack Day pack orders (ShipStation order numbers starting CM-EP-).
-- The shipstation-sync server function reads each order's internal note ("Original Event Date: …
-- - https://organize.mlh.com/events/<id>…") and asks OHQ for the event's current start date.
-- p_rows has one object per order: {"order_number", "shipstation_order_id", "ohq_event_id",
-- "original_event_date" (YYYY-MM-DD or null), "event_date" (YYYY-MM-DD or null), "ohq_event_status"}.
-- event_date and ohq_event_status are replaced on every check (null when OHQ no longer returns the event);
-- a status that doesn't look like one (letters, spaces, - and _) is stored as null rather than failing.
-- Only orders already imported are updated; unknown order numbers are counted and skipped.
create function public.set_order_event_dates(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_row     jsonb;
  v_idx     bigint;
  v_num     text;
  v_event   text;
  v_ss      text;
  v_orig    date;
  v_date    date;
  v_status  text;
  v_updated integer := 0;
  v_missing integer := 0;
begin
  perform public._require_perm('ship', 'You don''t have permission to update orders. Ask an admin.');
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Event dates must be a list.';
  end if;
  for v_row, v_idx in select value, ordinality from jsonb_array_elements(p_rows) with ordinality loop
    v_num := btrim(coalesce(v_row ->> 'order_number', ''));
    if v_num = '' then raise exception 'Row %: the order number is missing.', v_idx; end if;
    v_event := nullif(btrim(coalesce(v_row ->> 'ohq_event_id', '')), '');
    if v_event is not null and v_event !~ '^[0-9]+$' then
      raise exception 'Row % (order %): "%" is not an OHQ event id.', v_idx, v_num, v_event;
    end if;
    v_ss := nullif(btrim(coalesce(v_row ->> 'shipstation_order_id', '')), '');
    if v_ss is not null and v_ss !~ '^[0-9]+$' then
      raise exception 'Row % (order %): "%" is not a ShipStation order id.', v_idx, v_num, v_ss;
    end if;
    begin
      v_orig := nullif(btrim(coalesce(v_row ->> 'original_event_date', '')), '')::date;
      v_date := nullif(btrim(coalesce(v_row ->> 'event_date', '')), '')::date;
    exception when others then
      raise exception 'Row % (order %): the event dates must be YYYY-MM-DD.', v_idx, v_num;
    end;
    v_status := lower(btrim(coalesce(v_row ->> 'ohq_event_status', '')));
    if v_status !~ '^[a-z][a-z _-]{0,39}$' then v_status := null; end if;
    update public.orders
       set shipstation_order_id = coalesce(v_ss::bigint, shipstation_order_id),
           ohq_event_id = coalesce(v_event, ohq_event_id),
           original_event_date = coalesce(v_orig, original_event_date),
           event_date = v_date,
           ohq_event_status = v_status,
           event_checked_at = now()
     where lower(order_number) = lower(v_num);
    if found then v_updated := v_updated + 1; else v_missing := v_missing + 1; end if;
  end loop;
  return jsonb_build_object('updated', v_updated, 'not_found', v_missing);
end $$;

revoke all on public.order_summary from anon, authenticated;
grant select on public.order_summary to authenticated;
revoke execute on function public.set_order_event_dates(jsonb) from public, anon;
grant execute on function public.set_order_event_dates(jsonb) to authenticated;

commit;
