-- Rule tests. Every line marked "-- expect error" must fail with the message shown in the output.
\set ON_ERROR_STOP 0
\set VERBOSITY terse
insert into auth.users values ('11111111-1111-1111-1111-111111111111','admin@example.com'), ('22222222-2222-2222-2222-222222222222','staff@example.com'),
  ('44444444-4444-4444-4444-444444444444','viewer@example.com'), ('55555555-5555-5555-5555-555555555555','packer@example.com'),
  ('66666666-6666-6666-6666-666666666666','gone@example.com'), ('77777777-7777-7777-7777-777777777777','new@example.com');
insert into public.user_access (user_id, email, role, perms) values
  ('11111111-1111-1111-1111-111111111111','admin@example.com','admin', public.role_perms('admin')),
  ('22222222-2222-2222-2222-222222222222','staff@example.com','manager', public.role_perms('manager')),
  ('44444444-4444-4444-4444-444444444444','viewer@example.com','viewer', public.role_perms('viewer')),
  ('55555555-5555-5555-5555-555555555555','packer@example.com','staff', array['ship']);
insert into public.user_access (user_id, email, role, perms, is_active) values
  ('66666666-6666-6666-6666-666666666666','gone@example.com','manager', public.role_perms('manager'), false);

set role anon;
select count(*) from items;                                         -- expect error
select create_item('X','X','prizes','Keyboards');                   -- expect error
reset role;

-- signed in as staff (not admin)
set role authenticated;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
set request.jwt.claims = '{"email":"staff@example.com"}';
select is_admin() as staff_is_admin;
select sku from create_item('PZ-KB','Keyboard','prizes','Keyboards','K120','pcs',5,null,20);
select sku from create_item('PR-STK','Logo sticker','print','Stickers',null,'pcs',100,null,1000);
select sku from create_item('EV-BAN','Banner','event_supplies','Banners',null,'pcs',1,null,4);
select create_item('pz-kb','Dup','prizes','Keyboards');             -- expect error: exists
select sku, category from create_item('SW-TEE','Partner t-shirt','swag');   -- Partner swag category; no kind needed
select create_item('Z','Bad','devices','x');                        -- expect error: category
select create_item('Z2','x','posters');                            -- expect error: category
select kind is null as kind_unused from create_item('Z3','Scrunchie','consumables','ignored');  -- kind ignored
\set kb '(select id from items where sku=''PZ-KB'')'
\set stk '(select id from items where sku=''PR-STK'')'
\set ban '(select id from items where sku=''EV-BAN'')'

-- packing & shipping (multi-line, atomic)
select type, qty_change, balance_after, reference, party from record_batch('ship', jsonb_build_array(jsonb_build_object('item_id',:kb,'quantity',2), jsonb_build_object('item_id',:stk,'quantity',300), jsonb_build_object('item_id',:ban,'quantity',3)), null, 'ORD-1', 'Hack Delhi');
select record_batch('ship', jsonb_build_array(jsonb_build_object('item_id',:kb,'quantity',1)), null, null);   -- expect error: order no
select record_batch('ship', jsonb_build_array(jsonb_build_object('item_id',:stk,'quantity',1), jsonb_build_object('item_id',:kb,'quantity',999)), null, 'ORD-2');  -- expect error: line 2 not enough
select record_batch('ship', jsonb_build_array(jsonb_build_object('item_id',:kb,'quantity',1), jsonb_build_object('item_id',:kb,'quantity',1)), null, 'ORD-3');  -- expect error: duplicate line
select record_batch('ship', jsonb_build_array(jsonb_build_object('item_id',:kb,'quantity','2.5')), null, 'ORD-4');  -- expect error: whole number
select record_batch('ship', '[]', null, 'ORD-5');                   -- expect error: no items
select on_hand from stock_levels where sku='PR-STK';                -- 700: failed batch ORD-2 changed nothing

-- inward
select type, qty_change, reason from record_batch('inward', jsonb_build_array(jsonb_build_object('item_id',:stk,'quantity',500)), 'Purchase order', 'PO-9', 'Sticker Mule');
select record_batch('inward', jsonb_build_array(jsonb_build_object('item_id',:stk,'quantity',5)), 'Purchase order', null);  -- expect error: PO number
select record_batch('inward', jsonb_build_array(jsonb_build_object('item_id',:stk,'quantity',5)), null, null);              -- expect error: source
select record_batch('inward', jsonb_build_array(jsonb_build_object('item_id',:stk,'quantity',5)), 'Event return', 'ORD-1'); -- expect error: not event supply
select type, qty_change from record_batch('inward', jsonb_build_array(jsonb_build_object('item_id',:ban,'quantity',2)), 'Event return', 'ORD-1');
select on_hand, out_at_events from stock_levels where sku='EV-BAN';  -- 3 on hand, 1 still out

