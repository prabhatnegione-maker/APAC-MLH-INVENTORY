-- Rule tests. Every line marked "-- expect error" must fail with the message shown in the output.
\set ON_ERROR_STOP 0
\set VERBOSITY terse
insert into auth.users values ('11111111-1111-1111-1111-111111111111','admin@example.com'), ('22222222-2222-2222-2222-222222222222','staff@example.com');
insert into public.admins (user_id) values ('11111111-1111-1111-1111-111111111111');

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
select create_item('PR-X','Poster','print','Posters');              -- expect error: print kind
select create_item('Z','Bad','devices','x');                        -- expect error: category
select create_item('Z2','No kind','consumables','');                -- expect error: kind required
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
update items set sku='NEW' where sku='PZ-KB';                        -- expect error
update items set kind='Posters' where sku='PR-STK';                  -- expect error: print kind
update items set kind='Mechanical keyboards', reorder_level=30 where sku='PZ-KB';
-- import
select import_items('[{"sku":"A","name":"Tape","category":"consumables","kind":"Tapes","opening_qty":"5"},{"sku":"B","name":"Flyer","category":"print","kind":"Posters"}]');  -- expect error: row 2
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
