-- =====================================================================
--  Warehouse Inventory — database schema for Supabase (Postgres)
--
--  FRESH INSTALL ONLY: Supabase dashboard → SQL Editor → New query →
--  paste this whole file → Run. (Existing projects are upgraded with the
--  files in supabase/migrations/ instead.)
--
--  Design:
--   * items      = what you stock (code, name, category, kind, reorder level)
--   * movements  = the ledger. Every stock change is one row. Rows can never
--                  be edited or deleted; mistakes are fixed with a reversal,
--                  and only admins can reverse.
--   * stock_levels (view) = stock on hand = sum of all ledger rows per item,
--                  plus how many event supplies are currently out at events.
--   * All stock changes go through the functions below, which lock the item,
--     check the rules (e.g. no shipping below zero) and write the ledger rows.
--
--  Entry types: opening | inward | ship (packing & shipping) | scrap |
--               adjust (physical count) | reversal
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------
create table public.items (
  id            uuid primary key default gen_random_uuid(),
  sku           text not null check (btrim(sku) <> ''),
  name          text not null check (btrim(name) <> ''),
  category      text not null,
  kind          text not null check (btrim(kind) <> ''),
  model_number  text,
  unit          text not null default 'pcs' check (btrim(unit) <> ''),
  reorder_level integer not null default 0 check (reorder_level >= 0),
  notes         text,
  is_active     boolean not null default true,
  created_at    timestamptz not null default now(),
  created_by    uuid default auth.uid(),
  constraint items_category_check check (category in ('prizes', 'print', 'consumables', 'event_supplies')),
  constraint items_print_kind_check check (category <> 'print' or kind in ('Stickers', 'Postcards', 'Flyers', 'Business cards', 'Other print'))
);
create unique index items_sku_unique on public.items (lower(sku));

create table public.movements (
  id               bigint generated always as identity primary key,
  item_id          uuid not null references public.items(id),
  type             text not null,
  qty_change       integer not null check (qty_change <> 0),
  balance_after    integer not null check (balance_after >= 0),
  reason           text,
  reference        text,
  party            text,
  note             text,
  batch_id         uuid,
  reverses_id      bigint references public.movements(id),
  created_at       timestamptz not null default now(),
  created_by       uuid default auth.uid(),
  created_by_email text,
  constraint movements_type_check check (type in ('opening', 'inward', 'ship', 'scrap', 'adjust', 'reversal'))
);
create index movements_item_idx    on public.movements (item_id, created_at desc);
create index movements_created_idx on public.movements (created_at desc);
create index movements_batch_idx   on public.movements (batch_id) where batch_id is not null;
create unique index movements_one_opening  on public.movements (item_id) where type = 'opening';
create unique index movements_one_reversal on public.movements (reverses_id) where reverses_id is not null;

-- People allowed to reverse entries. Add someone with:
--   insert into public.admins (user_id) select id from auth.users where email = 'name@example.com';
create table public.admins (
  user_id  uuid primary key references auth.users(id) on delete cascade,
  added_at timestamptz not null default now()
);

-- Product list (catalogue): the master list of SKUs people pick from when adding
-- an item. A product only appears in inventory once someone sets it up with a
-- category and kind. Anyone signed in can add products; only admins can remove them.
create table public.products (
  id               uuid primary key default gen_random_uuid(),
  sku              text not null check (btrim(sku) <> ''),
  name             text not null check (btrim(name) <> ''),
  source           text not null default 'manual' check (source in ('csv', 'manual')),
  created_at       timestamptz not null default now(),
  created_by_email text
);
create unique index products_sku_unique on public.products (lower(sku));

-- The ledger is append-only.
create function public.prevent_ledger_changes() returns trigger
language plpgsql set search_path = public as $$
begin
  raise exception 'Ledger entries cannot be edited or deleted. Use a reversal instead.';
end $$;

create trigger movements_append_only
  before update or delete on public.movements
  for each row execute function public.prevent_ledger_changes();

