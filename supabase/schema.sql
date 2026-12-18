-- =====================================================================
--  Warehouse Inventory — database schema for Supabase (Postgres)
--
--  FRESH INSTALL ONLY: Supabase dashboard → SQL Editor → New query →
--  paste this whole file → Run. (Existing projects are upgraded with the
--  files in supabase/migrations/ instead.)
--
--  Design:
--   * items      = what you stock (code, name, category, reorder level)
--   * movements  = the ledger. Every stock change is one row. Rows can never
--                  be edited or deleted; mistakes are fixed with a reversal.
--   * user_access = who can sign in and what they may do (role + permissions).
--                  Every function below checks the caller's permissions.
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
  kind          text,          -- no longer used (dropped 2026-11-25); old values kept
  model_number  text,
  unit          text not null default 'pcs' check (btrim(unit) <> ''),
  reorder_level integer not null default 0 check (reorder_level >= 0),
  notes         text,
  photo_path    text,          -- file in the private 'item-photos' storage bucket
  is_active     boolean not null default true,
  created_at    timestamptz not null default now(),
  created_by    uuid default auth.uid(),
  -- prizes = Partner prizes, print = Print material, swag = Partner swag,
  -- consumables = Other consumables, event_supplies = Event supplies (returnable)
  constraint items_category_check check (category in ('prizes', 'print', 'swag', 'consumables', 'event_supplies'))
);
create unique index items_sku_unique on public.items (lower(sku));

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
  updated_by_email text,
  -- Filled in by the shipstation-sync server function (Hack Day pack orders only):
  shipstation_order_id bigint,
  ohq_event_id         text check (ohq_event_id ~ '^[0-9]+$'),   -- OHQ event the order is for
  original_event_date  date,        -- event date the order was placed for (its internal note)
  event_date           date,        -- the event's current start date in OHQ
  ohq_event_status     text check (ohq_event_status ~ '^[a-z][a-z _-]{0,39}$'),  -- e.g. approved, cancelled
  event_checked_at     timestamptz, -- when OHQ was last asked
  shipstation_seen_at  timestamptz,  -- when ShipStation last listed it as awaiting (every sync)
  shipstation_closed_at timestamptz   -- when a full pull first stopped listing it (shipped or cancelled there; 018)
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
  order_id         uuid references public.orders(id),
  reverses_id      bigint references public.movements(id),
  created_at       timestamptz not null default now(),
  created_by       uuid default auth.uid(),
  created_by_email text,
  constraint movements_type_check check (type in ('opening', 'inward', 'ship', 'scrap', 'adjust', 'reversal'))
);
create index movements_item_idx    on public.movements (item_id, created_at desc);
create index movements_created_idx on public.movements (created_at desc);
create index movements_batch_idx   on public.movements (batch_id) where batch_id is not null;
create index movements_order_idx   on public.movements (order_id) where order_id is not null;
create unique index movements_one_opening  on public.movements (item_id) where type = 'opening';
create unique index movements_one_reversal on public.movements (reverses_id) where reverses_id is not null;

-- Who may use the app and what they may do. Roles are presets; perms can be
-- tweaked per person. Deactivated users can't see or change anything.
-- Permissions: ship, inward, add_products, scrap, adjust, add_items, edit_items,
--              archive_items, manage_products, reverse, manage_users
-- Admins (role = 'admin') can always do everything, whatever is ticked.
-- First admin on a fresh install (SQL Editor, after creating the user in Authentication):
--   insert into public.user_access (user_id, email, role, perms)
--   select id, email, 'admin', public.role_perms('admin') from auth.users where email = 'you@example.com';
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
    'add_items', 'edit_items', 'archive_items', 'manage_products', 'reverse', 'manage_users']::text[])
);

-- Product list (catalogue): the master list of SKUs people pick from when adding
-- an item. A product only appears in inventory once someone sets it up with a
-- category. People with "add products" can add; only admins can remove them.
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
  if not public.has_access() then
    raise exception 'Your account is not active. Ask an admin.';
  end if;
end $$;

