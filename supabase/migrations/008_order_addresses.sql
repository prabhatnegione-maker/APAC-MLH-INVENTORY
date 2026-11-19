-- 008: Ship-to details on orders (for writing package labels).
-- Name, address and phone from the ShipStation export, readable only by people with
-- Packing & shipping. Re-importing a file fills them in for orders imported earlier.
begin;

-- Ship-to details for an order (name, address, phone), used to write package labels.
-- Kept apart from the order so only people who pack orders can read them.
create table public.order_addresses (
  order_id    uuid primary key references public.orders(id) on delete cascade,
  name        text,
  address1    text,
  address2    text,
  address3    text,
  city        text,
  state       text,
  postal_code text,
  phone       text,
  updated_at  timestamptz not null default now()
);

alter table public.order_addresses enable row level security;
create policy "packers can view ship-to details" on public.order_addresses for select to authenticated using (public.has_perm('ship'));
revoke all on public.order_addresses from anon, authenticated;
grant select on public.order_addresses to authenticated;


create or replace function public.import_orders(p_rows jsonb) returns jsonb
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
  v_addr   integer;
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
  ), fill as (
    -- orders imported earlier: fill in event / date / country if they were missing
    update public.orders o
       set event = coalesce(o.event, g.event), order_date = coalesce(o.order_date, g.odate),
           country = coalesce(o.country, g.country)
      from grp g
     where lower(o.order_number) = lower(g.num)
       and (o.event is null and g.event is not null or o.order_date is null and g.odate is not null
            or o.country is null and g.country is not null)
    returning 1
  )
  select (select count(*) from ins), (select count(*) from lines), (select count(*) from grp)
    into v_added, v_lines, v_total;

  -- Ship-to details (for labels): added or refreshed for every order in the file, new or old.
  -- The latest export wins. Order lines of existing orders are never changed.
  with a as (
    select lower(btrim(t.r ->> 'order_number')) as k, f.key, f.val, t.ord
    from jsonb_array_elements(p_rows) with ordinality as t(r, ord)
    cross join lateral (
      select key, nullif(regexp_replace(btrim(value), '\s+', ' ', 'g'), '') as val
      from jsonb_each_text(t.r)
      where key in ('ship_name', 'address1', 'address2', 'address3', 'city', 'state', 'postal_code', 'phone')
    ) f
    where f.val is not null
  ), per as (
    select k,
           (array_agg(val order by ord) filter (where key = 'ship_name'))[1]   as name,
           (array_agg(val order by ord) filter (where key = 'address1'))[1]    as address1,
           (array_agg(val order by ord) filter (where key = 'address2'))[1]    as address2,
           (array_agg(val order by ord) filter (where key = 'address3'))[1]    as address3,
           (array_agg(val order by ord) filter (where key = 'city'))[1]        as city,
           (array_agg(val order by ord) filter (where key = 'state'))[1]       as state,
           (array_agg(val order by ord) filter (where key = 'postal_code'))[1] as postal_code,
           (array_agg(val order by ord) filter (where key = 'phone'))[1]       as phone
    from a group by k
  )
  insert into public.order_addresses (order_id, name, address1, address2, address3, city, state, postal_code, phone)
  select o.id, per.name, per.address1, per.address2, per.address3, per.city, per.state, per.postal_code, per.phone
  from per join public.orders o on lower(o.order_number) = per.k
  on conflict (order_id) do update
    set name = excluded.name, address1 = excluded.address1, address2 = excluded.address2,
        address3 = excluded.address3, city = excluded.city, state = excluded.state,
        postal_code = excluded.postal_code, phone = excluded.phone, updated_at = now();
  get diagnostics v_addr = row_count;

  return jsonb_build_object('added', v_added, 'skipped', v_total - v_added, 'lines', v_lines, 'addresses', v_addr);
end $$;

revoke execute on function public.import_orders(jsonb) from public, anon;
grant execute on function public.import_orders(jsonb) to authenticated;

commit;
