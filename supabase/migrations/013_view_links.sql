begin;

-- 013: Disposable view-only links (admins share a read-only look at the app).
--  * view_links keeps only SHA-256 fingerprints of the link token and of the viewer's browser key,
--    so a database read never reveals a working link. Nobody can read the table directly.
--  * create_view_link / list_view_links / revoke_view_link: admins only.
--  * claim_view_link (anyone with the link): the first browser to open the link claims it and gets a
--    browser key; every later claim fails, so the link works once.
--  * view_link_snapshot (link + browser key): everything the app shows, read-only, including ship-to
--    addresses; not the team list. Links last 1 hour from creation, opened or not, unless revoked first.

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
  revoked_at       timestamptz
);
alter table public.view_links enable row level security;   -- no policies: only the functions below touch it
revoke all on public.view_links from anon, authenticated;

create function public._view_hash(p text) returns text
language sql immutable set search_path = public as $$ select encode(sha256(convert_to(coalesce(p, ''), 'UTF8')), 'hex') $$;

create function public.create_view_link(p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_row   public.view_links;
begin
  perform public._require_perm('manage_users', 'Only an admin can create view-only links.');
  insert into public.view_links (token_hash, note, created_by_email, expires_at)
  values (public._view_hash(v_token), nullif(btrim(left(coalesce(p_note, ''), 200)), ''), auth.jwt() ->> 'email', now() + interval '1 hour')
  returning * into v_row;
  -- The token is returned this once and never stored.
  return jsonb_build_object('id', v_row.id, 'token', v_token, 'expires_at', v_row.expires_at);
end $$;

create function public.list_view_links() returns table (
  id uuid, note text, created_by_email text, created_at timestamptz, expires_at timestamptz,
  claimed_at timestamptz, last_seen_at timestamptz, revoked_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_perm('manage_users', 'Only an admin can see view-only links.');
  return query select v.id, v.note, v.created_by_email, v.created_at, v.expires_at, v.claimed_at, v.last_seen_at, v.revoked_at
    from public.view_links v where v.created_at > now() - interval '30 days' order by v.created_at desc limit 100;
end $$;

create function public.revoke_view_link(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_perm('manage_users', 'Only an admin can revoke view-only links.');
  update public.view_links set revoked_at = coalesce(revoked_at, now()) where id = p_id;
  if not found then raise exception 'That link doesn''t exist.'; end if;
end $$;

-- Anyone with the link. Atomic: of two browsers opening it at once, only one gets a key.
create function public.claim_view_link(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_secret text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_row    public.view_links;
begin
  update public.view_links
     set claimed_at = now(), last_seen_at = now(), secret_hash = public._view_hash(v_secret)
   where token_hash = public._view_hash(p_token) and claimed_at is null and revoked_at is null and expires_at > now()
  returning * into v_row;
  if v_row.id is null then
    select * into v_row from public.view_links where token_hash = public._view_hash(p_token);
    if v_row.id is null or v_row.revoked_at is not null or v_row.expires_at <= now() then
      raise exception 'This view-only link has expired. Ask for a new one.';
    end if;
    raise exception 'This view-only link has already been used. Ask for a new one.';
  end if;
  return jsonb_build_object('secret', v_secret, 'expires_at', v_row.expires_at);
end $$;

create function public.view_link_snapshot(p_token text, p_secret text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_row public.view_links;
begin
  update public.view_links set last_seen_at = now()
   where token_hash = public._view_hash(p_token) and secret_hash = public._view_hash(p_secret)
     and revoked_at is null and expires_at > now()
  returning * into v_row;
  if v_row.id is null then raise exception 'This view-only link has expired. Ask for a new one.'; end if;
  return jsonb_build_object(
    'expires_at', v_row.expires_at,
    'stock', coalesce((select jsonb_agg(to_jsonb(s) order by s.name) from public.stock_levels s), '[]'),
    'movements', coalesce((select jsonb_agg(x.j order by x.created_at desc, x.id desc) from (
        select m.created_at, m.id, to_jsonb(m) || jsonb_build_object('item',
          case when i.id is null then null else jsonb_build_object('name', i.name, 'sku', i.sku, 'unit', i.unit, 'category', i.category) end) as j
        from public.movements m left join public.items i on i.id = m.item_id
        order by m.created_at desc, m.id desc limit 5000) x), '[]'),
    'products', coalesce((select jsonb_agg(to_jsonb(p) order by p.name) from public.products p), '[]'),
    'orders', coalesce((select jsonb_agg(to_jsonb(o) order by o.order_date desc nulls last, o.created_at desc) from public.order_summary o), '[]'),
    'lines', coalesce((select jsonb_agg(to_jsonb(l) order by l.line_no) from public.order_line_status l), '[]'),
    'addresses', coalesce((select jsonb_agg(jsonb_build_object('order_id', a.order_id, 'name', a.name, 'city', a.city,
        'address1', a.address1, 'address2', a.address2, 'address3', a.address3, 'state', a.state, 'postal_code', a.postal_code,
        'phone', a.phone)) from public.order_addresses a), '[]'));
end $$;

revoke execute on function public._view_hash(text) from public, anon, authenticated;
revoke execute on function public.create_view_link(text), public.list_view_links(), public.revoke_view_link(uuid) from public, anon;
grant execute on function public.create_view_link(text), public.list_view_links(), public.revoke_view_link(uuid) to authenticated;
revoke execute on function public.claim_view_link(text), public.view_link_snapshot(text, text) from public;
grant execute on function public.claim_view_link(text), public.view_link_snapshot(text, text) to anon, authenticated;

commit;
