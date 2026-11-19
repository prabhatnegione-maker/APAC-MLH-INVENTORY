\set ON_ERROR_STOP 0
\set VERBOSITY terse
-- anonymous: must be blocked
set role anon;
select count(*) from items;
select create_item('X','X','devices');
reset role;
-- signed in
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"email":"ops@example.com"}';
select sku from create_item('KB-1','Keyboard','devices','K120','pcs',5,null,20);
select create_item('kb-1','Dup','devices');                 -- dup sku (case-insensitive)
select create_item('P-1','Brochure','print',null,'pcs',0,null,0);
select create_item('Z','Bad','furniture');                  -- bad category
\set kb `echo "(select id from items where sku='KB-1')"`
select type, qty_change, balance_after from record_movement(:kb,'out',5,'Customer order','ORD-1');
select record_movement(:kb,'out',5,'Customer order',null);  -- order no required
select record_movement(:kb,'out',100,'Internal use');       -- not enough
select record_movement(:kb,'out',3,null);                   -- reason required
select record_movement(:kb,'opening',3);                    -- opening twice
select type, qty_change, balance_after from record_movement(:kb,'in',10,'New delivery / purchase','PO-9');
select type, qty_change, balance_after, reason from record_movement(:kb,'adjust',22);
select record_movement(:kb,'adjust',22);                    -- nothing to adjust
select on_hand, status from stock_levels where sku='KB-1';
-- reversal
select type, qty_change, balance_after from reverse_movement((select id from movements where reference='PO-9'),'typo');
select reverse_movement((select id from movements where reference='PO-9' and type='in'));  -- already reversed
select reverse_movement((select max(id) from movements));   -- reverse a reversal
-- ledger immutable
update movements set qty_change = 999;
delete from movements;
insert into movements(item_id,type,qty_change,balance_after) values (:kb,'in',5,5);  -- direct insert blocked
update items set sku='NEW' where sku='KB-1';                -- sku locked
update items set reorder_level=30 where sku='KB-1';
select on_hand, reorder_level, status from stock_levels where sku='KB-1';
-- import all-or-nothing
select import_items('[{"sku":"A","name":"A","category":"consumables","opening_qty":"5"},{"sku":"B","name":"","category":"print"}]');
select count(*) as items_after_failed_import from items;
select import_items('[{"sku":"A","name":"Tape","category":"consumables","opening_qty":"5","unit":"roll"},{"sku":"B","name":"Labels","category":"print","reorder_level":"2"}]');
select sku, on_hand, status from stock_levels order by sku;
select id, type, qty_change, balance_after, reason, reference, created_by_email from movements order by id;
-- archived item
update items set is_active=false where sku='A';
select record_movement((select id from items where sku='A'),'in',1);
