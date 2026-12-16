# Tests (for developers)

- `node tests/logic.test.js` checks the inventory rules in `js/logic.js`, including orders and reading a ShipStation CSV.
- `test.sql` checks the same rules in the database. Run it against a throwaway local Postgres:
  `psql -f tests/supabase_stub.sql -f supabase/schema.sql` then `psql -f tests/test.sql 2>&1 | grep -c ERROR`.
  Expect **73** errors: every line marked `-- expect error` must fail with a clear message, and nothing else.
  (`supabase_stub.sql` fakes Supabase's `auth` and `storage` schemas so the schema runs outside Supabase.)
- `admin-users.test.ts` checks the user-management server function.
- `shipstation-ohq.test.ts` and `shipstation-sync.test.ts` check the ShipStation / OHQ code and the `shipstation-sync`
  server function against fakes: `node --test tests/shipstation-ohq.test.ts tests/shipstation-sync.test.ts`.
- `fixtures/shipstation_sample.csv` is a small made-up ShipStation export for trying the order import
  (two India orders and one US order that the India filter skips).

See `docs/HANDBOOK.md`, section 8, for the full testing and release checklist.