-- ---------------------------------------------------------------------
-- Stock view
-- ---------------------------------------------------------------------
create view public.stock_levels with (security_invoker = true) as
with eff as (
  -- a reversal counts as the opposite of the entry it reverses
  select m.item_id, m.qty_change, m.created_at,
         coalesce(o.type, m.type)     as eff_type,
         coalesce(o.reason, m.reason) as eff_reason
  from public.movements m
  left join public.movements o on m.type = 'reversal' and o.id = m.reverses_id
)
select
  i.*,
  coalesce(sum(e.qty_change), 0)::int as on_hand,
  case when i.category = 'event_supplies' then
    greatest(0, coalesce(sum(case when e.eff_type = 'ship'
                                    or (e.eff_type = 'inward' and e.eff_reason = 'Event return')
                                  then -e.qty_change else 0 end), 0))::int
  else 0 end                           as out_at_events,
  max(e.created_at)                    as last_movement_at,
  case
    when coalesce(sum(e.qty_change), 0) <= 0              then 'out'
    when coalesce(sum(e.qty_change), 0) <= i.reorder_level then 'low'
    else 'ok'
  end as status
from public.items i
left join eff e on e.item_id = i.id
group by i.id;

-- ---------------------------------------------------------------------
-- Business rules (functions)
-- ---------------------------------------------------------------------
create function public._require_user() returns void
language plpgsql stable set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'You must be signed in.';
  end if;
end $$;

create function public._balance(p_item_id uuid) returns integer
language sql stable set search_path = public as $$
  select coalesce(sum(qty_change), 0)::int from public.movements where item_id = p_item_id;
$$;

create function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

-- Shared rules for the details of an Inward / Packing & shipping / Scrap entry.
create function public._validate_header(p_type text, p_reason text, p_reference text) returns void
language plpgsql immutable set search_path = public as $$
declare
  v_reason text := nullif(btrim(p_reason), '');
  v_ref    text := nullif(btrim(p_reference), '');
begin
  if p_type = 'inward' then
    if v_reason is null then raise exception 'Please choose where the material is coming from.'; end if;
    if v_reason not in ('Purchase order', 'Return order', 'Event return', 'Other') then
      raise exception 'Unknown inward source "%".', v_reason;
    end if;
    if v_reason in ('Purchase order', 'Return order') and v_ref is null then
      raise exception '% number is required.', v_reason;
    end if;
  elsif p_type = 'ship' then
    if v_ref is null then raise exception 'Order number is required for packing & shipping.'; end if;
  elsif p_type = 'scrap' then
    if v_reason is null then raise exception 'Please choose why this material is being scrapped.'; end if;
  end if;
end $$;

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
  p_batch_id  uuid default null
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
  v_row     public.movements;
begin
  perform public._require_user();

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
    (item_id, type, qty_change, balance_after, reason, reference, party, note, batch_id, created_by, created_by_email)
  values
    (p_item_id, p_type, v_change, v_balance + v_change, v_reason, v_ref, v_party, v_note, p_batch_id,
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
  p_note      text default null
) returns setof public.movements
language plpgsql security definer set search_path = public as $$
declare
  v_batch uuid := gen_random_uuid();
  v_line  jsonb;
  v_idx   bigint;
  v_seen  uuid[] := '{}';
  v_item  uuid;
  v_row   public.movements;
begin
  perform public._require_user();
  if p_type not in ('inward', 'ship', 'scrap') then
    raise exception 'Unknown entry type "%".', p_type;
  end if;
  perform public._validate_header(p_type, p_reason, p_reference);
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
                                      p_reason, p_reference, p_note, p_party, v_batch);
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
create function public.reverse_movement(p_movement_id bigint, p_note text default null)
returns public.movements
language plpgsql security definer set search_path = public as $$
declare
  v_orig    public.movements;
  v_item    public.items;
  v_balance integer;
  v_row     public.movements;