-- scrap
select type, qty_change, reason from record_batch('scrap', jsonb_build_array(jsonb_build_object('item_id',:stk,'quantity',200)), 'Outdated', null, null, '2025 design');
select record_batch('scrap', jsonb_build_array(jsonb_build_object('item_id',:stk,'quantity',1)), null);                     -- expect error: reason
select record_batch('adjust', jsonb_build_array(jsonb_build_object('item_id',:stk,'quantity',1)));                          -- expect error: type
-- count adjustment
select type, qty_change, balance_after, reason from record_movement(:stk,'adjust',990);

-- reversal: staff cannot, admin can
select reverse_movement((select id from movements where reference='PO-9'));                                                -- expect error: admin only
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"email":"admin@example.com"}';
select is_admin() as admin_is_admin;
select type, qty_change, balance_after from reverse_movement((select id from movements where reference='PO-9'), 'typo');
select reverse_movement((select id from movements where reference='PO-9' and type='inward'));                              -- expect error: already reversed
-- reversing a ship to an event brings the banner back and lowers "out at events"
select type, qty_change from reverse_movement((select id from movements where type='ship' and item_id=:ban));
select on_hand, out_at_events from stock_levels where sku='EV-BAN';  -- 6 on hand, 0 out

-- ledger immutable, direct writes blocked
update movements set qty_change = 999;                               -- expect error
delete from movements;                                               -- expect error
insert into movements(item_id,type,qty_change,balance_after) values (:kb,'inward',5,5);  -- expect error
insert into admins(user_id) values ('22222222-2222-2222-2222-222222222222');            -- expect error
update items set sku='NEW' where sku='PZ-KB';                        -- expect error: items change only through update_item
select update_item((select id from items where sku='PR-STK'),'PR-STK','Logo sticker','stickers');  -- expect error: category
select sku, kind, reorder_level from update_item((select id from items where sku='PZ-KB'),'PZ-KB','Keyboard','prizes','Mechanical keyboards','K120','pcs',30,null);
-- import
select import_items('[{"sku":"A","name":"Tape","category":"consumables","kind":"Tapes","opening_qty":"5"},{"sku":"B","name":"Flyer","category":"posters"}]');  -- expect error: row 2
select import_items('[{"sku":"A","name":"Tape","category":"consumables","kind":"Tapes","opening_qty":"5","unit":"roll"},{"sku":"B","name":"Flyer","category":"print","kind":"Flyers","reorder_level":"2"}]');
reset role;
select sku, category, kind, on_hand, out_at_events, status from stock_levels order by sku;
select id, type, qty_change, balance_after, reason, reference, party, batch_id is not null as in_batch, created_by_email from movements order by id;

-- ---------- product list ----------
set role authenticated;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
set request.jwt.claims = '{"email":"staff@example.com"}';
select sku, name, source from add_product('  Cloudflare   Sticker ', null);          -- staff can add; spaces tidied, name defaults to sku
select add_product('cloudflare sticker', 'dup');                                       -- expect error: already listed
select add_product('', 'x');                                                           -- expect error: sku required
select remove_product((select id from products where sku='Cloudflare Sticker'));      -- expect error: admin only
select import_products('[{"sku":"X1","name":"X one"}]');                               -- expect error: admin only
insert into products(sku,name) values ('Z','Z');                                       -- expect error: direct write blocked
select sku from create_item('PR-BC','Business card','print','Business cards');        -- new print kind ok; auto-added to product list
select count(*) as auto_added from products where sku='PR-BC';
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"email":"admin@example.com"}';
select import_products('[{"sku":"X1","name":"X one"},{"sku":" x1 ","name":"dup in file"},{"sku":"cloudflare sticker"},{"sku":""},{"sku":"X2"}]') as added;  -- 2 added
select remove_product((select id from products where sku='X2'));
select remove_product('00000000-0000-0000-0000-000000000000');                         -- expect error: not found
reset role;
select sku, name, source from products order by sku;

