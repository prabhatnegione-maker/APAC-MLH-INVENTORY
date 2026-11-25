-- 009: item permissions split + item code (SKU) editable
--  * "manage_items" becomes three permissions: add_items (add items, opening stock, import),
--    edit_items (edit every item detail incl. SKU, photos), archive_items (archive / restore).
--    Everyone who had manage_items gets all three, so nobody loses access.
--  * Admins (role 'admin') can always do everything (has_perm), and always keep every tick.
--  * Items are edited through update_item / set_item_active instead of direct table updates.
begin;

alter table public.user_access drop constraint user_access_perms_check;
update public.user_access
   set perms = (select array_agg(distinct x order by x)
                  from unnest(array_remove(perms, 'manage_items') || array['add_items', 'edit_items', 'archive_items']) x)
 where 'manage_items' = any (perms);
update public.user_access
   set perms = array['ship', 'inward', 'add_products', 'scrap', 'adjust', 'add_items', 'edit_items',
                     'archive_items', 'manage_products', 'reverse', 'manage_users']
 where role = 'admin';
alter table public.user_access add constraint user_access_perms_check check (perms <@ array['ship', 'inward', 'add_products', 'scrap', 'adjust',
    'add_items', 'edit_items', 'archive_items', 'manage_products', 'reverse', 'manage_users']::text[]);

create or replace function public.role_perms(p_role text) returns text[]
language sql immutable set search_path = public as $$
  select case p_role
    when 'admin'   then array['ship', 'inward', 'add_products', 'scrap', 'adjust', 'add_items', 'edit_items',
                              'archive_items', 'manage_products', 'reverse', 'manage_users']
    when 'manager' then array['ship', 'inward', 'add_products', 'scrap', 'adjust', 'add_items', 'edit_items', 'archive_items']
    when 'staff'   then array['ship', 'inward', 'add_products']
    when 'viewer'  then array[]::text[]
  end;
$$;

create or replace function public.has_perm(p text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_access
                 where user_id = auth.uid() and is_active and (role = 'admin' or p = any (perms)));
$$;

create or replace function public.set_user_access(
  p_user_id   uuid,
  p_full_name text,
  p_role      text,
  p_perms     text[] default null,
  p_active    boolean default true
) returns public.user_access
language plpgsql security definer set search_path = public as $$
declare
  v_email text;
  v_perms text[];
  v_row   public.user_access;
begin
  perform public._require_perm('manage_users', 'Only an admin can manage users.');
  select email into v_email from auth.users where id = p_user_id;
  if not found then raise exception 'User not found.'; end if;
  if p_role is null or p_role not in ('admin', 'manager', 'staff', 'viewer') then
    raise exception 'Please choose a role.';
  end if;
  v_perms := coalesce(p_perms, public.role_perms(p_role));
  if p_role = 'admin' then v_perms := public.role_perms('admin'); end if;  -- admins always have everything
  if not (v_perms <@ public.role_perms('admin')) then raise exception 'Unknown permission.'; end if;
  select array_agg(x order by x) into v_perms from (select distinct unnest(v_perms) x) d;
  v_perms := coalesce(v_perms, '{}');
  if p_user_id = auth.uid() and not coalesce(p_active, true) then
    raise exception 'You can''t deactivate your own account.';
  end if;

  insert into public.user_access (user_id, email, full_name, role, perms, is_active, updated_by_email)
  values (p_user_id, v_email, nullif(btrim(p_full_name), ''), p_role, v_perms, coalesce(p_active, true), auth.jwt() ->> 'email')
  on conflict (user_id) do update set
    email = excluded.email, full_name = excluded.full_name, role = excluded.role, perms = excluded.perms,
    is_active = excluded.is_active, updated_at = now(), updated_by_email = excluded.updated_by_email
  returning * into v_row;

  perform public._guard_last_admin();
  return v_row;
end $$;

create or replace function public.record_movement(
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
    case p_type when 'opening' then 'add_items' else p_type end,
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
  -- Managers add items freely. People with Inward may set up a product from the list (no opening stock).
  if not public.has_perm('add_items') then
    if not (public.has_perm('inward') and coalesce(p_opening_qty, 0) = 0
            and exists (select 1 from public.products where lower(sku) = lower(btrim(p_sku)))) then
      raise exception 'You don''t have permission to add items. Ask an admin.';
    end if;
  end if;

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

create or replace function public.update_item(
  p_id            uuid,
  p_sku           text,
  p_name          text,
  p_category      text,
  p_kind          text,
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
  if p_category is null or p_category not in ('prizes', 'print', 'consumables', 'event_supplies') then
    raise exception 'Category must be one of: Partner prizes, Print material, Consumables, Event supplies.';
  end if;
  if nullif(btrim(p_kind), '') is null then raise exception 'Kind is required.'; end if;
  if p_category = 'print' and btrim(p_kind) not in ('Stickers', 'Postcards', 'Flyers', 'Business cards', 'Other print') then
    raise exception 'Kind for Print material must be one of: Stickers, Postcards, Flyers, Business cards, Other print.';
  end if;
  if coalesce(p_reorder_level, 0) < 0 then raise exception 'Reorder level cannot be negative.'; end if;
  if exists (select 1 from public.items where lower(sku) = lower(v_sku) and id <> p_id) then
    raise exception 'Another item already uses the code "%".', v_sku;
  end if;

  update public.items set
    sku = v_sku, name = btrim(p_name), category = p_category, kind = btrim(p_kind),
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

create or replace function public.set_item_active(p_id uuid, p_active boolean) returns public.items
language plpgsql security definer set search_path = public as $$
declare
  v_item public.items;
begin
  perform public._require_perm('archive_items', 'You don''t have permission to archive or restore items. Ask an admin.');
  update public.items set is_active = coalesce(p_active, true) where id = p_id returning * into v_item;
  if not found then raise exception 'Item not found.'; end if;
  return v_item;
end $$;

drop policy if exists "item managers can edit items" on public.items;
create policy "item editors can set item photos" on public.items for update to authenticated
  using (public.has_perm('edit_items')) with check (public.has_perm('edit_items'));
revoke update on public.items from authenticated;
grant update (photo_path) on public.items to authenticated;

drop policy if exists "item managers can upload item photos" on storage.objects;
drop policy if exists "item managers can replace item photos" on storage.objects;
drop policy if exists "item managers can delete item photos" on storage.objects;
create policy "item managers can upload item photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'item-photos' and public.has_perm('edit_items'));
create policy "item managers can replace item photos" on storage.objects for update to authenticated
  using (bucket_id = 'item-photos' and public.has_perm('edit_items'))
  with check (bucket_id = 'item-photos' and public.has_perm('edit_items'));
create policy "item managers can delete item photos" on storage.objects for delete to authenticated
  using (bucket_id = 'item-photos' and public.has_perm('edit_items'));

revoke execute on function public.update_item(uuid, text, text, text, text, text, text, integer, text) from public, anon;
revoke execute on function public.set_item_active(uuid, boolean) from public, anon;
grant execute on function public.update_item(uuid, text, text, text, text, text, text, integer, text) to authenticated;
grant execute on function public.set_item_active(uuid, boolean) to authenticated;

commit;
