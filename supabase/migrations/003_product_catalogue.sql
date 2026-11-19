-- =====================================================================
--  Migration 003 — product list (catalogue)
--  * products table: master list of SKUs to pick from when adding items
--  * anyone signed in can add products; only admins can remove / bulk upload
--  * print kinds: + Business cards, Other print
--  * merges test item SKU0001 into the catalogue SKU "MLH Logo Sticker"
--  Product data itself is loaded separately (supabase/seed_products.sql).
-- =====================================================================
begin;

alter table public.items drop constraint items_print_kind_check;
alter table public.items add constraint items_print_kind_check
  check (category <> 'print' or kind in ('Stickers', 'Postcards', 'Flyers', 'Business cards', 'Other print'));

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

-- Add a new item, optionally with its day-0 opening stock, in one step.
create or replace function public.create_item(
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

alter table public.products enable row level security;
create policy "signed-in users can view products" on public.products for select to authenticated using (true);
revoke all on public.products from anon, authenticated;
grant select on public.products to authenticated;
revoke execute on all functions in schema public from public, anon;
grant execute on function public.add_product(text, text) to authenticated;
grant execute on function public.remove_product(uuid) to authenticated;
grant execute on function public.import_products(jsonb) to authenticated;

-- merge the first test item into the catalogue SKU (history is kept: entries point at the item, not the SKU)
update public.items set sku = 'MLH Logo Sticker', name = 'MLH Logo Sticker' where sku = 'SKU0001';

-- every existing inventory item is also a product
insert into public.products (sku, name, source)
select sku, name, 'manual' from public.items
on conflict ((lower(sku))) do nothing;

commit;
