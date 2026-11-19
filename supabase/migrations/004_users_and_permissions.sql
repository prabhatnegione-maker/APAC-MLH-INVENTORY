-- =====================================================================
--  Migration 004 — users, roles and permissions
--  * user_access: role (admin / manager / staff / viewer) + per-person permissions
--  * every function and table policy checks the caller's permissions
--  * existing admins become Admin; any other existing users become Staff
--  * replaces the old admins table
-- =====================================================================
begin;

create table public.user_access (
  user_id          uuid primary key references auth.users(id) on delete cascade,
  email            text,
  full_name        text,
  role             text not null check (role in ('admin', 'manager', 'staff', 'viewer')),
  perms            text[] not null default '{}',
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  updated_by_email text,
  constraint user_access_perms_check check (perms <@ array['ship', 'inward', 'add_products', 'scrap', 'adjust',
    'manage_items', 'manage_products', 'reverse', 'manage_users']::text[])
);

create function public.role_perms(p_role text) returns text[]
language sql immutable set search_path = public as $$
  select case p_role
    when 'admin'   then array['ship', 'inward', 'add_products', 'scrap', 'adjust', 'manage_items',
                              'manage_products', 'reverse', 'manage_users']
    when 'manager' then array['ship', 'inward', 'add_products', 'scrap', 'adjust', 'manage_items']
    when 'staff'   then array['ship', 'inward', 'add_products']
    when 'viewer'  then array[]::text[]
  end;
$$;

create function public.has_access() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_access where user_id = auth.uid() and is_active);
$$;

create function public.has_perm(p text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_access where user_id = auth.uid() and is_active and p = any (perms));
$$;

create function public._require_perm(p text, p_message text) returns void
language plpgsql stable set search_path = public as $$
begin
  perform public._require_user();
  if not public.has_perm(p) then
    raise exception '%', p_message;
  end if;
end $$;

create function public.my_access()
returns table (role text, perms text[], full_name text, email text, is_active boolean)
language sql stable security definer set search_path = public as $$
  select role, perms, full_name, email, is_active from public.user_access where user_id = auth.uid();
$$;

create function public._guard_last_admin() returns void
language plpgsql stable set search_path = public as $$
begin
  if not exists (select 1 from public.user_access where is_active and 'manage_users' = any (perms)) then
    raise exception 'There must always be at least one active admin who can manage users.';
  end if;
end $$;

create function public.set_user_access(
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

create function public.set_user_active(p_user_id uuid, p_active boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_perm('manage_users', 'Only an admin can manage users.');
  if p_user_id = auth.uid() and not p_active then
    raise exception 'You can''t deactivate your own account.';
  end if;
  update public.user_access set is_active = p_active, updated_at = now(), updated_by_email = auth.jwt() ->> 'email'
  where user_id = p_user_id;
  if not found then raise exception 'User not found.'; end if;
  perform public._guard_last_admin();
end $$;

-- existing people keep working: admins -> Admin, everyone else -> Staff
insert into public.user_access (user_id, email, role, perms)
select a.user_id, u.email, 'admin', public.role_perms('admin')
from public.admins a join auth.users u on u.id = a.user_id
on conflict (user_id) do nothing;
insert into public.user_access (user_id, email, role, perms)
select id, email, 'staff', public.role_perms('staff') from auth.users
on conflict (user_id) do nothing;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_perm('manage_users');
$$;

create or replace function public._require_user() returns void
language plpgsql stable set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'You must be signed in.';
  end if;
  if not public.has_access() then
    raise exception 'Your account is not active. Ask an admin.';
  end if;
end $$;

create or replace function public.record_movement(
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
  perform public._require_perm(
    case p_type when 'opening' then 'manage_items' else p_type end,
    format('You don''t have permission to record %s. Ask an admin.',
      case p_type when 'ship' then 'packing & shipping' when 'adjust' then 'count adjustments'
                  when 'opening' then 'opening stock' else p_type end));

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

create or replace function public.record_batch(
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
  perform public._require_perm(p_type, format('You don''t have permission to record %s. Ask an admin.',
    case p_type when 'ship' then 'packing & shipping' else p_type end));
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
    (item_id, type, qty_change, balance_after, reason, reference, party, note, reverses_id, created_by, created_by_email)
  values
    (v_orig.item_id, 'reversal', -v_orig.qty_change, v_balance - v_orig.qty_change,
     'Reversal of entry #' || v_orig.id, v_orig.reference, v_orig.party, nullif(btrim(p_note), ''), v_orig.id,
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
  if not public.has_perm('manage_items') then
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
  perform public._require_perm('manage_items', 'You don''t have permission to import items. Ask an admin.');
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

create or replace function public.add_product(p_sku text, p_name text default null) returns public.products
language plpgsql security definer set search_path = public as $$
declare
  v_sku  text := regexp_replace(btrim(coalesce(p_sku, '')), '\s+', ' ', 'g');
  v_name text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  v_row  public.products;
begin
  perform public._require_perm('add_products', 'You don''t have permission to add products. Ask an admin.');
  if v_sku = '' then raise exception 'Product SKU is required.'; end if;
  if exists (select 1 from public.products where lower(sku) = lower(v_sku)) then
    raise exception 'A product with SKU "%" is already in the list.', v_sku;
  end if;
  insert into public.products (sku, name, source, created_by_email)
  values (v_sku, coalesce(nullif(v_name, ''), v_sku), 'manual', auth.jwt() ->> 'email')
  returning * into v_row;
  return v_row;
end $$;

create or replace function public.remove_product(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_perm('manage_products', 'Only an admin can remove products.');
  delete from public.products where id = p_id;
  if not found then raise exception 'Product not found.'; end if;
end $$;

create or replace function public.import_products(p_rows jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_added integer;
begin
  perform public._require_perm('manage_products', 'Only an admin can upload the product list.');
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

drop table public.admins;

drop policy if exists "signed-in users can view items"     on public.items;
drop policy if exists "signed-in users can edit items"     on public.items;
drop policy if exists "signed-in users can view movements" on public.movements;
drop policy if exists "signed-in users can view products"  on public.products;
alter table public.user_access enable row level security;
create policy "active users can view items"      on public.items     for select to authenticated using (public.has_access());
create policy "item managers can edit items"     on public.items     for update to authenticated
  using (public.has_perm('manage_items')) with check (public.has_perm('manage_items'));
create policy "active users can view movements"  on public.movements for select to authenticated using (public.has_access());
create policy "active users can view products"   on public.products  for select to authenticated using (public.has_access());
create policy "users see themselves, admins see everyone" on public.user_access for select to authenticated
  using (user_id = auth.uid() or public.has_perm('manage_users'));

revoke all on public.user_access from anon, authenticated;
grant select on public.user_access to authenticated;
revoke execute on all functions in schema public from public, anon;
grant execute on function public.has_perm(text) to authenticated;
grant execute on function public.has_access() to authenticated;
grant execute on function public.role_perms(text) to authenticated;
grant execute on function public.my_access() to authenticated;
grant execute on function public.set_user_access(uuid, text, text, text[], boolean) to authenticated;
grant execute on function public.set_user_active(uuid, boolean) to authenticated;

commit;
