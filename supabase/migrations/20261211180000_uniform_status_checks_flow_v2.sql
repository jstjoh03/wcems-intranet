-- Flow v2 statuses (embroidery / ready / out) were added to the UI and
-- RLS but the status CHECK constraints still held the old list, so every
-- lane action failed with "Failed to save" (Laurel, 2026-12-11).
-- Applied to prod 2026-12-11 via MCP (uniform_status_checks_flow_v2).
alter table uniform_order_items drop constraint uniform_order_items_status_check;
alter table uniform_order_items add constraint uniform_order_items_status_check
  check (status = any (array['pending','ordered','received','embroidery','ready','out','notified','delivered','approved','denied','cancelled']));

alter table uniform_orders drop constraint uniform_orders_status_check;
alter table uniform_orders add constraint uniform_orders_status_check
  check (status = any (array['pending','ordered','received','embroidery','ready','out','notified','delivered','approved','issued','denied','cancelled']));
