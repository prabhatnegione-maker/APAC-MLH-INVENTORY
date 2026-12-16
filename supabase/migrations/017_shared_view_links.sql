begin;

-- 017: Shared view-only links (for demos and judges).
--  * New links are shared: any number of people can open the same link at once, until it expires or
--    an admin revokes it (Team page, "Revoke now"). Links made before 017 stay single-use.
--  * The admin picks how long it lasts: 1 to 72 hours, 5 by default.
--  * Ship-to names, addresses and phone numbers are left out unless the admin ticks "Include ship-to
--    details" for that link.
--  * open_count records how many times the link was opened.
--  Still read-only: the snapshot has no team list or photos, and the app hides Export / download in view mode.

alter table public.view_links
  add column multi_use         boolean not null default false,   -- existing links keep working once only
  add column include_addresses boolean not null default true,    -- existing links showed addresses
  add column open_count        integer not null default 0;
alter table public.view_links alter column multi_use set default true, alter column include_addresses set default false;
update public.view_links set open_count = 1 where claimed_at is not null;

drop function public.create_view_link(text);
drop function public.list_view_links();
drop function public.claim_view_link(text);
drop function public.view_link_snapshot(text, text);
drop function public.revoke_view_link(uuid);
drop function public._view_hash(text);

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

commit;
