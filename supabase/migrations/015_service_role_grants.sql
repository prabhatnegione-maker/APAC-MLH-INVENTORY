begin;

-- 015: What the scheduled-sync server function (service role) may use. In this project the service role
-- gets no automatic rights on new tables or functions, so they are granted here, and only these.
grant select on public.orders, public.order_lines, public.order_line_status, public.order_summary, public.movements,
  public.items, public.products, public.sku_matches, public.app_settings to service_role;
grant select, insert, update on public.sync_runs to service_role;
grant execute on function public.import_orders(jsonb), public.set_order_event_dates(jsonb), public.mark_shipstation_seen(jsonb),
  public.cron_secret_ok(text) to service_role;

commit;
