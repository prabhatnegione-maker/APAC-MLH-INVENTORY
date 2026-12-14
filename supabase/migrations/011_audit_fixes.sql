-- 011: fixes from the security audit of 2026-12-14
--  * set_user_access no longer changes is_active on an edit. Before, the Team screen's Edit always saved
--    the person as active, which quietly re-enabled a deactivated person's database access.
--    Activation goes only through set_user_active (which also bans/unbans the login).
--  * delete_order is admin-only (manage_users), as its message always said; it used to accept the
--    product-list permission (manage_products).
begin;

create or replace function public.set_user_access(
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

create or replace function public.delete_order(p_order_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_perm('manage_users', 'Only an admin can delete orders.');
  if exists (select 1 from public.movements where order_id = p_order_id) then
    raise exception 'Stock has already been packed for this order, so it can''t be deleted. Cancel it instead.';
  end if;
  delete from public.orders where id = p_order_id;
  if not found then raise exception 'Order not found.'; end if;
end $$;

commit;
