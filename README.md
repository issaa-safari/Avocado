# Auto Trucks Ops — ops.autotrucks.co.ke

Daily truck allocations and shift trip reports for **Auto Trucks Logistics Limited**.
It replaces the WhatsApp allocation and trip-report messages.

> Developers: see [docs/DEPLOY.md](docs/DEPLOY.md) for setup, tests and deployment.

---

## For the office (no coding needed)

### Who can do what

| Role | Who | Can do |
|---|---|---|
| **Admin** | IT, CEO | Everything: users, master data, all history |
| **Manager** | Operations managers | See all history and dashboards |
| **Dispatcher** | Mombasa port, Nairobi/NFT, Naivasha | Enter allocations (and shift reports) for their base; sees **today and yesterday only** |
| **Shift clerk** | Shift clerks | Enter shift reports for their base; sees **today and yesterday only** |

Staff can never see older days. This is locked in the database, not just hidden on screen.

### Logging in

Open **https://ops.autotrucks.co.ke** on the phone and log in with your **phone number** (for example
`0712 345 678`) and password. Admins can log in with email instead.

**Put it on the home screen:** in Chrome tap **⋮ → Add to Home screen** (or **Install app**). It then opens like an app.

### How to add a user (admin)

1. Log in and tap **Users**.
2. Under **Add a user** fill in:
   - **Full name**: first and last name.
   - **Phone**: the number they will log in with.
   - **Email**: only if they want to log in with email instead (optional).
   - **Role** and **Base**: dispatchers and clerks must have a base. Admins and managers don't need one.
   - **First password**: at least 8 characters. Tell the person their password in person or by phone.
3. Tap **Add user**.

### How to reset a password (admin)

1. **Users** → tap the person → **Reset password**.
2. Type a new password (8+ characters) → **Reset**, then tell them the new password.

There is no "forgot password" email: staff ask the admin.

### How to block someone who left (admin)

**Users** → tap the person → untick **Active** → **Save**. They can't log in any more, but everything they
entered stays in the history. Tick it again to let them back in.

### How to add a truck

- **While allocating** (from phase 2): type the plate; if it isn't in the fleet, the app suggests the closest
  plate (for example KDX672R → KDX572R?) and lets you add it as a new truck. New trucks added by staff are
  marked **added by staff** for the admin to check.
- **Admin, before the master data screen arrives (phase 5):** open the Supabase dashboard → **Table Editor** →
  `trucks` → **Insert row**. Type the plate in any format (`kdx 566 s` is saved as `KDX566S`), choose the base,
  type (flatbed / coil_carrier / other) and ownership (own / hired).

### Dates and times

Everything uses **Nairobi time**. Dates are shown as **dd/mm/yyyy**.

---

## Project status

| Phase | What | Status |
|---|---|---|
| 1 | Foundation: database, security rules, login, users, deploy | ✅ built and tested |
| 2 | Allocation screen + business rules | next |
| 3 | Shift report screen + DN/gate pass and container checks | |
| 4 | PDF report + WhatsApp share | |
| 5 | Dashboard, history, exports, master data editor | |
| 6 | Import from the Google Sheet | |
| 7 | Offline drafts, hardening, backups | |

See [CHANGELOG.md](CHANGELOG.md) for details.