-- ---------- permissions ----------
\echo '--- viewer: read-only'
set role authenticated;
set request.jwt.claim.sub = '44444444-4444-4444-4444-444444444444';
set request.jwt.claims = '{"email":"viewer@example.com"}';
select count(*) > 0 as viewer_can_read from stock_levels;
select record_batch('ship', jsonb_build_array(jsonb_build_object('item_id',(select id from items where sku='PZ-KB'),'quantity',1)), null, 'V-1');   -- expect error
select record_movement((select id from items where sku='PZ-KB'),'adjust',1);                                                              -- expect error
select add_product('Viewer product');                                                                                                     -- expect error
select create_item('V1','x','prizes','x');                                                                                                -- expect error
select update_item((select id from items where sku='PZ-KB'),'PZ-KB','Keyboard','prizes','Keyboards');                                    -- expect error: can't edit items
select * from my_access();
select count(*) as viewer_sees_users from user_access;                                                                                    -- 1 (self)
\echo '--- packer: ship only'
set request.jwt.claim.sub = '55555555-5555-5555-5555-555555555555';
set request.jwt.claims = '{"email":"packer@example.com"}';
select type from record_batch('ship', jsonb_build_array(jsonb_build_object('item_id',(select id from items where sku='PZ-KB'),'quantity',1)), null, 'P-1');
select record_batch('inward', jsonb_build_array(jsonb_build_object('item_id',(select id from items where sku='PZ-KB'),'quantity',1)), 'Other', null);  -- expect error
select record_batch('scrap', jsonb_build_array(jsonb_build_object('item_id',(select id from items where sku='PZ-KB'),'quantity',1)), 'Lost', null);   -- expect error
\echo '--- deactivated user sees nothing, can do nothing'
set request.jwt.claim.sub = '66666666-6666-6666-6666-666666666666';
set request.jwt.claims = '{"email":"gone@example.com"}';
select count(*) as gone_sees_items from items;
select count(*) as gone_sees_products from products;
select record_batch('ship', jsonb_build_array(jsonb_build_object('item_id',(select id from items where sku='PZ-KB'),'quantity',1)), null, 'G-1');  -- expect error
\echo '--- staff with inward may set up a listed product (no opening stock) but not other items'
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"email":"admin@example.com"}';
select role, perms from set_user_access('55555555-5555-5555-5555-555555555555', 'Pat Packer', 'staff', null, true);   -- back to staff defaults
select sku from add_product('Listed Sticker');
set request.jwt.claim.sub = '55555555-5555-5555-5555-555555555555';
set request.jwt.claims = '{"email":"packer@example.com"}';
select sku from create_item('Listed Sticker','Listed Sticker','print','Stickers');
select create_item('Unlisted','x','print','Stickers');                           -- expect error: not in product list
select create_item('Listed Sticker 2','x','print','Stickers',null,'pcs',0,null,5);  -- expect error
select set_user_access('44444444-4444-4444-4444-444444444444', null, 'admin');     -- expect error: staff can't manage users
\echo '--- admin manages users'
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"email":"admin@example.com"}';
select role, perms, is_active from set_user_access('77777777-7777-7777-7777-777777777777', 'New Person', 'staff', array['ship','scrap','ship'], true);  -- custom perms, de-duplicated
select set_user_access('77777777-7777-7777-7777-777777777777', null, 'staff', array['fly']);   -- expect error: unknown permission
select set_user_access('77777777-7777-7777-7777-777777777777', null, 'boss');                  -- expect error: role
select set_user_active('11111111-1111-1111-1111-111111111111', false);                          -- expect error: self
select set_user_access('11111111-1111-1111-1111-111111111111', null, 'manager');                -- expect error: last admin
select set_user_active('77777777-7777-7777-7777-777777777777', false);
select is_active from user_access where user_id='77777777-7777-7777-7777-777777777777';
select is_active as still_inactive_after_edit from set_user_access('77777777-7777-7777-7777-777777777777', 'New Person', 'staff', array['ship'], true);  -- f: editing never reactivates
select count(*) as admin_sees_users from user_access;
insert into user_access(user_id, role) values ('77777777-7777-7777-7777-777777777777','admin');  -- expect error: direct write blocked
reset role;

-- ---------- item photos ----------
\echo '--- photos'
set role authenticated;
set request.jwt.claim.sub = '44444444-4444-4444-4444-444444444444';
set request.jwt.claims = '{"email":"viewer@example.com"}';
insert into storage.objects (bucket_id, name) values ('item-photos', 'x/viewer.jpg');                    -- expect error: viewer can't upload
update items set photo_path = 'x/viewer.jpg' where sku = 'PZ-KB';                                        -- 0 rows: viewer can't edit items
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
set request.jwt.claims = '{"email":"staff@example.com"}';
insert into storage.objects (bucket_id, name) values ('item-photos', 'kb/1.jpg');                        -- manager can upload
update items set photo_path = 'kb/1.jpg' where sku = 'PZ-KB';
select sku, photo_path from stock_levels where sku = 'PZ-KB';
insert into storage.objects (bucket_id, name) values ('other-bucket', 'kb/1.jpg');                       -- expect error: other buckets not allowed
set request.jwt.claim.sub = '44444444-4444-4444-4444-444444444444';
set request.jwt.claims = '{"email":"viewer@example.com"}';
select count(*) as viewer_sees_photos from storage.objects where bucket_id = 'item-photos';               -- 1
delete from storage.objects where bucket_id = 'item-photos';                                              -- 0 rows: viewer can't delete
set request.jwt.claim.sub = '66666666-6666-6666-6666-666666666666';
set request.jwt.claims = '{"email":"gone@example.com"}';
select count(*) as deactivated_sees_photos from storage.objects;                                          -- 0
reset role;

