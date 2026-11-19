-- 007: Orders from ShipStation.
-- Adds orders, order lines and SKU matches; packing & shipping entries can be linked
-- to an order so we always know which stock went to which order.
begin;

-- Orders imported from ShipStation (CSV). This app only records which stock went to
-- which order; shipping status and tracking stay in ShipStation.
create table public.orders (
  id               uuid primary key default gen_random_uuid(),
  order_number     text not null check (btrim(order_number) <> ''),
  order_date       date,
  event            text,
  country          text,
  status           text not null default 'open' check (status in ('open', 'cancelled')),
  source           text not null default 'csv' check (source in ('csv', 'manual')),
  created_at       timestamptz not null default now(),
  created_by_email text,
  updated_at       timestamptz,
  updated_by_email text
);
create unique index orders_number_unique on public.orders (lower(order_number));

create table public.order_lines (
  id        bigint generated always as identity primary key,
  order_id  uuid not null references public.orders(id) on delete cascade,
  line_no   integer not null,
  sku       text not null check (btrim(sku) <> ''),   -- the SKU as written in ShipStation
  name      text,
  quantity  integer not null check (quantity > 0),
  unique (order_id, line_no)
);
create unique index order_lines_sku_unique on public.order_lines (order_id, lower(sku));

-- When a ShipStation SKU is written differently from ours, someone matches it once
-- and every order with that SKU (past and future) uses the match.
create table public.sku_matches (
  external_sku     text not null check (btrim(external_sku) <> ''),
  our_sku          text not null check (btrim(our_sku) <> ''),
  created_at       timestamptz not null default now(),
  created_by_email text
);
create unique index sku_matches_external_unique on public.sku_matches (lower(external_sku));

alter table public.movements add column order_id uuid references public.orders(id);
create index movements_order_idx on public.movements (order_id) where order_id is not null;

-- record_movement / record_batch get an optional order; reversals keep the order link
drop function public.record_batch(text, jsonb, text, text, text, text);
drop function public.record_movement(uuid, text, integer, text, text, text, text, uuid);

-- Record one stock movement.
--   opening | inward | ship | scrap : p_quantity = how many units (> 0)
--   adjust                          : p_quantity = the quantity physically counted
create function public.record_movement(
  p_item_id   uuid,
  p_type      text,
  p_quantity  integer,
  p_reason    text default null,
  p_reference text default null,
  p_note      text default null,
  p_party     text default null,
  p_batch_id  uuid default null,
  p_order_id  uuid default null
) returns public.movements
language plpgsql security definer set search_path = public as $$
declare
  v_item    public.items;
  v_balance integer;
  v_change  integer;
  v_reason  text := nullif(btrim(p_reason), '');
  v_ref     text := nullif(btrim(p_reference), '');
  v_note    text := nullif(btrim(p_note), '');
  v_party   text := nullif(btrim(p_party), '');
  v_order   public.orders;
  v_row     public.movements;
begin
  perform public._require_perm(
    case p_type when 'opening' then 'manage_items' else p_type end,
    format('You don''t have permission to record %s. Ask an admin.',
      case p_type when 'ship' then 'packing & shipping' when 'adjust' then 'count adjustments'
                  when 'opening' then 'opening stock' else p_type end));

  -- Shipping against an imported order: the order number becomes the reference.
  if p_order_id is not null then
    if p_type <> 'ship' then
      raise exception 'Only packing & shipping entries can be linked to an order.';
    end if;
    select * into v_order from public.orders where id = p_order_id;
    if not found then raise exception 'Order not found.'; end if;
    if v_order.status = 'cancelled' then
      raise exception 'Order % is cancelled. Reopen it before packing against it.', v_order.order_number;
    end if;
    v_ref := v_order.order_number;
  end if;

  -- Lock the item so two people can't take the last unit at the same time.
  select * into v_item from public.items where id = p_item_id for update;
  if not found then
    raise exception 'Please choose an item.';
  end if;
  if not v_item.is_active then
    raise exception '"%" is archived. Restore it before recording stock.', v_item.name;
  end if;
  if p_quantity is null then
    raise exception 'Quantity is required.';
  end if;

  v_balance := public._balance(p_item_id);

  if p_type = 'opening' then
    if exists (select 1 from public.movements where item_id = p_item_id) then
      raise exception 'Opening stock for "%" is already set. Use Inward or a count adjustment instead.', v_item.name;
    end if;
    if p_quantity <= 0 then raise exception 'Opening quantity must be more than 0.'; end if;
    v_change := p_quantity;

  elsif p_type = 'inward' then
    perform public._validate_header(p_type, v_reason, v_ref);
    if v_reason = 'Event return' and v_item.category <> 'event_supplies' then
      raise exception '"%" is not an event supply. Use Return order or Purchase order instead.', v_item.name;
    end if;
    if p_quantity <= 0 then raise exception 'Quantity must be more than 0.'; end if;
    v_change := p_quantity;

  elsif p_type in ('ship', 'scrap') then
    perform public._validate_header(p_type, v_reason, v_ref);
    if p_quantity <= 0 then raise exception 'Quantity must be more than 0.'; end if;
    if p_quantity > v_balance then
      raise exception 'Not enough stock for "%": % % available, % requested.',
        v_item.name, v_balance, v_item.unit, p_quantity;
    end if;
    v_change := -p_quantity;

  elsif p_type = 'adjust' then
    if p_quantity < 0 then raise exception 'Counted quantity cannot be negative.'; end if;
    v_change := p_quantity - v_balance;
    if v_change = 0 then
      raise exception 'Counted quantity matches the system stock (%). Nothing to adjust.', v_balance;
    end if;
    v_reason := coalesce(v_reason, 'Physical count');

  else
    raise exception 'Unknown entry type "%".', p_type;
  end if;

  insert into public.movements
    (item_id, type, qty_change, balance_after, reason, reference, party, note, batch_id, order_id, created_by, created_by_email)
  values
    (p_item_id, p_type, v_change, v_balance + v_change, v_reason, v_ref, v_party, v_note, p_batch_id, p_order_id,
     auth.uid(), auth.jwt() ->> 'email')
  returning * into v_row;

  return v_row;
