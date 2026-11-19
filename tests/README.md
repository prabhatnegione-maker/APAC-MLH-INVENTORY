# Tests (for developers)

- `node tests/logic.test.js` checks the inventory rules in `js/logic.js`.
- `test.sql` checks the same rules in the database. Run it against a throwaway local Postgres:
  `psql -f tests/supabase_stub.sql -f supabase/schema.sql` then `psql -f tests/test.sql`.
  (`supabase_stub.sql` fakes Supabase's `auth` schema so the schema runs outside Supabase.)