-- ---------- orders (ShipStation import) ----------
\echo '--- orders'
set role authenticated;
set request.jwt.claim.sub = '44444444-4444-4444-4444-444444444444';
set request.jwt.claims = '{"email":"viewer@example.com"}';
select import_orders('[{"order_number":"A1","sku":"PZ-KB","quantity":1}]');                     -- expect error: viewer can't import
set request.jwt.claim.sub = '55555555-5555-5555-5555-555555555555';
set request.jwt.claims = '{"email":"packer@example.com"}';
select import_orders('[
  {"order_number":"SS-1001","order_date":"2026-11-18","event":"HackIndia","country":"IN","sku":"pz-kb","name":"Keyboard","quantity":"2"},
  {"order_number":"SS-1001","sku":"PR-STK","quantity":10},
  {"order_number":"SS-1001","sku":"PZ-KB","quantity":1},
  {"order_number":"ss-1002","order_date":"2026-11-19","sku":"SHIP Sticker","name":"Sticker (ShipStation name)","quantity":5}
]') as first_import;                                                                               -- 2 orders, 3 lines (PZ-KB lines added together)
select import_orders('[{"order_number":"SS-1001","sku":"PZ-KB","quantity":2},{"order_number":"SS-1003","sku":"PZ-KB","quantity":1}]') as reimport;  -- 1 added, 1 skipped
select import_orders('[{"order_number":"SS-2000","sku":"PZ-KB","quantity":1},{"order_number":"SS-2001","sku":"PZ-KB","quantity":"two"}]');  -- expect error: row 2 qty
select import_orders('[{"order_number":"SS-2002","sku":"PZ-KB","quantity":0}]');                  -- expect error: qty 0
select import_orders('[{"order_number":"SS-2003","sku":"","quantity":1}]');                       -- expect error: sku missing
select import_orders('[{"order_number":"SS-2004","order_date":"31/31/2026","sku":"X","quantity":1}]');  -- expect error: date
select import_orders('[]');                                                                        -- expect error: empty
select count(*) as orders_after_bad_imports from orders;                                           -- 3
select order_number, order_date, event, country, line_count, requested, unmatched_lines, progress from order_summary order by order_number;
select o.order_number, l.line_no, l.sku, l.quantity, s.item_name from order_lines l join orders o on o.id=l.order_id join order_line_status s on s.id=l.id order by 1,2;
select match_sku('SHIP Sticker', 'nope');                                                          -- expect error: not in product list
select match_sku('SHIP Sticker', 'pr-stk');
select sku, matched_sku, item_name from order_line_status where sku = 'SHIP Sticker';
select unmatched_lines from order_summary where order_number = 'ss-1002';                          -- 0
insert into orders (order_number) values ('HACK');                                                 -- expect error: direct write blocked
\set o1 '(select id from orders where order_number=''SS-1001'')'
\set o2 '(select id from orders where order_number=''ss-1002'')'
select record_batch('ship', jsonb_build_array(jsonb_build_object('item_id',:kb,'quantity',1)), null, null, null, null, :o1);
select reference, order_id = :o1 as linked from movements where order_id is not null;
select progress, shipped from order_summary where order_number = 'SS-1001';                        -- partly_packed, 1
select record_batch('inward', jsonb_build_array(jsonb_build_object('item_id',:kb,'quantity',1)), 'Purchase order', 'PO-1', null, null, :o1);  -- expect error: inward can't link
select record_batch('ship', jsonb_build_array(jsonb_build_object('item_id',:kb,'quantity',1)), null, null, null, null, gen_random_uuid());     -- expect error: order not found
select record_batch('ship', jsonb_build_array(jsonb_build_object('item_id',:kb,'quantity',2), jsonb_build_object('item_id',:stk,'quantity',10)), null, 'IGNORED', null, null, :o1);
select progress, shipped, requested from order_summary where order_number = 'SS-1001';             -- packed, 13, 13
select status from set_order_status(:o2, 'cancelled');
select progress from order_summary where order_number = 'ss-1002';                                 -- cancelled
select record_batch('ship', jsonb_build_array(jsonb_build_object('item_id',:stk,'quantity',5)), null, null, null, null, :o2);  -- expect error: cancelled
select status from set_order_status(:o2, 'open');
select set_order_status(:o2, 'done');                                                              -- expect error: unknown status
select delete_order(:o2);                                                                          -- expect error: packer isn't admin
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"email":"admin@example.com"}';
select delete_order(:o1);                                                                          -- expect error: already packed
select type, qty_change, order_id = :o1 as keeps_order from reverse_movement((select max(id) from movements where order_id = (select id from orders where order_number='SS-1001') and type='ship'));
select progress, shipped from order_summary where order_number = 'SS-1001';                        -- partly_packed again
select delete_order(:o2);
select count(*) as lines_left_for_deleted from order_lines where order_id not in (select id from orders);  -- 0
set request.jwt.claim.sub = '66666666-6666-6666-6666-666666666666';
set request.jwt.claims = '{"email":"gone@example.com"}';
select count(*) as deactivated_sees_orders from order_summary;                                     -- 0
reset role;