end $$;

-- One Inward / Packing & shipping / Scrap entry with several items.
-- p_lines = [{"item_id": "...", "quantity": 5}, ...]. All lines succeed, or nothing is saved.
create function public.record_batch(
  p_type      text,
  p_lines     jsonb,
  p_reason    text default null,
  p_reference text default null,
  p_party     text default null,
  p_note      text default null,
  p_order_id  uuid default null
) returns setof public.movements
language plpgsql security definer set search_path = public as $$
declare
  v_batch uuid := gen_random_uuid();
  v_line  jsonb;
  v_idx   bigint;
  v_seen  uuid[] := '{}';
  v_item  uuid;
  v_ref   text := p_reference;
  v_order public.orders;
  v_row   public.movements;
begin
  perform public._require_user();
  if p_type not in ('inward', 'ship', 'scrap') then
    raise exception 'Unknown entry type "%".', p_type;
  end if;
  perform public._require_perm(p_type, format('You don''t have permission to record %s. Ask an admin.',
    case p_type when 'ship' then 'packing & shipping' else p_type end));
  if p_order_id is not null then
    if p_type <> 'ship' then raise exception 'Only packing & shipping entries can be linked to an order.'; end if;
    select * into v_order from public.orders where id = p_order_id;
    if not found then raise exception 'Order not found.'; end if;
    if v_order.status = 'cancelled' then
      raise exception 'Order % is cancelled. Reopen it before packing against it.', v_order.order_number;
    end if;
    v_ref := v_order.order_number;
  end if;
  perform public._validate_header(p_type, p_reason, v_ref);
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Add at least one item.';
  end if;

  for v_line, v_idx in select value, ordinality from jsonb_array_elements(p_lines) with ordinality loop
    v_item := nullif(v_line ->> 'item_id', '')::uuid;
    if v_item is null then raise exception 'Line %: please choose an item.', v_idx; end if;
    if v_item = any (v_seen) then
      raise exception 'Line %: this item is already in the list. Combine the quantities into one line.', v_idx;
    end if;
    v_seen := v_seen || v_item;
    begin
      v_row := public.record_movement(v_item, p_type, (v_line ->> 'quantity')::int,
                                      p_reason, v_ref, p_note, p_party, v_batch, p_order_id);
    exception
      when invalid_text_representation then
        raise exception 'Line %: Quantity must be a whole number.', v_idx;
      when others then
        raise exception 'Line %: %', v_idx, sqlerrm;
    end;
    return next v_row;
  end loop;
end $$;

-- Undo a ledger entry by adding an equal and opposite entry. Admins only.
create or replace function public.reverse_movement(p_movement_id bigint, p_note text default null)
returns public.movements
language plpgsql security definer set search_path = public as $$
declare
  v_orig    public.movements;
  v_item    public.items;
  v_balance integer;
  v_row     public.movements;
