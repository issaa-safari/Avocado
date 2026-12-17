# Auto Trucks Ops — ops.autotrucks.co.ke

Daily truck allocations and shift trip reports for **Auto Trucks Logistics Limited**.
It replaces the WhatsApp allocation and trip-report messages.

> Developers: see [docs/DEPLOY.md](docs/DEPLOY.md) for setup, tests and deployment.

---

## For the office (no coding needed)

### Who can do what

Each person gets their own **permissions** (tick boxes) and **bases**. Set them under **Users** (admin).

| Permission | Lets them |
|---|---|
| View allocations | Open the allocation screen, read only |
| Enter and change allocations | Make and change allocations; add a truck to a job from the shift report |
| Enter trips | Enter the shift report |
| Close the shift | Close a shift report |
| Reopen a closed shift | Reopen a closed shift report (with a reason) |
| Reports | Make the PDF and share it on WhatsApp |
| Dashboard | Fleet status, flags and trends |
| History and downloads | Search the past, download Excel / CSV |
| Master data | Check and merge trucks, drivers, clients, places |
| Users | Add people and set their permissions |
| Any date | Work on and see any day. Without it: work on yesterday to tomorrow, see from yesterday on |

**Bases:** tick one or more bases, or **All bases**. People enter work only for their bases. Everyone sees the
whole fleet for the days they can see (so a dispatcher can spot a truck busy at another base).

**Presets** (the old roles) tick the boxes in one go, then you can change any box:

| Preset | Permissions |
|---|---|
| **Admin** | Everything, all bases |
| **Manager** | View allocations, reports, dashboard, history; all bases |
| **Dispatcher** | Allocations, shift report (enter, close, reopen), reports |
| **Shift clerk** | Shift report (enter, close), reports |