create function public._balance(p_item_id uuid) returns integer
language sql stable set search_path = public as $$
  select coalesce(sum(qty_change), 0)::int from public.movements where item_id = p_item_id;
$$;

-- Default permissions for each role.
create function public.role_perms(p_role text) returns text[]
language sql immutable set search_path = public as $$
  select case p_role
    when 'admin'   then array['ship', 'inward', 'add_products', 'scrap', 'adjust', 'add_items', 'edit_items',
                              'archive_items', 'manage_products', 'reverse', 'manage_users']
    when 'manager' then array['ship', 'inward', 'add_products', 'scrap', 'adjust', 'add_items', 'edit_items', 'archive_items']
    when 'staff'   then array['ship', 'inward', 'add_products']
    when 'viewer'  then array[]::text[]
  end;
$$;

-- Is the signed-in user an active user of the app?
create function public.has_access() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_access where user_id = auth.uid() and is_active);
$$;

-- Does the signed-in user have this permission? Active admins always do.
create function public.has_perm(p text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_access
                 where user_id = auth.uid() and is_active and (role = 'admin' or p = any (perms)));
$$;

-- Kept for the app: "admin" = can manage users.
create function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_perm('manage_users');
$$;

create function public._is_service() returns boolean
language sql stable set search_path = public as $$ select coalesce(auth.jwt() ->> 'role', '') = 'service_role' $$;

-- Supabase's own server functions run with the service role (only Supabase's servers hold that key);
-- they pass every permission check, as they could already change any table directly.
create function public._require_perm(p text, p_message text) returns void
language plpgsql stable set search_path = public as $$
begin
  if public._is_service() then return; end if;   -- Supabase's own server functions (service role)
  perform public._require_user();
  if not public.has_perm(p) then
    raise exception '%', p_message;
  end if;
end $$;

-- The signed-in user's own role and permissions.
create function public.my_access()
returns table (role text, perms text[], full_name text, email text, is_active boolean)
language sql stable security definer set search_path = public as $$
  select role, perms, full_name, email, is_active from public.user_access where user_id = auth.uid();
$$;

-- Ensure at least one active admin remains (call after any change to access).
create function public._guard_last_admin() returns void
language plpgsql stable set search_path = public as $$
begin
  if not exists (select 1 from public.user_access where is_active and 'manage_users' = any (perms)) then
    raise exception 'There must always be at least one active admin who can manage users.';
  end if;
end $$;