begin
  perform public._require_perm('reverse', 'Only an admin can reverse entries.');

  select * into v_orig from public.movements where id = p_movement_id;
  if not found then raise exception 'Entry not found.'; end if;
  if v_orig.type = 'reversal' then raise exception 'A reversal cannot itself be reversed.'; end if;

  select * into v_item from public.items where id = v_orig.item_id for update;

  if exists (select 1 from public.movements where reverses_id = v_orig.id) then
    raise exception 'This entry has already been reversed.';
  end if;

  v_balance := public._balance(v_orig.item_id);
  if v_balance - v_orig.qty_change < 0 then
    raise exception 'Cannot reverse: "%" would go below zero (% % in stock).', v_item.name, v_balance, v_item.unit;
  end if;

  insert into public.movements
    (item_id, type, qty_change, balance_after, reason, reference, party, note, order_id, reverses_id, created_by, created_by_email)
  values
    (v_orig.item_id, 'reversal', -v_orig.qty_change, v_balance - v_orig.qty_change,
     'Reversal of entry #' || v_orig.id, v_orig.reference, v_orig.party, nullif(btrim(p_note), ''), v_orig.order_id, v_orig.id,
     auth.uid(), auth.jwt() ->> 'email')
  returning * into v_row;

  return v_row;
end $$;

-- ---------------------------------------------------------------------
-- Orders (from ShipStation): what was asked for vs. what stock was packed
-- ---------------------------------------------------------------------
-- One row per order line, matched to our product/item, with how much was packed.
create view public.order_line_status with (security_invoker = true) as
select
  l.id, l.order_id, l.line_no, l.sku, l.name, l.quantity,
  m.our_sku                        as matched_sku,
  i.id                             as item_id,
  i.name                           as item_name,
  i.unit                           as item_unit,
  p.id                             as product_id,
  p.name                           as product_name,
  coalesce(sh.packed, 0)::int      as shipped
from public.order_lines l
left join public.sku_matches m on lower(m.external_sku) = lower(l.sku)
left join public.items i       on lower(i.sku) = lower(coalesce(m.our_sku, l.sku))
left join public.products p    on lower(p.sku) = lower(coalesce(m.our_sku, l.sku))
left join lateral (
  select -sum(mv.qty_change) as packed
  from public.movements mv
  where mv.order_id = l.order_id and mv.item_id = i.id
) sh on true;

-- One row per order with totals and progress: open, partly_packed, packed or cancelled.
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
  end                                 as progress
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

