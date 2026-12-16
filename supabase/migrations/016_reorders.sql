begin;

-- 016: "On order" for low-stock items, marked from Slack (weekly low-stock message) or in the app.
--  * reorders: one row per time someone marked an item as ordered. It stays open until stock for the item
--    is inwarded (any inward except an event return), or someone clears it (Undo).
--  * items_on_order: the open ones still waiting for delivery, with overdue = ordered 3+ weeks ago.
--  * mark_item_ordered / clear_item_ordered: Inward permission in the app; the slack-actions server function
--    (service role) passes the Slack person's name.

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

commit;