-- ---------- ship-to details (labels) ----------
\echo '--- ship-to'
set role authenticated;
set request.jwt.claim.sub = '55555555-5555-5555-5555-555555555555';
set request.jwt.claims = '{"email":"packer@example.com"}';
select import_orders('[
  {"order_number":"SS-3001","sku":"PZ-KB","quantity":1,"ship_name":"Asha  Rao","address1":"12 MG Road","city":"Bengaluru","state":"KA","postal_code":"560001"},
  {"order_number":"SS-3001","sku":"PR-STK","quantity":5,"phone":"+91 98000 00000"},
  {"order_number":"SS-1003","sku":"PZ-KB","quantity":1,"event":"Filled later","ship_name":"Dev Shah","address1":"5 Park St","city":"Kolkata"}
]') as with_addresses;                                                                           -- 1 added, 1 skipped, 2 addresses
select o.order_number, a.name, a.address1, a.city, a.state, a.postal_code, a.phone, o.event
  from order_addresses a join orders o on o.id = a.order_id order by 1;
select count(*) as ss1003_lines_unchanged from order_lines l join orders o on o.id=l.order_id where o.order_number='SS-1003';  -- still 1
select import_orders('[{"order_number":"SS-3001","sku":"PZ-KB","quantity":1,"ship_name":"Asha Rao","address1":"New address 7","city":"Mysuru"}]') ->> 'addresses' as refreshed;  -- 1
select address1, city, state from order_addresses a join orders o on o.id=a.order_id where o.order_number='SS-3001';  -- latest export wins
set request.jwt.claim.sub = '44444444-4444-4444-4444-444444444444';
set request.jwt.claims = '{"email":"viewer@example.com"}';
select count(*) as viewer_sees_addresses from order_addresses;                                  -- 0
insert into order_addresses (order_id, name) select id, 'x' from orders limit 1;               -- expect error: no direct writes
reset role;

-- ---------- editing items (SKU editable) + split item permissions ----------
\echo '--- item editing'
set role authenticated;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
set request.jwt.claims = '{"email":"staff@example.com"}';
select (select count(*) from movements where item_id = (select id from items where sku='PZ-KB')) as kb_moves_before \gset
select sku, name, kind from update_item((select id from items where sku='PZ-KB'),' PZ-KB-120 ','Keyboard K120','prizes','Keyboards','K120','pcs',5,null);  -- manager renames the code
select count(*) = :kb_moves_before as history_kept from movements where item_id = (select id from items where sku='PZ-KB-120');
select (select count(*) from products where sku='PZ-KB-120') as new_in_list, (select count(*) from products where lower(sku)='pz-kb') as old_in_list;  -- 1, 0 (renamed)
select external_sku, our_sku from sku_matches where lower(external_sku)='pz-kb';                   -- orders using the old code keep matching
select distinct (select sku from items where id = ls.item_id) as now_matches from order_line_status ls where lower(ls.sku)='pz-kb';  -- PZ-KB-120
select update_item((select id from items where sku='PZ-KB-120'),'pr-stk','x','prizes','Keyboards');  -- expect error: code used by another item
select update_item((select id from items where sku='PZ-KB-120'),'','x','prizes','Keyboards');        -- expect error: code required
select update_item('00000000-0000-0000-0000-000000000000','Q','x','prizes','Keyboards');            -- expect error: not found
select sku, is_active from set_item_active((select id from items where sku='A'), false);           -- manager archives
select sku, is_active from set_item_active((select id from items where sku='A'), true);            -- and restores
\echo '--- split permissions'
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"email":"admin@example.com"}';
select set_user_active('77777777-7777-7777-7777-777777777777', true);                              -- reactivating is its own step
select perms from set_user_access('77777777-7777-7777-7777-777777777777', 'New Person', 'staff', array['add_items'], true);
select set_user_access('77777777-7777-7777-7777-777777777777', null, 'staff', array['manage_items']);  -- expect error: old permission name
select perms @> role_perms('admin') and perms <@ role_perms('admin') as admin_always_full from set_user_access('77777777-7777-7777-7777-777777777777', null, 'admin', array['ship'], true);
select perms from set_user_access('77777777-7777-7777-7777-777777777777', null, 'staff', array['add_items'], true);
set request.jwt.claim.sub = '77777777-7777-7777-7777-777777777777';
set request.jwt.claims = '{"email":"new@example.com"}';
select sku from create_item('NP-1','New person item','consumables','Tapes',null,'pcs',0,null,3);    -- add_items: can add with opening stock
select update_item((select id from items where sku='NP-1'),'NP-2','x','consumables','Tapes');      -- expect error: no edit_items
select set_item_active((select id from items where sku='NP-1'), false);                            -- expect error: no archive_items
reset role;
update user_access set perms = '{}' where user_id = '11111111-1111-1111-1111-111111111111';        -- even with no ticks stored...
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"email":"admin@example.com"}';
select sku from update_item((select id from items where sku='NP-1'),'NP-2','New person item','consumables','Tapes');  -- ...an admin can still edit
reset role;