-- Import orders from a ShipStation CSV. p_rows has one object per order line:
--   {"order_number", "order_date" (YYYY-MM-DD), "event", "country", "sku", "name", "quantity"}
-- Orders already imported (same order number) are skipped, so the same file can be uploaded twice.
-- Lines with the same SKU in one order are added together. All rows are checked first;
-- if any row is wrong nothing is imported.
create function public.import_orders(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_row    jsonb;
  v_idx    bigint;
  v_num    text;
  v_qty    integer;
  v_date   date;
  v_added  integer;
  v_lines  integer;
  v_total  integer;
begin
  perform public._require_perm('ship', 'You don''t have permission to import orders. Ask an admin.');
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'The file has no order lines to import.';
  end if;

  for v_row, v_idx in select value, ordinality from jsonb_array_elements(p_rows) with ordinality loop
    v_num := btrim(coalesce(v_row ->> 'order_number', ''));
    if v_num = '' then raise exception 'Row %: the order number is missing.', v_idx; end if;
    if btrim(coalesce(v_row ->> 'sku', '')) = '' then
      raise exception 'Row % (order %): the SKU is missing.', v_idx, v_num;
    end if;
    begin
      v_qty := (v_row ->> 'quantity')::integer;
    exception when others then
      raise exception 'Row % (order %): quantity must be a whole number.', v_idx, v_num;
    end;
    if v_qty is null or v_qty <= 0 then
      raise exception 'Row % (order %): quantity must be more than 0.', v_idx, v_num;
    end if;
    begin
      v_date := nullif(btrim(coalesce(v_row ->> 'order_date', '')), '')::date;
    exception when others then
      raise exception 'Row % (order %): "%" is not a valid date.', v_idx, v_num, v_row ->> 'order_date';
    end;
  end loop;

  with src as (
    select t.ord as idx,
           btrim(t.r ->> 'order_number')                                       as num,
           nullif(btrim(coalesce(t.r ->> 'order_date', '')), '')::date          as odate,
           nullif(btrim(coalesce(t.r ->> 'event', '')), '')                     as event,
           nullif(btrim(coalesce(t.r ->> 'country', '')), '')                   as country,
           regexp_replace(btrim(t.r ->> 'sku'), '\s+', ' ', 'g')                as sku,
           nullif(regexp_replace(btrim(coalesce(t.r ->> 'name', '')), '\s+', ' ', 'g'), '') as name,
           (t.r ->> 'quantity')::integer                                       as qty
    from jsonb_array_elements(p_rows) with ordinality as t(r, ord)
  ), grp as (
    select (array_agg(num order by idx))[1]                                    as num,
           min(odate)                                                           as odate,
           (array_agg(event order by idx) filter (where event is not null))[1]   as event,
           (array_agg(country order by idx) filter (where country is not null))[1] as country
    from src group by lower(num)
  ), ins as (
    insert into public.orders (order_number, order_date, event, country, source, created_by_email)
    select num, odate, event, country, 'csv', auth.jwt() ->> 'email' from grp
    on conflict ((lower(order_number))) do nothing
    returning id, order_number
  ), lines as (
    insert into public.order_lines (order_id, line_no, sku, name, quantity)
    select ins.id,
           row_number() over (partition by ins.id order by min(s.idx)),
           (array_agg(s.sku order by s.idx))[1],
           (array_agg(s.name order by s.idx) filter (where s.name is not null))[1],
           sum(s.qty)::integer
    from ins join src s on lower(s.num) = lower(ins.order_number)
    group by ins.id, lower(s.sku)
    returning 1
  )
  select (select count(*) from ins), (select count(*) from lines), (select count(*) from grp)
    into v_added, v_lines, v_total;

  return jsonb_build_object('added', v_added, 'skipped', v_total - v_added, 'lines', v_lines);
end $$;

-- Match a ShipStation SKU to one of ours (an item or a product-list SKU).
-- Pass p_our_sku = null to remove the match.
create function public.match_sku(p_external_sku text, p_our_sku text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_ext text := nullif(btrim(p_external_sku), '');
  v_our text := nullif(btrim(p_our_sku), '');
begin
  perform public._require_perm('ship', 'You don''t have permission to match SKUs. Ask an admin.');
  if v_ext is null then raise exception 'The ShipStation SKU is missing.'; end if;
  if v_our is null or lower(v_our) = lower(v_ext) then
    delete from public.sku_matches where lower(external_sku) = lower(v_ext);
    return;
  end if;
  select coalesce((select sku from public.items where lower(sku) = lower(v_our)),
                  (select sku from public.products where lower(sku) = lower(v_our)))
    into v_our;
  if v_our is null then
    raise exception '"%" is not in the product list.', btrim(p_our_sku);
  end if;
  insert into public.sku_matches (external_sku, our_sku, created_by_email)
  values (v_ext, v_our, auth.jwt() ->> 'email')
  on conflict ((lower(external_sku))) do update
    set our_sku = excluded.our_sku, created_at = now(), created_by_email = excluded.created_by_email;
end $$;

-- Cancel or reopen an order. Stock already packed for it stays recorded.
create function public.set_order_status(p_order_id uuid, p_status text) returns public.orders
language plpgsql security definer set search_path = public as $$
declare
  v_row public.orders;
begin
  perform public._require_perm('ship', 'You don''t have permission to change orders. Ask an admin.');
  if p_status not in ('open', 'cancelled') then raise exception 'Unknown order status "%".', p_status; end if;
  update public.orders
     set status = p_status, updated_at = now(), updated_by_email = auth.jwt() ->> 'email'
   where id = p_order_id
  returning * into v_row;
  if not found then raise exception 'Order not found.'; end if;
  return v_row;
end $$;

-- Delete a wrongly imported order. Admins only, and only if nothing was packed for it.
create function public.delete_order(p_order_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_perm('manage_products', 'Only an admin can delete orders.');
  if exists (select 1 from public.movements where order_id = p_order_id) then
    raise exception 'Stock has already been packed for this order, so it can''t be deleted. Cancel it instead.';
  end if;
  delete from public.orders where id = p_order_id;
  if not found then raise exception 'Order not found.'; end if;
end $$;

alter table public.orders      enable row level security;
alter table public.order_lines enable row level security;
alter table public.sku_matches enable row level security;
create policy "active users can view orders"      on public.orders      for select to authenticated using (public.has_access());
create policy "active users can view order lines" on public.order_lines for select to authenticated using (public.has_access());
create policy "active users can view sku matches" on public.sku_matches for select to authenticated using (public.has_access());

revoke all on public.orders, public.order_lines, public.sku_matches, public.order_line_status, public.order_summary from anon, authenticated;
grant select on public.orders, public.order_lines, public.sku_matches, public.order_line_status, public.order_summary to authenticated;

revoke execute on function public.record_movement(uuid, text, integer, text, text, text, text, uuid, uuid) from public, anon;
revoke execute on function public.record_batch(text, jsonb, text, text, text, text, uuid) from public, anon;
revoke execute on function public.import_orders(jsonb) from public, anon;
revoke execute on function public.match_sku(text, text) from public, anon;
revoke execute on function public.set_order_status(uuid, text) from public, anon;
revoke execute on function public.delete_order(uuid) from public, anon;
grant execute on function public.record_movement(uuid, text, integer, text, text, text, text, uuid, uuid) to authenticated;
grant execute on function public.record_batch(text, jsonb, text, text, text, text, uuid) to authenticated;
grant execute on function public.import_orders(jsonb) to authenticated;
grant execute on function public.match_sku(text, text) to authenticated;
grant execute on function public.set_order_status(uuid, text) to authenticated;
grant execute on function public.delete_order(uuid) to authenticated;

commit;
