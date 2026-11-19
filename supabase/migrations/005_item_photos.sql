-- =====================================================================
--  Migration 005 — item photos
--  * items.photo_path + private 'item-photos' storage bucket (images up to 5 MB)
--  * active users can view photos; item managers (Admin, Manager) can change them
-- =====================================================================
begin;

alter table public.items add column if not exists photo_path text;
grant update (photo_path) on public.items to authenticated;

-- the stock view lists every item column, so it is rebuilt to include the new one
drop view public.stock_levels;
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
revoke all on public.stock_levels from anon, authenticated;
grant select on public.stock_levels to authenticated;

-- ---------------------------------------------------------------------
-- Item photos: private storage bucket (images up to 5 MB)
-- Active users can view photos; people who can manage items can add/replace/remove them.
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('item-photos', 'item-photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy "active users can view item photos" on storage.objects for select to authenticated
  using (bucket_id = 'item-photos' and public.has_access());
create policy "item managers can upload item photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'item-photos' and public.has_perm('manage_items'));
create policy "item managers can replace item photos" on storage.objects for update to authenticated
  using (bucket_id = 'item-photos' and public.has_perm('manage_items'))
  with check (bucket_id = 'item-photos' and public.has_perm('manage_items'));
create policy "item managers can delete item photos" on storage.objects for delete to authenticated
  using (bucket_id = 'item-photos' and public.has_perm('manage_items'));

commit;