-- ---------- audit fixes 2026-12-14: delete_order is admin-only ----------
\echo '--- delete order admin-only'
update user_access set perms = role_perms('admin') where user_id = '11111111-1111-1111-1111-111111111111';  -- undo the empty-ticks test above
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"email":"admin@example.com"}';
select import_orders('[{"order_number":"DEL-1","sku":"PR-STK","quantity":1}]');
select perms from set_user_access('55555555-5555-5555-5555-555555555555', 'Pat Packer', 'staff', array['ship','manage_products'], true);
set request.jwt.claim.sub = '55555555-5555-5555-5555-555555555555';
set request.jwt.claims = '{"email":"pat@example.com"}';
select delete_order((select id from orders where order_number='DEL-1'));                          -- expect error: product-list tick is not admin
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"email":"admin@example.com"}';
select delete_order((select id from orders where order_number='DEL-1'));                          -- admin can
select count(*) as del1_gone from orders where order_number='DEL-1';
reset role;

-- ---------- 012: event dates from OHQ (set by the shipstation-sync server function) ----------
\echo '--- order event dates'
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"email":"admin@example.com"}';
select import_orders('[{"order_number":"CM-EP-T1","sku":"PR-STK","quantity":1},{"order_number":"CM-EP-T2","sku":"PR-STK","quantity":1}]');
select set_order_event_dates('[{"order_number":"cm-ep-t1","shipstation_order_id":"583840101","ohq_event_id":"16020","original_event_date":"2026-12-16","event_date":"2027-01-09"},
                               {"order_number":"CM-EP-T2","ohq_event_id":"16021","original_event_date":"2026-12-20","event_date":"2026-12-20"},
                               {"order_number":"CM-EP-NOPE","event_date":"2027-01-01"}]');                      -- updated 2, not_found 1
select order_number, shipstation_order_id, ohq_event_id, original_event_date, event_date, event_date_changed, event_checked_at is not null as checked
  from order_summary where order_number like 'CM-EP-T%' order by order_number;                          -- T1 changed, T2 not
select set_order_event_dates('[{"order_number":"CM-EP-T1","event_date":"2026-12-16"}]');                -- date moved back: keeps the rest
select event_date_changed, ohq_event_id from order_summary where order_number = 'CM-EP-T1';             -- f, 16020
select set_order_event_dates('[{"order_number":"CM-EP-T2","event_date":"2026-12-20","ohq_event_status":" Cancelled "}]');  -- status stored lower-case
select event_cancelled, ohq_event_status from order_summary where order_number = 'CM-EP-T2';            -- t, cancelled
select set_order_event_dates('[{"order_number":"CM-EP-T2","event_date":"2026-12-20","ohq_event_status":"<script>"}]');      -- odd status: stored as null, no error
select event_cancelled, ohq_event_status is null as status_cleared from order_summary where order_number = 'CM-EP-T2';  -- f, t
select set_order_event_dates('[{"order_number":"CM-EP-T1","ohq_event_id":"abc"}]');                     -- expect error: not an OHQ id
select set_order_event_dates('[{"order_number":"CM-EP-T1","event_date":"next week"}]');                 -- expect error: bad date
set request.jwt.claim.sub = '44444444-4444-4444-4444-444444444444';
set request.jwt.claims = '{"email":"viewer@example.com"}';
select set_order_event_dates('[{"order_number":"CM-EP-T1","event_date":"2027-02-01"}]');                -- expect error: viewer can't
reset role;

-- ---------- 013: disposable view-only links ----------
\echo '--- view-only links'
set role authenticated;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
set request.jwt.claims = '{"email":"staff@example.com"}';
select create_view_link('for finance');                                                         -- expect error: only admins
select * from list_view_links();                                                                -- expect error: only admins
select count(*) from view_links;                                                                -- expect error: table is closed
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"email":"admin@example.com"}';
select (create_view_link('for finance') ->> 'token') as tok \gset
select length(:'tok') as token_length, (select count(*) from list_view_links()) as links,
       (select created_by_email from list_view_links() limit 1) as by_whom;                     -- 64, 1, admin@example.com
reset role;
select count(*) as token_not_stored from view_links where token_hash = :'tok';                  -- 0: only the fingerprint is kept
set role anon;
select view_link_snapshot(:'tok', 'guess');                                                     -- expect error: not opened yet
select (claim_view_link(:'tok') ->> 'secret') as sec \gset
select claim_view_link(:'tok') ->> 'secret' as second_browser;                                  -- '' (017: shared links open for everyone)
select claim_view_link('not-a-real-link');                                                      -- expect error: expired/unknown
select jsonb_array_length(s -> 'stock') > 0 as has_stock, jsonb_array_length(s -> 'orders') > 0 as has_orders,
       jsonb_array_length(s -> 'movements') > 0 as has_history, jsonb_array_length(s -> 'addresses') = 0 as no_addresses,
       s ? 'team' as has_team, (s -> 'movements' -> 0 -> 'item' ->> 'sku') is not null as history_has_items
  from view_link_snapshot(:'tok', :'sec') s;                                                    -- t t t t f t
