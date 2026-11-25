-- 010: one field for grouping items (category); "kind" dropped
--  * New category: swag (Partner swag). "Consumables" is shown as "Other consumables" (same value).
--  * kind is no longer required or checked (old values are kept but unused).
begin;

alter table public.items drop constraint if exists items_print_kind_check;
alter table public.items drop constraint if exists items_kind_check;
alter table public.items alter column kind drop not null;
alter table public.items drop constraint items_category_check;
alter table public.items add constraint items_category_check
  check (category in ('prizes', 'print', 'swag', 'consumables', 'event_supplies'));

create or replace function public.create_item(
  p_sku           text,
  p_name          text,
  p_category      text,
  p_kind          text default null,   -- no longer used; ignored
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
  -- Managers add items freely. People with Inward may set up a product from the list (no opening stock).
  if not public.has_perm('add_items') then
    if not (public.has_perm('inward') and coalesce(p_opening_qty, 0) = 0
            and exists (select 1 from public.products where lower(sku) = lower(btrim(p_sku)))) then
      raise exception 'You don''t have permission to add items. Ask an admin.';
    end if;
  end if;

  if nullif(btrim(p_sku), '') is null then raise exception 'Item code (SKU) is required.'; end if;
  if nullif(btrim(p_name), '') is null then raise exception 'Item name is required.'; end if;
  if p_category is null or p_category not in ('prizes', 'print', 'swag', 'consumables', 'event_supplies') then
    raise exception 'Category must be one of: Partner prizes, Print material, Partner swag, Other consumables, Event supplies.';
  end if;
  if coalesce(p_reorder_level, 0) < 0 then raise exception 'Reorder level cannot be negative.'; end if;
  if coalesce(p_opening_qty, 0) < 0 then raise exception 'Opening quantity cannot be negative.'; end if;
  if exists (select 1 from public.items where lower(sku) = lower(btrim(p_sku))) then
    raise exception 'An item with code "%" already exists.', btrim(p_sku);
  end if;

  insert into public.items (sku, name, category, model_number, unit, reorder_level, notes)
  values (btrim(p_sku), btrim(p_name), p_category, nullif(btrim(p_model_number), ''),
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

create or replace function public.import_items(p_rows jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_row jsonb;
  v_idx bigint;
begin
  perform public._require_perm('add_items', 'You don''t have permission to import items. Ask an admin.');
  if p_rows is null or jsonb_array_length(p_rows) = 0 then
    raise exception 'The file has no item rows.';
  end if;

  for v_row, v_idx in select value, ordinality from jsonb_array_elements(p_rows) with ordinality loop
    begin
      perform public.create_item(
        v_row ->> 'sku',
        v_row ->> 'name',
        v_row ->> 'category',
        null,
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

create or replace function public.update_item(
  p_id            uuid,
  p_sku           text,
  p_name          text,
  p_category      text,
  p_kind          text default null,   -- no longer used; ignored
  p_model_number  text default null,
  p_unit          text default 'pcs',
  p_reorder_level integer default 0,
  p_notes         text default null
) returns public.items
language plpgsql security definer set search_path = public as $$
declare
  v_old  public.items;
  v_item public.items;
  v_sku  text := btrim(coalesce(p_sku, ''));
  v_who  text := auth.jwt() ->> 'email';
begin
  perform public._require_perm('edit_items', 'You don''t have permission to edit items. Ask an admin.');
  select * into v_old from public.items where id = p_id for update;
  if not found then raise exception 'Item not found.'; end if;

  if v_sku = '' then raise exception 'Item code (SKU) is required.'; end if;
  if nullif(btrim(p_name), '') is null then raise exception 'Item name is required.'; end if;
  if p_category is null or p_category not in ('prizes', 'print', 'swag', 'consumables', 'event_supplies') then
    raise exception 'Category must be one of: Partner prizes, Print material, Partner swag, Other consumables, Event supplies.';
  end if;
  if coalesce(p_reorder_level, 0) < 0 then raise exception 'Reorder level cannot be negative.'; end if;
  if exists (select 1 from public.items where lower(sku) = lower(v_sku) and id <> p_id) then
    raise exception 'Another item already uses the code "%".', v_sku;
  end if;

  update public.items set
    sku = v_sku, name = btrim(p_name), category = p_category,
    model_number = nullif(btrim(p_model_number), ''), unit = coalesce(nullif(btrim(p_unit), ''), 'pcs'),
    reorder_level = coalesce(p_reorder_level, 0), notes = nullif(btrim(p_notes), '')
  where id = p_id
  returning * into v_item;

  if v_sku <> v_old.sku then
    -- product list: rename the old entry, unless the new code is already in the list
    if not exists (select 1 from public.products where lower(sku) = lower(v_sku) and lower(sku) <> lower(v_old.sku)) then
      if exists (select 1 from public.products where lower(sku) = lower(v_old.sku)) then
        update public.products set sku = v_sku where lower(sku) = lower(v_old.sku);
      else
        insert into public.products (sku, name, source, created_by_email) values (v_sku, v_item.name, 'manual', v_who);
      end if;
    end if;
    if lower(v_sku) <> lower(v_old.sku) then
      -- SKU matches that pointed at the old code now point at the new one
      update public.sku_matches set our_sku = v_sku where lower(our_sku) = lower(v_old.sku);
      -- imported orders that use the old code directly keep matching this item
      if exists (select 1 from public.order_lines where lower(sku) = lower(v_old.sku))
         and not exists (select 1 from public.sku_matches where lower(external_sku) = lower(v_old.sku)) then
        insert into public.sku_matches (external_sku, our_sku, created_by_email) values (v_old.sku, v_sku, v_who);
      end if;
    end if;
  end if;

  return v_item;
end $$;

commit;