All of this is locked in the database, not just hidden on screen.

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
   - **What they can do**: pick a preset under **Start from** (Shift clerk, Dispatcher, Manager, Admin), then tick or
     untick any box. **Bases**: tick their base(s), or **All bases**.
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
   No allocation yet? **Copy yesterday's allocation** fills in yesterday's jobs and trucks; change what's different.
   At Mombasa, a new shift allocation offers **Copy the 1st shift allocation** (the shift before it; the 1st shift
   copies the whole day, else last night's 3rd). Same-day copies keep each job's status.
   Each truck has its own status (e.g. **Arrived** while the job is On Way): pick it under the truck on the saved
   allocation. Changing the job's status sets it for all its trucks.
   A **No GPS** badge marks a truck not linked to a GPS unit in Wialon; set the unit in Master data → Trucks
   (*GPS unit (Wialon ID)*).
   **Mombasa: whole day or per shift.** Tap **Whole day** for one allocation for the day, or **1st / 2nd / 3rd** to
   allocate before each shift (allocation → shift report → allocation → shift report). A shift's allocation starts
   empty. A ✓ shows which allocations the day already has. A shift without its own allocation works to the whole
   day's, or if there is none, to the shift before. The same truck can be on the 1st and 2nd shift's lists, but
   never at two bases on the same day.
2. For each job fill in **Job type**, **Client**, **From** and **To** (vessel, cargo and note if needed) — once per job.
3. Under the job tap the **Truck** box and type part of the plate (`563` is enough). The usual trailer and
   driver fill in by themselves; change them if needed. **+ Add truck to this job** for more trucks.
   A truck with no driver or trailer yet gets a gentle reminder — you can still save and add them later.
4. **+ Add new job** for the next job. Tap **Save allocation** at the bottom.
5. If a truck is already on another list today the app asks **"Change of plan? … Move it?"**. Tap
   **Yes, move it here** to move it (the old line is kept in the history), or pick another truck.
6. A driver or trailer can't be on two trucks the same day — the app shows which truck has them.
7. Lost signal or closed the page before saving? Open Allocation again and tap **Continue editing**.

**Once saved, the allocation is locked.** It shows as a read-only list with *Last saved … by …*. To change it:

- **Change** on a truck: swap the truck, driver or trailer. **Take off** removes the truck from the job.
- The app asks **why**: *Breakdown · Driver absent · Client changed plan · Moved to another job ·
  Wrong entry (typing mistake) · Other (type it)*. *Wrong entry* fixes a typing mistake and is **not** counted as a
  change of plan on the dashboard. Filling in a driver or trailer that was empty needs no reason.
- **→ Loading** (the next status) moves a job on with one tap. **Cancel job** asks for the reason.
- **Edit the allocation** to add jobs or trucks or change job details; changes that need a reason are asked
  for in one **Why the change?** box before saving.
- Each job has a **Changes** list: what changed, why, who and when.
- Already sent the PDF to WhatsApp? A **Changed after sharing** box appears: **Send update on WhatsApp** sends only
  the changes (e.g. *KDX566S replaced by KDX572R (Breakdown – gearbox)*).

### How to enter a shift report (clerk or dispatcher)

**Mombasa** reports **1st, 2nd and 3rd shift**, with the trucks on **shunting jobs** only (transport, yard and
standby trucks are not on Mombasa's shift list; National Cement packages trucks go on a **Packages Shunting** job so
they are). **Nairobi and Naivasha** have **one shift report for the whole day**, listing **every allocated truck**.

1. Tap **Shift report** on the home screen.
2. Check the **date** and, at Mombasa, tap the **shift** (1st 06:00–15:00, 2nd 15:30–23:00, 3rd 23:00–05:30). Before 10:00
   the app opens on **last night's 3rd shift**, which belongs to yesterday's date (the day it started); then today's
   1st, and from 19:00 today's 2nd. Nairobi and Naivasha show **Whole day** only.
3. The list shows the trucks on **shunting jobs** in the allocation this shift works to (it says which, e.g.
   *Trucks from the 2nd shift allocation*), with a bar showing *N of M allocated trucks reported*.
   Tap a truck:
   - type the **trips** (containers, coils or bags depending on the cargo);
   - add the **DN / gate pass**, **container no.** and **weight** if you have them;
   - another gate pass or container for the same truck? Tap **+ Another gate pass**.
   - the truck didn't work? Tap **NIL – didn't work** and choose why: *Breakdown · No cargo · Waiting at port ·
     Driver absent · Other* (for *Other*, type the reason).
   - the trip **hasn't reached its destination yet** at the end of the shift? Tick **Still on the road**. It counts
     0 now and the truck shows 🚚 *On the road* (that counts as reported, no NIL needed).
4. Tap **Save** for that truck. It turns green ✓. Do the next truck.
5. A truck that worked but isn't on the allocation: **Add other truck** at the bottom. It is marked *Not on allocation*.
   The dispatcher (or admin) can then pick the job and tap **Add to allocation**.
6. When every truck is done, tap **Close the … shift**. If a truck is missing the app lists it — enter its trips
   or mark it NIL. Once closed the report is **locked** and **Make PDF report** appears.
7. **Trips on the road:** every later shift report shows the truck as *🚚 On the road since 09/12 1st shift*
   until someone taps **Arrived** in the shift it got there. The trip then counts in that shift (trips, units,
   weight), and the shifts it was on the road through still count the truck as reported.
8. Something wrong after closing? Someone with **Reopen a closed shift** taps **Reopen to make changes** and says why.
   Close it again afterwards and share the new PDF.

The app refuses a DN / gate pass number that was already used and tells you when and on which truck. If the same
container was already reported on that truck in the last 2 days it asks before counting it again.

### How to send the allocation or shift report to WhatsApp

1. After saving the allocation (or closing the shift), scroll to **Report & share** at the bottom of the screen,
   or tap **Reports** on the home screen and choose the day.
2. Tap **Make PDF report**.
3. Tap **Share PDF (WhatsApp…)**, choose **WhatsApp** and the group. The PDF itself is sent.
   Or tap **Send as WhatsApp message** to send the list as text with a link to the PDF.
4. The PDF link works for **7 days** for anyone in the group, without logging in.

Changed the plan after sending? Use **Send update on WhatsApp** (only the changes), or tap **Make PDF report** again
and share the new PDF.

### How to add a truck

- **While allocating**: type the plate; if it isn't in the fleet, the app suggests the closest
  plate (for example KDX672R → KDX572R?) and lets you add it as a new truck. New trucks added by staff are
  marked **added by staff** for the admin to check.
- **Admin**: home → **Master data** → **Trucks** → **+ Add a truck**. Type the plate in any format
  (`kdx 566 s` is saved as `KDX566S`), choose the base, type, own or hired, and the usual driver and trailer.
  Drivers, trailers, clients, places and cargo types are added the same way on their own tabs.

### How to check what staff added, and merge duplicates (admin)

When staff add a new truck, driver, client or place while working, it is marked **Added by staff**. The home
screen shows **Master data – N to check**.

1. Home → **Master data**. Each tab shows how many values wait to be checked.
2. For each value:
   - Spelled right? Tap **✓ Correct**.
   - Spelling wrong but no other copy exists? Tap **Edit**, fix it, **Save**.
   - A duplicate of an existing value? The app shows **Looks like: …** (for example *Charles Lenjo* looks like
     *Charles Lejo*). Tap **Merge…**, check who to keep, then **Merge into …**. Every allocation and trip of the
     duplicate moves to the kept name, and the duplicate is hidden. History stays complete.
3. A truck sold or a driver who left: tap **Hide**. They no longer appear in the pickers, but stay in history.
   Tick **Show hidden** to bring one back.

The app won't merge two drivers (or trucks, or trailers) that are both on the allocation on the same day: fix that
day first.

### Dashboard (admins and managers)

Home → **Dashboard**. Pick a day and a base (or all bases).

- **Fleet**: every truck that day, with its job, route, driver, trailer and what the shift report says.
  The chips at the top count and filter the trucks that need a look:
  - **No shift report**: on a shunting job, but nobody reported it.
  - **Allocated, 0 trips**: on the allocation, reported NIL.
  - **Trips but not allocated**: trips reported, but the truck wasn't on the allocation.
  - **Idle 2+ days**: no allocation and no trips for 2 days or more.
- **Trends** for the last 7, 14, 30 or 90 days: trips per day, idle trucks, trucks allocated, changes of plan,
  trips per truck and per client. Point at (or tap) a bar for its number; **Show as table** lists them all.

### History and Excel / CSV downloads (admins and managers)

Home → **History**. Choose **Trips** (shift reports) or **Allocations**, the dates, and any of base, truck, driver,
client or a DN / gate pass / container number. The newest 200 rows show on screen; **Download Excel** or
**Download CSV** gets every matching row (up to a year at a time). Dates are dd/mm/yyyy in both.

### GPS (Wialon) and the Control page

GPS comes from Wialon by itself: positions every 15 minutes, today's km, site visits, speeding and long stops
every hour, and the whole of yesterday again at 00:30. Nothing to type.

- **Allocation**: under each truck, km that day and (today) where it was last seen, with a map link. A yellow box
  warns of trucks **allocated but not moving** (under 2 km, from 12:00) and trucks **moving with no allocation**
  (over 20 km).
- **Shift report**: each truck shows the GPS sites it was at during the shift. A trip on the road shows where GPS
  saw it arrive, to help decide when to tap **Arrived**.
- **Control** (home screen, for managers and admins): per base and day — waiting time exceeded, moved with no
  allocation, allocated and didn't move, tracker silent over 6 hours, speeding over 80 and 100 km/h, stops over
  2 hours outside geofences, client visits over 8 hours.
- **Waiting time**: a visit to a customer geofence longer than the client's **free hours** (3 unless changed in
  Master data → Clients) shows as *"KDX565S at Roofings: 7.5 h, 4.5 h over"* on Control and the Dashboard.