select view_link_snapshot(:'tok', 'any-key') ->> 'include_addresses' as shared_needs_no_key;    -- false
select create_view_link('x');                                                                   -- expect error: anon can't create
select revoke_view_link(gen_random_uuid());                                                     -- expect error: anon can't revoke
reset role;
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"email":"admin@example.com"}';
select revoke_view_link((select id from list_view_links() limit 1));
select revoked_at is not null as revoked, claimed_at is not null as claimed from list_view_links() limit 1;  -- t, t
reset role;
set role anon;
select view_link_snapshot(:'tok', :'sec');                                                      -- expect error: revoked
reset role;
-- 017: hours, addresses option, open count, and older single-use links
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"email":"admin@example.com"}';
select create_view_link('too long', 73);                                                        -- expect error: 1 to 72 hours
select create_view_link('too short', 0);                                                        -- expect error: 1 to 72 hours
select (create_view_link('with addresses', 24, true) ->> 'token') as tok3 \gset
select round(extract(epoch from (expires_at - created_at)) / 3600) as hours, include_addresses, multi_use
  from list_view_links() where note = 'with addresses';                                         -- 24, t, t
select round(extract(epoch from (expires_at - created_at)) / 3600) as default_hours, include_addresses
  from list_view_links() where note = 'for finance';                                            -- 5, f
reset role;
set role anon;
select claim_view_link(:'tok3') is not null as opened;
select jsonb_array_length(view_link_snapshot(:'tok3', '') -> 'addresses') > 0 as has_addresses; -- t
reset role;
select open_count from view_links where token_hash = _view_hash(:'tok3');                       -- 1
select open_count from view_links where token_hash = _view_hash(:'tok');                        -- 2
update view_links set multi_use = false, claimed_at = null, secret_hash = null where token_hash = _view_hash(:'tok3');
set role anon;
select (claim_view_link(:'tok3') ->> 'secret') as sec3 \gset
select claim_view_link(:'tok3');                                                                -- expect error: single-use link already used
select view_link_snapshot(:'tok3', 'wrong-key');                                                -- expect error: wrong browser key
select view_link_snapshot(:'tok3', :'sec3') is not null as single_use_still_works;              -- t
reset role;
-- expiry: an unopened link stops working once its time is up
set role authenticated;
select (create_view_link() ->> 'token') as tok2 \gset
reset role;
update view_links set expires_at = now() - interval '1 second' where token_hash = _view_hash(:'tok2');
set role anon;
select claim_view_link(:'tok2');                                                                -- expect error: expired
reset role;

-- ---------- 014: scheduled sync and Slack alert ----------
\echo '--- scheduled sync'
set role authenticated;
set request.jwt.claim.sub = '55555555-5555-5555-5555-555555555555';
set request.jwt.claims = '{"email":"packer@example.com"}';
select mark_shipstation_seen('["cm-ep-t1", "NOT-AN-ORDER"]') as seen;                          -- 1 (case-insensitive)
select shipstation_seen_at is not null as seen_t1 from order_summary where order_number = 'CM-EP-T1';   -- t
select mark_shipstation_seen('{"x":1}');                                                       -- expect error: must be a list
select (value)::int as lead_days from app_settings where key = 'ship_lead_days';              -- 10
select count(*) >= 0 as can_read_runs from sync_runs;                                           -- t
insert into app_settings values ('x', '1');                                                    -- expect error: read-only
insert into sync_runs (ok) values (true);                                                      -- expect error: read-only
select cron_secret_ok('anything');                                                             -- expect error: not for people
set request.jwt.claim.sub = '44444444-4444-4444-4444-444444444444';
set request.jwt.claims = '{"email":"viewer@example.com"}';
select mark_shipstation_seen('["CM-EP-T1"]');                                                  -- expect error: viewer can't
-- Supabase's own server functions (service role, no user) pass permission checks
set request.jwt.claim.sub = '';
set request.jwt.claims = '{"role":"service_role"}';
select mark_shipstation_seen('["CM-EP-T2"]') as service_seen;                                  -- 1
select (set_order_event_dates('[{"order_number":"CM-EP-T2","event_date":"2026-12-20"}]') ->> 'updated') as service_dates;  -- 1
set request.jwt.claims = '{"role":"authenticated"}';
select mark_shipstation_seen('["CM-EP-T2"]');                                                  -- expect error: no user, not service
reset role;
set role anon;
select count(*) from app_settings;                                                             -- expect error: anon
select count(*) from sync_runs;                                                                -- expect error: anon
reset role;
select cron_secret_ok('anything') as no_vault_no_entry;                                        -- f