begin
  perform public._require_user();
  if not public.is_admin() then
    raise exception 'Only an admin can reverse entries.';
  end if;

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
    (item_id, type, qty_change, balance_after, reason, reference, party, note, reverses_id, created_by, created_by_email)
  values
    (v_orig.item_id, 'reversal', -v_orig.qty_change, v_balance - v_orig.qty_change,
     'Reversal of entry #' || v_orig.id, v_orig.reference, v_orig.party, nullif(btrim(p_note), ''), v_orig.id,
     auth.uid(), auth.jwt() ->> 'email')
  returning * into v_row;

  return v_row;
end $$;

-- Add a new item, optionally with its day-0 opening stock, in one step.
create function public.create_item(
  p_sku           text,
  p_name          text,
  p_category      text,
  p_kind          text,
  p_model_number  text default null,
  p_unit          text default 'pcs',
  p_reorder_level integer default 0,
  p_notes         text default null,
  p_opening_qty   integer default 0
) returns public.items
language plpgsql security definer set search_path = public as $$
declare
  v_item public.items;
begin
  perform public._require_user();

  if nullif(btrim(p_sku), '') is null then raise exception 'Item code (SKU) is required.'; end if;
  if nullif(btrim(p_name), '') is null then raise exception 'Item name is required.'; end if;
  if p_category is null or p_category not in ('prizes', 'print', 'consumables', 'event_supplies') then
    raise exception 'Category must be one of: Partner prizes, Print material, Consumables, Event supplies.';
  end if;
  if nullif(btrim(p_kind), '') is null then raise exception 'Kind is required.'; end if;
  if p_category = 'print' and btrim(p_kind) not in ('Stickers', 'Postcards', 'Flyers', 'Business cards', 'Other print') then
    raise exception 'Kind for Print material must be one of: Stickers, Postcards, Flyers, Business cards, Other print.';
  end if;
  if coalesce(p_reorder_level, 0) < 0 then raise exception 'Reorder level cannot be negative.'; end if;
  if coalesce(p_opening_qty, 0) < 0 then raise exception 'Opening quantity cannot be negative.'; end if;
  if exists (select 1 from public.items where lower(sku) = lower(btrim(p_sku))) then
    raise exception 'An item with code "%" already exists.', btrim(p_sku);
  end if;

  insert into public.items (sku, name, category, kind, model_number, unit, reorder_level, notes)
  values (btrim(p_sku), btrim(p_name), p_category, btrim(p_kind), nullif(btrim(p_model_number), ''),
          coalesce(nullif(btrim(p_unit), ''), 'pcs'), coalesce(p_reorder_level, 0), nullif(btrim(p_notes), ''))
  returning * into v_item;

  -- every inventory item is also in the product list
  insert into public.products (sku, name, source, created_by_email)
  values (v_item.sku, v_item.name, 'manual', auth.jwt() ->> 'email')
  on conflict ((lower(sku))) do nothing;

  if coalesce(p_opening_qty, 0) > 0 then
    perform public.record_movement(v_item.id, 'opening', p_opening_qty);
  end if;

  return v_item;
end $$;

