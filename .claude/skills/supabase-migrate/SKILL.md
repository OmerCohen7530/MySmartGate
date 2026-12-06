---
name: supabase-migrate
description: Apply MySmartGate database changes to the live Supabase project with the Supabase CLI. Use whenever a file in web/supabase/migrations/ is created or edited, whenever tables, columns, indexes, RLS policies, triggers or RPC functions change, and always before pushing web code to main or deploying it (live code must never run ahead of the schema).
---

# supabase-migrate

Live project: ref `bjzypgpsuqpvcftvhgfp` (eu-central-1). All commands run from `web/`, where
`supabase/config.jsonc` and `supabase/migrations/` live; the link is in `web/supabase/.temp/` (git-ignored).

Supabase CLI 3.x specifics:
- Commands target the **local** stack by default: always pass `--remote` for the live project.
- Changes to the hosted project need `--yes` when run by an agent. Only add it when the user's request
  covers applying the change (e.g. "apply the migration", "deploy"); otherwise ask first.
- No database password is needed: the CLI creates a temporary login role from the `supabase login` token.

## 1. Write the migration

- One new file per change: `web/supabase/migrations/<NNN>_<snake_name>.sql`, `NNN` = next number
  (001, 002, 003, ... — the CLI treats the digits as the version). Never edit a migration that is
  already applied on the remote: add a new one.
- Idempotent (`IF NOT EXISTS`, `CREATE OR REPLACE`, `DROP ... IF EXISTS`, guarded `DO $$` blocks) and
  wrapped in `BEGIN; ... COMMIT;`.
- Functions: `SECURITY DEFINER SET search_path = ''`, schema-qualified names, explicit
  `REVOKE ... FROM PUBLIC` / `GRANT EXECUTE ... TO <role>`. New tables: `ENABLE ROW LEVEL SECURITY`.
- Keep `web/supabase/schema.sql` and the Database section of `/CLAUDE.md` in step.

## 2. Check the CLI can reach the project

```bash
cd web
supabase projects list            # AccessTokenRequiredError -> not logged in
cat supabase/.temp/project-ref    # missing -> not linked
```

- Not logged in / token expired: stop and ask the user to run `supabase login` in their own terminal
  (browser sign-in; never ask for or handle the token yourself). Continue when they say it is done.
- Not linked: `supabase link --project-ref bjzypgpsuqpvcftvhgfp`.

## 3. Push

```bash
supabase migration list --remote          # JSON: entries with an empty "remote" are pending
supabase db push --remote --dry-run       # shows exactly which files will run
supabase db push --remote --yes           # applies them in order, records them in supabase_migrations
supabase migration list --remote          # every "local" now has a matching "remote"
```

- A migration that was run by hand in the SQL editor (not recorded as applied) must be marked first:
  `supabase migration repair --remote --yes --status applied <NNN>`. Check the object really exists before repairing.
- If `db push` fails, the transaction rolls back: read the error, fix the migration with a new file (or
  fix the unapplied file), push again. Never `repair` a failed migration to make it look applied.

## 4. Verify on the live database

Probe the new objects through PostgREST with the service-role key from `web/.env.local`, without
printing the key:

```bash
set -a; source .env.local; set +a
curl -s "$NEXT_PUBLIC_SUPABASE_URL/rest/v1/<table>?select=<new_column>&limit=0" \
  -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" -w " %{http_code}\n"
```

200 = present; 404 / `42703` = missing. For an RPC, a call with dummy arguments should fail with the
function's own error (e.g. `28000 invalid device credentials`), not `PGRST202` (function not found).
Report to the user which migrations were applied.

## Order with code changes

Migration first, then `git push origin main` / deploy (see the `deploy-prod` skill). If code that
needs the new schema is already live, push the migration immediately.
