# Changelog

All notable changes to ops.autotrucks.co.ke. Dates are dd/mm/yyyy.

## Fixes (06/12/2026)
- Login: "Log in with email instead" link, because phones show a number-only keypad for the phone box.
- Home: admins see a clear **Admin** section (Users, allocations for all bases) and an ADMIN badge.

## Phase 2 – Allocation screen (06/12/2026)

### Added
- **Allocation** screen (`/allocation`) for dispatchers and admins, built for phones: one job card per
  job (job type, status, client, vessel, cargo, from → to, note) with any number of trucks under it.
  Search-as-you-type pickers for every list.
- Picking a truck fills in its usual trailer and driver.
- Typing a plate that isn't in the fleet suggests the closest one ("KDX672R isn't in the fleet. Did you
  mean KDX572R?") or adds it as a new truck (flagged **added by staff**). Same for trailers, drivers
  (first name only needs a confirm), clients, places and cargo types.
- Rule 1/2 on the server: a truck already on any list today gets "Change of plan? KDX563S is already on
  HANANN INVESTMENT COMPANY LTD → NAIVASHA ICD. Move it?". Yes moves it; the old line is kept as
  **replaced** and linked to the new one (history is never deleted).
- Rule 3 on the server: a driver or trailer can't be on two trucks on the same day.
- The whole day's list saves in one go (`save_allocations` database function); removed trucks are kept
  as replaced, removed jobs become **Cancelled**. Everything goes to the audit log.
- Unsaved changes are kept on the phone (draft) and offered back after a reload or lost signal.
- "Trucks not allocated" list for the base; admins can switch base and any date, staff yesterday → tomorrow.
- Tests: 59 database tests (20 new for allocations), 28 unit tests, 9 end-to-end browser checks.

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
