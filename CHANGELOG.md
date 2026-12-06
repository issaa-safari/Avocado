# Changelog

All notable changes to ops.autotrucks.co.ke. Dates are dd/mm/yyyy.

## Phase 1 – Foundation (06/12/2026)

### Added
- Next.js 16 (App Router, TypeScript, Tailwind) app, built for Cloudflare Workers with OpenNext.
- Supabase database migrations (`supabase/migrations`):
  - bases, user profiles and roles (admin, manager, dispatcher, clerk)
  - master data: trucks, trailers, drivers, clients, places, job types, cargo types, statuses
  - daily work: allocation jobs + trucks, shift reports + trip lines, generated reports
  - audit log of every insert/update/delete (who, when, old value, new value)
- Row Level Security: staff see only today and yesterday; admin/manager see all history.
- Rules enforced in the database from day one: one active allocation per truck per day (all bases),
  one driver / one trailer per truck per day, DN / gate pass numbers unique forever, plate normalisation
  ("kdx 566 s" → KDX566S), staff-added master data flagged for review, first-name-only drivers flagged.
- Seed data: bases, job types, cargo types, statuses, clients, places.
- Login with phone number (or email) + password; no public sign-up.
- Admin "Users" page: add staff, change role/base, deactivate, reset password.
- `npm run create-admin` to create the first admin.
- Installable web app (manifest, icons, service worker with offline page).
- Tests: 39 database/RLS tests, 23 unit tests, 8 end-to-end browser checks.
- Live at https://ops.autotrucks.co.ke (Cloudflare Worker `autotrucks-ops`, Supabase project "Auto").
  Every push to `main` (and the current development branch) deploys via `.github/workflows/deploy.yml`.