-- ---------- 016: on order (reorders) ----------
\echo '--- on order'
select id as kb from items where sku = 'PZ-KB-120' \gset
select id as ban from items where sku = 'EV-BAN' \gset
select id as stk from items where sku = 'PR-STK' \gset
set role authenticated;
set request.jwt.claim.sub = '55555555-5555-5555-5555-555555555555';
set request.jwt.claims = '{"email":"packer@example.com"}';
select mark_item_ordered(:'kb');                                                              -- expect error: needs Inward
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
set request.jwt.claims = '{"email":"staff@example.com"}';
select mark_item_ordered(:'kb', 'someone else') ->> 'ordered_by' as first_by;                -- staff@example.com (p_by ignored for people)
select mark_item_ordered(:'kb') ->> 'status' as again;                                        -- already
select count(*) as on_order from items_on_order;                                              -- 1
select clear_item_ordered(:'kb') as undone;                                                   -- t
select count(*) as on_order_after from items_on_order;                                        -- 0
select mark_item_ordered(:'kb') ->> 'status' as marked_again;                                 -- marked
-- an event return isn't a delivery; a purchase inward is
select count(*) from record_batch('inward', jsonb_build_array(jsonb_build_object('item_id',:'ban','quantity',1)), 'Event return', 'ORD-1');
select mark_item_ordered(:'ban') ->> 'status' as ban_marked;
select count(*) from record_batch('inward', jsonb_build_array(jsonb_build_object('item_id',:'ban','quantity',1)), 'Event return', 'ORD-1');
select exists (select 1 from items_on_order where item_id = :'ban') as still_on_order_after_return;   -- t
select count(*) from record_batch('inward', jsonb_build_array(jsonb_build_object('item_id',:'kb','quantity',3)), 'Purchase order', 'PO-77', 'Logitech');
select exists (select 1 from items_on_order where item_id = :'kb') as kb_still_on_order;      -- f: delivered
select mark_item_ordered(:'kb') ->> 'status' as kb_new_order;                                 -- marked (the delivered one is closed)
select mark_item_ordered(gen_random_uuid());                                                 -- expect error: no such item
insert into reorders (item_id, ordered_by, source) values (:'kb', 'x', 'app');               -- expect error: read-only
-- three weeks and still nothing: overdue, and marking again starts a new order
reset role;
update reorders set ordered_at = now() - interval '22 days' where item_id = :'ban' and cleared_at is null;
set role authenticated;
select overdue from items_on_order where item_id = :'ban';                                    -- t
select mark_item_ordered(:'ban') ->> 'status' as ban_reordered;                               -- marked
select overdue as overdue_now from items_on_order where item_id = :'ban';                     -- f
-- Slack (service role) passes the person's name
set request.jwt.claim.sub = '';
set request.jwt.claims = '{"role":"service_role"}';
select clear_item_ordered(:'ban', 'Asha (Slack)') as slack_undo;                              -- t
select mark_item_ordered(:'ban', 'Asha (Slack)') ->> 'ordered_by' as slack_by;                -- Asha (Slack)
reset role;
select source, cleared_by from reorders where item_id = :'ban' order by id;                   -- app/ordered again, app/Asha (Slack), slack/null
set role authenticated;
set request.jwt.claims = '{"role":"service_role"}';
select mark_item_ordered(:'stk');                                                             -- expect error: who is missing
reset role;
set role anon;
select mark_item_ordered(:'stk', 'x');                                                        -- expect error: anon
select count(*) from items_on_order;                                                          -- expect error: anon
reset role;

-- ---------- 018: stock calculations on hold ----------
\echo '--- stock calculations on hold'
-- T1 was listed by one pull, then a later pull listed only T2: T1 counts as gone from ShipStation
select order_number, shipstation_closed_at is not null as closed, progress from order_summary
 where order_number in ('CM-EP-T1', 'CM-EP-T2') order by 1;                                    -- T1 t open, T2 f open (hold is off)
set role authenticated;
set request.jwt.claim.sub = '55555555-5555-5555-5555-555555555555';
set request.jwt.claims = '{"email":"packer@example.com"}';
select set_inventory_on_hold(true);                                                             -- expect error: admin only
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"email":"admin@example.com"}';
select set_inventory_on_hold(true) as on_hold;                                                  -- t
select progress from order_summary where order_number = 'CM-EP-T1';                             -- shipped_in_shipstation
select mark_shipstation_seen('[]') as empty_pull;                                               -- 0, and closes nothing
select shipstation_closed_at is null as t2_still_open from order_summary where order_number = 'CM-EP-T2';  -- t
select mark_shipstation_seen('["CM-EP-T1"]', '["in"]') as back;                                 -- 1: T1 is back; T2 has no country, stays
select order_number, shipstation_closed_at is not null as closed, progress from order_summary
 where order_number in ('CM-EP-T1', 'CM-EP-T2') order by 1;                                    -- T1 f open, T2 f open
select mark_shipstation_seen('["CM-EP-T1"]', '"IN"');                                           -- expect error: countries must be a list
select mark_shipstation_seen('["CM-EP-T1"]') as all_countries;                                  -- 1: T2 (any country) now gone
select progress from order_summary where order_number = 'CM-EP-T2';                             -- shipped_in_shipstation
select set_inventory_on_hold(false) as on_hold;                                                 -- f
select progress from order_summary where order_number = 'CM-EP-T2';                             -- open (stock counts again)
reset role;
set role anon;
select set_inventory_on_hold(true);                                                             -- expect error: anon
reset role;