- **Monthly statement**: Control → *Client waiting-time statement*: pick the client and month → **Download PDF**
  or **Download Excel**.
- **Link customer sites to clients** (admin, once per new geofence): Master data → Clients → *GPS sites*.
- **Geofence gaps** (home screen or Control → *Geofence gaps*, for managers and admins): places where trucks
  stopped 30 minutes or more outside known sites (customer, loading, yard, border), worst first. Each place says
  what to do — **New** geofence (with a suggested radius), make the nearest one **Bigger**, or give a geofence a
  **Site type** — with **Directions** for the phone. Trucks parked there now are shown in red. Fix the geofence in
  Wialon; the place drops off the list after the next GPS update. A place that is fine as it is (a driver's home,
  a fuel station): tap *Ignore this place…*, say why, **Ignore**. It moves to **Ignored** and can be brought back.
  The page also lists geofences lying inside another (duplicates) and geofences Wialon no longer has.

Trucks without a GPS unit are not checked. The Wialon token is a Supabase secret (`WIALON_TOKEN`), never in the code.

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
| 5 | Dashboard, history, exports, master data editor | ✅ live |
| 5b | Locked allocation with change reasons, change log, WhatsApp updates; shift close / reopen, NIL reasons | ✅ live |
| 5c | Shift reports for Mombasa shunting only; allocations per shift (Mombasa) | ✅ live |
| 5d | Permissions per person (tick boxes and bases) instead of fixed roles; trips still on the road | ✅ live |
| GPS 1–2 | Trucks linked to Wialon; GPS km, positions, site visits, Control page, waiting time and statement | ✅ live |
| 6 | Import from the Google Sheet | next |
| 7 | Offline drafts, hardening, backups | |

See [CHANGELOG.md](CHANGELOG.md) for details.
