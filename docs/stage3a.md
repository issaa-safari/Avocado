# Stage 3A: payer and cargo owner of a Job File

Built 21/12/2026. Local tests passed. **Not released.**

## The rule
Every Job File now has **one** cargo owner:
1. the owner set by job control for that file (Job control → Cargo owners), else
2. the **customer**, if its spelling is linked to a client, else
3. the **consignee**, if its spelling is linked to a client, else
4. **not known** (flagged to job control, as before).

The customer is always the payer. When the payer is a real client (RVP, Boma Mabati), it is that client's cargo. When the payer is your own account, an agent, a haulier or a bank ("Not a cargo owner"), the cargo belongs to the consignee.

## What changed
- Migration `20261226000100_cargo_owner.sql`:
  - one-owner rule (`app.file_owner_clients`, same name, so allocation, search, flags and site visits all follow it);
  - `job_file_owners`: owner set by job control, with who, when and why; RLS; audited; amendments share it;
  - spellings that only add " - 1", " - USD", " USD", " KES AC" or " USD AC" follow the spelling without it (`auto_from`); changing or undoing the original changes its followers;
  - `map_ethos_name_new_client`: add an Ethos company as a client and link it in one step (Master data);
  - `job_file_owner_list` / `set_job_file_owner`: job control only.
- App:
  - new page **/jobs/owners** (job control): To check / Owner not known / Set by staff / All;
  - link "Cargo owners" on Job control;
  - Ethos names: **New client…** button, help text, "same company (automatic)" label.

## Tests
- DB 300/300 (13 new in `tests/db/cargo-owner.test.ts`)
- unit 240/240
- type check and lint clean
- rollback test PASSED: functions, triggers and columns are identical to before, and the data is kept
- local 320 px: screenshots in `docs/screens/stage3a`; no page errors, no sideways scrolling; a dispatcher is refused /jobs/owners

## Before / after (production, read-only, 21/12/2026)
| | Before | After |
|---|---|---|
| Job Files (not cancelled) | 207 | 207 |
| with 2 owners | 1 | 0 |
| with 1 owner | 76 | 77 |
| owner not known | 130 | 130 (shrinks as companies are linked) |
| files whose owner changes | | 1: SAL-ORD-2026-00055, Apex/Roofings → Apex (customer) |
| allocation lines (30 days) that the new rule would refuse | | 0 of 261 |
| waiting spellings that follow automatically now | | 0 (7 pairs follow as soon as one of them is decided) |

## Release order
1. Apply the migration `cargo_owner`.
2. Push the app to `claude/new-session-jwbjkc` (Cloudflare deploy).
3. Check /jobs/owners and Ethos names on the phone.

No Edge Function changes.

## Rollback (one transaction)
1. `psql "$DB" -v ON_ERROR_STOP=1 --single-transaction -f supabase/rollback/stage3a-owner/rollback.sql`
2. Redeploy the Stage 2C app (6850733).

Owners set by job control and the "follows" markers move to the schema `rollback_stage3a`; every decision is kept.