-- Create or update a user's role and permissions. p_perms null = the role's defaults.
create function public.set_user_access(
  p_user_id   uuid,
  p_full_name text,
  p_role      text,
  p_perms     text[] default null,
  p_active    boolean default true   -- used only when the person is added; editing keeps their active state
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
    updated_at = now(), updated_by_email = excluded.updated_by_email
    -- is_active is deliberately not changed here: activating and deactivating go through set_user_active
    -- (which also bans or unbans the login), so an edit can never quietly bring back a deactivated person.
  returning * into v_row;

  perform public._guard_last_admin();
  return v_row;
end $$;

-- Deactivate / reactivate a user. Their history is kept.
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
create function public.reverse_movement(p_movement_id bigint, p_note text default null)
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

-- Add a new item, optionally with its day-0 opening stock, in one step.
create function public.create_item(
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

-- Bulk import for day 0. All rows succeed, or nothing is saved.
create function public.import_items(p_rows jsonb) returns integer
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

-- Edit an item's details, including its code (SKU). Needs "Edit item details".
-- Past entries stay with the item (they point to its id). When the code changes, the product
-- list and order SKU matches follow it, so imported orders keep matching this item.
create function public.update_item(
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

-- Archive (hide) or restore an item. Needs "Archive / restore items". History is kept.
create function public.set_item_active(p_id uuid, p_active boolean) returns public.items
language plpgsql security definer set search_path = public as $$
declare
  v_item public.items;
begin
  perform public._require_perm('archive_items', 'You don''t have permission to archive or restore items. Ask an admin.');
  update public.items set is_active = coalesce(p_active, true) where id = p_id returning * into v_item;
  if not found then raise exception 'Item not found.'; end if;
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

-- Remove a product from the list. Admins only. Inventory items are not affected.
create function public.remove_product(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_perm('manage_products', 'Only an admin can remove products.');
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

-- Import orders from a ShipStation CSV. p_rows has one object per order line:
--   {"order_number", "order_date" (YYYY-MM-DD), "event", "country", "sku", "name", "quantity",
--    and optional ship-to fields "ship_name", "address1", "address2", "address3", "city", "state",
--    "postal_code", "phone"}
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
  perform public._require_perm('manage_users', 'Only an admin can delete orders.');
  if exists (select 1 from public.movements where order_id = p_order_id) then
    raise exception 'Stock has already been packed for this order, so it can''t be deleted. Cancel it instead.';
  end if;
  delete from public.orders where id = p_order_id;
  if not found then raise exception 'Order not found.'; end if;
end $$;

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

-- ---------------------------------------------------------------------
-- Security: only signed-in users; stock only changes through functions
-- ---------------------------------------------------------------------
alter table public.items     enable row level security;
alter table public.movements enable row level security;
alter table public.user_access enable row level security;
alter table public.products  enable row level security;
alter table public.orders      enable row level security;
alter table public.order_lines enable row level security;
alter table public.sku_matches enable row level security;
alter table public.order_addresses enable row level security;

create policy "active users can view items"      on public.items     for select to authenticated using (public.has_access());
create policy "item editors can set item photos" on public.items     for update to authenticated
  using (public.has_perm('edit_items')) with check (public.has_perm('edit_items'));
create policy "active users can view movements"  on public.movements for select to authenticated using (public.has_access());
create policy "active users can view products"   on public.products  for select to authenticated using (public.has_access());
create policy "active users can view orders"      on public.orders      for select to authenticated using (public.has_access());
create policy "active users can view order lines" on public.order_lines for select to authenticated using (public.has_access());
create policy "active users can view sku matches" on public.sku_matches for select to authenticated using (public.has_access());
create policy "packers can view ship-to details"  on public.order_addresses for select to authenticated using (public.has_perm('ship'));
create policy "users see themselves, admins see everyone" on public.user_access for select to authenticated
  using (user_id = auth.uid() or public.has_perm('manage_users'));

revoke all on public.items, public.movements, public.stock_levels, public.user_access, public.products,
  public.orders, public.order_lines, public.sku_matches, public.order_line_status, public.order_summary,
  public.order_addresses from anon, authenticated;
grant select on public.items, public.movements, public.stock_levels, public.products, public.user_access,
  public.orders, public.order_lines, public.sku_matches, public.order_line_status, public.order_summary,
  public.order_addresses to authenticated;
-- Item details change only through update_item / set_item_active (permission-checked).
-- The app sets the photo directly.
grant update (photo_path) on public.items to authenticated;

revoke execute on all functions in schema public from public, anon;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.has_perm(text) to authenticated;
grant execute on function public.has_access() to authenticated;
grant execute on function public.role_perms(text) to authenticated;
grant execute on function public.my_access() to authenticated;
grant execute on function public.set_user_access(uuid, text, text, text[], boolean) to authenticated;
grant execute on function public.set_user_active(uuid, boolean) to authenticated;
grant execute on function public.record_movement(uuid, text, integer, text, text, text, text, uuid, uuid) to authenticated;
grant execute on function public.record_batch(text, jsonb, text, text, text, text, uuid) to authenticated;
grant execute on function public.reverse_movement(bigint, text) to authenticated;
grant execute on function public.create_item(text, text, text, text, text, text, integer, text, integer) to authenticated;
grant execute on function public.import_items(jsonb) to authenticated;
grant execute on function public.update_item(uuid, text, text, text, text, text, text, integer, text) to authenticated;
grant execute on function public.set_item_active(uuid, boolean) to authenticated;
grant execute on function public.add_product(text, text) to authenticated;
grant execute on function public.remove_product(uuid) to authenticated;
grant execute on function public.import_products(jsonb) to authenticated;
grant execute on function public.import_orders(jsonb) to authenticated;
grant execute on function public.match_sku(text, text) to authenticated;
grant execute on function public.set_order_status(uuid, text) to authenticated;
grant execute on function public.delete_order(uuid) to authenticated;
grant execute on function public.set_order_event_dates(jsonb) to authenticated;

-- ---------------------------------------------------------------------
-- Item photos: private storage bucket (compressed JPEGs, max 200 KB)
-- Active users can view photos; people who can edit items can add/replace/remove them.
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('item-photos', 'item-photos', false, 204800, array['image/jpeg'])
on conflict (id) do nothing;

create policy "active users can view item photos" on storage.objects for select to authenticated
  using (bucket_id = 'item-photos' and public.has_access());
create policy "item managers can upload item photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'item-photos' and public.has_perm('edit_items'));
create policy "item managers can replace item photos" on storage.objects for update to authenticated
  using (bucket_id = 'item-photos' and public.has_perm('edit_items'))
  with check (bucket_id = 'item-photos' and public.has_perm('edit_items'));
create policy "item managers can delete item photos" on storage.objects for delete to authenticated
  using (bucket_id = 'item-photos' and public.has_perm('edit_items'));

-- ---------------------------------------------------------------- view-only links (013, 017)
-- View-only links: see migrations/013_view_links.sql and 017_shared_view_links.sql for the full description.
-- Since 017 every new link is shared (any number of people, until it expires or is revoked), lasts
-- 1 to 72 hours (5 by default), and shows ship-to details only when the admin ticks that option.
create table public.view_links (
  id               uuid primary key default gen_random_uuid(),
  token_hash       text not null unique,
  secret_hash      text,
  note             text check (char_length(note) <= 200),
  created_by       uuid default auth.uid(),
  created_by_email text,
  created_at       timestamptz not null default now(),
  expires_at       timestamptz not null,
  claimed_at       timestamptz,
  last_seen_at     timestamptz,
  revoked_at       timestamptz,
  multi_use         boolean not null default true,
  include_addresses boolean not null default false,
  open_count        integer not null default 0
);
alter table public.view_links enable row level security;   -- no policies: only the functions below touch it
revoke all on public.view_links from anon, authenticated;

create function public._view_hash(p text) returns text
language sql immutable set search_path = public as $$ select encode(sha256(convert_to(coalesce(p, ''), 'UTF8')), 'hex') $$;

-- p_hours: how long the link works (1 to 72 hours, default 5). p_include_addresses: also show ship-to
-- names, addresses and phone numbers (off unless the admin ticks it).
create function public.create_view_link(p_note text default null, p_hours integer default 5, p_include_addresses boolean default false)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_row   public.view_links;
begin
  perform public._require_perm('manage_users', 'Only an admin can create view-only links.');
  if p_hours is null or p_hours < 1 or p_hours > 72 then raise exception 'A view-only link can last from 1 to 72 hours.'; end if;
  insert into public.view_links (token_hash, note, created_by_email, expires_at, multi_use, include_addresses)
  values (public._view_hash(v_token), nullif(btrim(left(coalesce(p_note, ''), 200)), ''), auth.jwt() ->> 'email',
          now() + make_interval(hours => p_hours), true, coalesce(p_include_addresses, false))
  returning * into v_row;
  -- The token is returned this once and never stored.
  return jsonb_build_object('id', v_row.id, 'token', v_token, 'expires_at', v_row.expires_at,
                            'include_addresses', v_row.include_addresses);
end $$;

create function public.list_view_links() returns table (
  id uuid, note text, created_by_email text, created_at timestamptz, expires_at timestamptz,
  claimed_at timestamptz, last_seen_at timestamptz, revoked_at timestamptz,
  multi_use boolean, include_addresses boolean, open_count integer)
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_perm('manage_users', 'Only an admin can see view-only links.');
  return query select v.id, v.note, v.created_by_email, v.created_at, v.expires_at, v.claimed_at, v.last_seen_at, v.revoked_at,
                      v.multi_use, v.include_addresses, v.open_count
    from public.view_links v where v.created_at > now() - interval '30 days' order by v.created_at desc limit 100;
end $$;

create function public.revoke_view_link(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_perm('manage_users', 'Only an admin can revoke view-only links.');
  update public.view_links set revoked_at = coalesce(revoked_at, now()) where id = p_id;
  if not found then raise exception 'That link doesn''t exist.'; end if;
end $$;

-- Anyone with the link. A shared link (multi_use) opens for any number of browsers until it expires
-- or is revoked; an older single-use link is still claimed atomically by the first browser only.
create function public.claim_view_link(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_secret text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_row    public.view_links;
begin
  update public.view_links
     set claimed_at = coalesce(claimed_at, now()), last_seen_at = now(), open_count = open_count + 1,
         secret_hash = case when multi_use then secret_hash else public._view_hash(v_secret) end
   where token_hash = public._view_hash(p_token) and revoked_at is null and expires_at > now()
     and (multi_use or claimed_at is null)
  returning * into v_row;
  if v_row.id is null then
    select * into v_row from public.view_links where token_hash = public._view_hash(p_token);
    if v_row.id is null or v_row.revoked_at is not null or v_row.expires_at <= now() then
      raise exception 'This view-only link has expired. Ask for a new one.';
    end if;
    raise exception 'This view-only link has already been used. Ask for a new one.';
  end if;
  -- A shared link needs no per-browser key: the link itself is the key.
  return jsonb_build_object('secret', case when v_row.multi_use then '' else v_secret end, 'expires_at', v_row.expires_at);
end $$;

create function public.view_link_snapshot(p_token text, p_secret text) returns jsonb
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

revoke execute on function public._view_hash(text) from public, anon, authenticated;
revoke execute on function public.create_view_link(text, integer, boolean), public.list_view_links(), public.revoke_view_link(uuid) from public, anon;
grant execute on function public.create_view_link(text, integer, boolean), public.list_view_links(), public.revoke_view_link(uuid) to authenticated;
revoke execute on function public.claim_view_link(text), public.view_link_snapshot(text, text) from public;
grant execute on function public.claim_view_link(text), public.view_link_snapshot(text, text) to anon, authenticated;

-- ---------------------------------------------------------------- scheduled sync and Slack alert (014)
-- Every order number ShipStation listed in this pull gets shipstation_seen_at = now(); orders seen before
-- but no longer listed get shipstation_closed_at (018). Packing & shipping.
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
grant execute on function public.mark_shipstation_seen(jsonb, jsonb) to authenticated;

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

-- ---------------------------------------------------------------- service role (015)
-- 015: What the scheduled-sync server function (service role) may use. In this project the service role
-- gets no automatic rights on new tables or functions, so they are granted here, and only these.
grant select on public.orders, public.order_lines, public.order_line_status, public.order_summary, public.movements,
  public.items, public.products, public.sku_matches, public.app_settings to service_role;
grant select, insert, update on public.sync_runs to service_role;
grant execute on function public.import_orders(jsonb), public.set_order_event_dates(jsonb), public.mark_shipstation_seen(jsonb, jsonb),
  public.cron_secret_ok(text) to service_role;

-- ---------------------------------------------------------------- on order / reorders (016)

create table public.reorders (
  id          bigint generated always as identity primary key,
  item_id     uuid not null references public.items(id) on delete cascade,
  ordered_at  timestamptz not null default now(),
  ordered_by  text not null check (char_length(ordered_by) <= 200),
  source      text not null check (source in ('app', 'slack')),
  cleared_at  timestamptz,
  cleared_by  text check (char_length(cleared_by) <= 200)
);
create unique index reorders_one_open_per_item on public.reorders (item_id) where cleared_at is null;
alter table public.reorders enable row level security;
create policy "active users can see reorders" on public.reorders for select to authenticated using (public.has_access());
revoke all on public.reorders from anon, authenticated;
grant select on public.reorders to authenticated;

-- Stock that arrived for this item after it was ordered (an event return isn't a delivery).
create function public._delivered_since(p_item_id uuid, p_since timestamptz) returns boolean
language sql stable set search_path = public as $$
  select exists (select 1 from public.movements m
                 where m.item_id = p_item_id and m.type = 'inward' and m.created_at > p_since
                   and coalesce(m.reason, '') <> 'Event return');
$$;

create view public.items_on_order with (security_invoker = true) as
select r.item_id, r.id as reorder_id, r.ordered_at, r.ordered_by, r.source,
       (r.ordered_at < now() - interval '21 days') as overdue
from public.reorders r
where r.cleared_at is null and not public._delivered_since(r.item_id, r.ordered_at);
revoke all on public.items_on_order from anon, authenticated;
grant select on public.items_on_order to authenticated;

create function public.mark_item_ordered(p_item_id uuid, p_by text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_service boolean := public._is_service();
  v_who     text;
  v_open    public.reorders;
begin
  perform public._require_perm('inward', 'You don''t have permission to mark items as ordered. Ask an admin.');
  v_who := case when v_service then nullif(btrim(left(coalesce(p_by, ''), 200)), '') else auth.jwt() ->> 'email' end;
  if v_who is null then raise exception 'Who ordered it is missing.'; end if;
  if not exists (select 1 from public.items where id = p_item_id and is_active) then
    raise exception 'That item doesn''t exist or is archived.';
  end if;
  -- An earlier order that has since been delivered is closed first.
  update public.reorders set cleared_at = now(), cleared_by = 'delivered'
   where item_id = p_item_id and cleared_at is null and public._delivered_since(item_id, ordered_at);
  select * into v_open from public.reorders where item_id = p_item_id and cleared_at is null;
  if v_open.id is not null and v_open.ordered_at >= now() - interval '21 days' then
    return jsonb_build_object('status', 'already', 'ordered_at', v_open.ordered_at, 'ordered_by', v_open.ordered_by);
  end if;
  if v_open.id is not null then   -- 3+ weeks and still nothing: ordered again
    update public.reorders set cleared_at = now(), cleared_by = 'ordered again' where id = v_open.id;
  end if;
  insert into public.reorders (item_id, ordered_by, source) values (p_item_id, v_who, case when v_service then 'slack' else 'app' end)
  returning * into v_open;
  return jsonb_build_object('status', 'marked', 'ordered_at', v_open.ordered_at, 'ordered_by', v_open.ordered_by);
end $$;

create function public.clear_item_ordered(p_item_id uuid, p_by text default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_who text;
begin
  perform public._require_perm('inward', 'You don''t have permission to change this. Ask an admin.');
  v_who := case when public._is_service() then nullif(btrim(left(coalesce(p_by, ''), 200)), '') else auth.jwt() ->> 'email' end;
  update public.reorders set cleared_at = now(), cleared_by = coalesce(v_who, 'unknown')
   where item_id = p_item_id and cleared_at is null;
  return found;
end $$;

revoke execute on function public._delivered_since(uuid, timestamptz) from public, anon;
grant execute on function public._delivered_since(uuid, timestamptz) to authenticated, service_role;
revoke execute on function public.mark_item_ordered(uuid, text), public.clear_item_ordered(uuid, text) from public, anon;
grant execute on function public.mark_item_ordered(uuid, text), public.clear_item_ordered(uuid, text) to authenticated, service_role;
grant select on public.reorders, public.items_on_order, public.stock_levels to service_role;

-- ---------------------------------------------------------------- stock calculations on hold (018)
-- See migrations/018_inventory_hold.sql. app_settings.inventory_on_hold (true/false, admins switch it in
-- Settings): while true, orders follow ShipStation (an order it no longer lists counts as shipped there),
-- the app shows a notice on every page, and the weekly low-stock Slack post is skipped.
insert into public.app_settings (key, value) values ('inventory_on_hold', 'false');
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


-- order_summary again, now with the 'shipped_in_shipstation' progress (it needs _inventory_on_hold above).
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
