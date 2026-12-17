# Developer guide: setup, tests, deployment

## Stack

- **Next.js 16** (App Router, TypeScript, Tailwind CSS 4), deployed to **Cloudflare Workers** with
  [OpenNext](https://opennext.js.org/cloudflare) at `ops.autotrucks.co.ke`.
- **Supabase**: Postgres, Auth, Row Level Security, (later) Storage for PDFs.
- All business dates use **Africa/Nairobi** (`app.today()` in SQL, `src/lib/dates.ts` in TS).

```
supabase/migrations/   database schema, RLS (never edit the database by hand)
supabase/seed.sql      reference data (idempotent)
supabase/config.jsonc  local Supabase settings (sign-up disabled, 8-char passwords)
src/proxy.ts           refreshes the Supabase session, sends logged-out users to /login
src/lib/auth.ts        getProfile / requireProfile / requireRole (use in every page and action)
src/lib/supabase/      server, browser and service-role (admin) clients
tests/db/              RLS + rule tests (vitest + pg, against plain Postgres with a Supabase shim)
tests/e2e/             browser smoke test (Playwright)
scripts/create-admin.ts
```

## Local development

```bash
npm install
npx supabase start                      # needs Docker; applies migrations + seed
cp .env.example .env.local              # fill in the URL / anon key / service key that `supabase start` printed
npm run create-admin -- --name "Issa" --email you@example.com --password "at-least-8"
npm run dev                             # http://localhost:3000
```

`npm run preview` builds for Cloudflare and runs it locally in the Workers runtime (`wrangler dev`, port 8787);
it reads `.dev.vars` (same keys as `.env.local`).

## Tests

```bash
npm run test:unit                        # pure functions
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres npm run test:db
npm test                                 # both
npm run lint && npm run typecheck
```

`test:db` creates a throw-away database `autotrucks_test`, applies `tests/db/supabase-shim.sql` (the
`auth.uid()` function and roles Supabase provides), every migration and the seed, then runs as different users
exactly like the API does (`set role authenticated` + JWT claims). It works against any Postgres 15+ server,
including the one `supabase start` runs (port 54322).

End-to-end (local only — it creates a test user):

```bash
npm run preview &
export BASE_URL=http://localhost:8787 E2E_ADMIN_EMAIL=... E2E_ADMIN_PASSWORD=...
npm run test:e2e                                   # login, users
psql "$LOCAL_DB" -f tests/e2e/fixtures.sql         # small test fleet + today's allocation reset
npm run test:e2e:allocation
psql "$LOCAL_DB" -f tests/e2e/fixtures.sql -f tests/e2e/shift-fixtures.sql
npm run test:e2e:shift
psql "$LOCAL_DB" -f tests/e2e/fixtures.sql -f tests/e2e/shift-fixtures.sql
E2E_DB_URL="$LOCAL_DB" npm run test:e2e:reports    # needs local Storage running (supabase start)
psql "$LOCAL_DB" -f tests/e2e/fixtures.sql -f tests/e2e/shift-fixtures.sql
E2E_DB_URL="$LOCAL_DB" npm run test:e2e:dashboard
```

The fixture files delete today's work — never run them against production.

CI (`.github/workflows/ci.yml`) runs lint, typecheck, unit + database tests and a build on every push.

## Production setup (one time)

### 1. Supabase

1. Create a project (region closest to Kenya, e.g. `eu-central-1` Frankfurt or `ap-south-1` Mumbai).
2. **Authentication → Sign In / Providers**: turn **off** "Allow new users to sign up". Keep Email enabled;
   turn **off** "Confirm email" (admins create users already confirmed). Phone provider stays off.
3. **Authentication → Policies / Password**: minimum length 8.
4. Apply the schema from this repo:
   ```bash
   npx supabase login
   npx supabase link --project-ref <project-ref>
   npx supabase db push            # applies supabase/migrations
   npx supabase db push --include-seed   # first time only: also loads supabase/seed.sql
   ```
5. Note **Project URL**, **anon (publishable) key** and **service_role (secret) key** (Project Settings → API).

### 2. Cloudflare Workers

`wrangler.jsonc` already names the Worker `autotrucks-ops` and attaches the custom domain
`ops.autotrucks.co.ke` (the `autotrucks.co.ke` zone must be in the same Cloudflare account; Cloudflare
creates the DNS record and certificate).

```bash
npx wrangler login                              # or set CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
# Public values are baked in at build time, so they must be set when building:
NEXT_PUBLIC_SUPABASE_URL=https://<ref>.supabase.co \
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon key> \
npm run deploy
npm run create-admin -- --name "Issa" --email ... --password ...   # with the production URL + service key in env
```

An API token needs: *Account → Workers Scripts: Edit*, *Zone (autotrucks.co.ke) → Workers Routes: Edit*,
*Zone → DNS: Edit* (for the custom domain).

### Notes / known limits

- `src/proxy.ts` runs on the Node.js runtime (Next 16 has no other option). OpenNext labels Node middleware on
  Cloudflare "experimental"; it is tested here in the Workers runtime (`npm run preview` + e2e). Every page and
  server action also checks the session itself (`requireProfile` / `requireRole`), so the proxy is not the
  only guard.
- Phone logins: Supabase Auth needs an email for password login, so phone users get an internal address
  `2547XXXXXXXX@phone.ops.autotrucks.co.ke` that never receives mail. The login form looks it up from the phone
  number. SMS one-time codes can be added later with a paid provider.
