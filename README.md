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
`0712 345 678`) and password. Admins can tap **Log in with email instead** to type an email.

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

### How to do the day's allocation (dispatcher)

1. Tap **Allocation** on the home screen. It opens today's list for your base.
2. For each job fill in **Job type**, **Client**, **From** and **To** (vessel, cargo and note if needed) — once per job.
3. Under the job tap the **Truck** box and type part of the plate (`563` is enough). The usual trailer and
   driver fill in by themselves; change them if needed. **+ Add truck to this job** for more trucks.
4. **+ Add new job** for the next job. Tap **Save allocation** at the bottom.
5. If a truck is already on another list today the app asks **"Change of plan? … Move it?"**. Tap
   **Yes, move it here** to move it (the old line is kept in the history), or pick another truck.
6. A driver or trailer can't be on two trucks the same day — the app shows which truck has them.
7. Lost signal or closed the page before saving? Open Allocation again and tap **Restore them**.

To change the plan later in the day just edit the list and save again. **Remove** on a truck or job takes it off
(a removed job becomes *Cancelled*; nothing is deleted).

### How to enter a shift report (clerk or dispatcher)

1. Tap **Shift report** on the home screen.
2. Check the **date** and tap the **shift** (1st, 2nd, 3rd, Day or Night). In the morning the app opens on
   **last night's** Night shift, which belongs to yesterday's date. The same goes for the **3rd shift**
   (23:00–05:30): its report belongs to the day it started.
3. The list shows the trucks allocated for your base. Tap a truck:
   - type the **trips** (containers, coils or bags depending on the cargo); **0 = NIL** or tap **NIL**;
   - add the **DN / gate pass**, **container no.** and **weight** if you have them;
   - another gate pass or container for the same truck? Tap **+ Another gate pass**.
4. Tap **Save** for that truck. It turns green ✓. Do the next truck.
5. A truck that worked but isn't on the allocation: **Add other truck** at the bottom. It is marked *Not on allocation*.

The app refuses a DN / gate pass number that was already used and tells you when and on which truck. If the same
container was already reported on that truck in the last 2 days it asks before counting it again.

### How to send the allocation or shift report to WhatsApp

1. After saving (or any time), scroll to **Report & share** at the bottom of the Allocation or Shift report screen,
   or tap **Reports** on the home screen and choose the day.
2. Tap **Make PDF report**.
3. Tap **Share PDF (WhatsApp…)**, choose **WhatsApp** and the group. The PDF itself is sent.
   Or tap **Send as WhatsApp message** to send the list as text with a link to the PDF.
4. The PDF link works for **7 days** for anyone in the group, without logging in.

Changed the plan after sending? Save, then tap **Make it again** and share the new PDF.

### How to add a truck

- **While allocating**: type the plate; if it isn't in the fleet, the app suggests the closest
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
| 1 | Foundation: database, security rules, login, users, deploy | ✅ live |
| 2 | Allocation screen + business rules | ✅ live |
| 3 | Shift report screen + DN/gate pass and container checks | ✅ live |
| 4 | PDF report + WhatsApp share | ✅ live |
| 5 | Dashboard, history, exports, master data editor | next |
| 6 | Import from the Google Sheet | |
| 7 | Offline drafts, hardening, backups | |

See [CHANGELOG.md](CHANGELOG.md) for details.