-- Bulk import for day 0. All rows succeed, or nothing is saved.
create function public.import_items(p_rows jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_row jsonb;
  v_idx bigint;
begin
  perform public._require_user();
  if p_rows is null or jsonb_array_length(p_rows) = 0 then
    raise exception 'The file has no item rows.';
  end if;

  for v_row, v_idx in select value, ordinality from jsonb_array_elements(p_rows) with ordinality loop
    begin
      perform public.create_item(
        v_row ->> 'sku',
        v_row ->> 'name',
        v_row ->> 'category',
        v_row ->> 'kind',
        v_row ->> 'model_number',
        v_row ->> 'unit',
        coalesce(nullif(v_row ->> 'reorder_level', '')::int, 0),
        v_row ->> 'notes',
        coalesce(nullif(v_row ->> 'opening_qty', '')::int, 0)
      );
    exception when others then
      raise exception 'Row %: %', v_idx, sqlerrm;
    end;
  end loop;

  return jsonb_array_length(p_rows);
end $$;

-- Add a product to the list. Anyone signed in.
create function public.add_product(p_sku text, p_name text default null) returns public.products
language plpgsql security definer set search_path = public as $$
declare
  v_sku  text := regexp_replace(btrim(coalesce(p_sku, '')), '\s+', ' ', 'g');
  v_name text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  v_row  public.products;
begin
  perform public._require_user();
  if v_sku = '' then raise exception 'Product SKU is required.'; end if;
  if exists (select 1 from public.products where lower(sku) = lower(v_sku)) then
    raise exception 'A product with SKU "%" is already in the list.', v_sku;
  end if;
  insert into public.products (sku, name, source, created_by_email)
  values (v_sku, coalesce(nullif(v_name, ''), v_sku), 'manual', auth.jwt() ->> 'email')
  returning * into v_row;
  return v_row;
end $$;

-- Remove a product from the list. Admins only. Inventory items are not affected.
create function public.remove_product(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_user();
  if not public.is_admin() then raise exception 'Only an admin can remove products.'; end if;
  delete from public.products where id = p_id;
  if not found then raise exception 'Product not found.'; end if;
end $$;

-- Upload a product list. Admins only. Adds new SKUs, skips existing ones, never deletes.
-- p_rows = [{"sku": "...", "name": "..."}, ...]
create function public.import_products(p_rows jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_added integer;
begin
  perform public._require_user();
  if not public.is_admin() then raise exception 'Only an admin can upload the product list.'; end if;
  with src as (
    select distinct on (lower(s)) s as sku, coalesce(nullif(n, ''), s) as name
    from (
      select regexp_replace(btrim(coalesce(r ->> 'sku', '')), '\s+', ' ', 'g')  as s,
             regexp_replace(btrim(coalesce(r ->> 'name', '')), '\s+', ' ', 'g') as n
      from jsonb_array_elements(coalesce(p_rows, '[]')) r
    ) x
    where s <> ''
  ), ins as (
    insert into public.products (sku, name, source, created_by_email)
    select sku, name, 'csv', auth.jwt() ->> 'email' from src
    on conflict ((lower(sku))) do nothing
    returning 1
  )
  select count(*) into v_added from ins;
  return v_added;
end $$;

-- ---------------------------------------------------------------------
-- Security: only signed-in users; stock only changes through functions
-- ---------------------------------------------------------------------
alter table public.items     enable row level security;
alter table public.movements enable row level security;
alter table public.admins    enable row level security;
alter table public.products  enable row level security;

create policy "signed-in users can view items"     on public.items     for select to authenticated using (true);
create policy "signed-in users can edit items"     on public.items     for update to authenticated using (true) with check (true);
create policy "signed-in users can view movements" on public.movements for select to authenticated using (true);
create policy "signed-in users can view products"  on public.products  for select to authenticated using (true);

revoke all on public.items, public.movements, public.stock_levels, public.admins, public.products from anon, authenticated;
grant select on public.items, public.movements, public.stock_levels, public.products to authenticated;
-- Item code is permanent; everything else on an item can be edited.
grant update (name, category, kind, model_number, unit, reorder_level, notes, is_active) on public.items to authenticated;

revoke execute on all functions in schema public from public, anon;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.record_movement(uuid, text, integer, text, text, text, text, uuid) to authenticated;
grant execute on function public.record_batch(text, jsonb, text, text, text, text) to authenticated;
grant execute on function public.reverse_movement(bigint, text) to authenticated;
grant execute on function public.create_item(text, text, text, text, text, text, integer, text, integer) to authenticated;
grant execute on function public.import_items(jsonb) to authenticated;
grant execute on function public.add_product(text, text) to authenticated;
grant execute on function public.remove_product(uuid) to authenticated;
grant execute on function public.import_products(jsonb) to authenticated;
