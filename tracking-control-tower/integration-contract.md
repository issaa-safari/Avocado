# Auto Trucks Tracking Control Tower — production read-only release

Production viewer uses the existing Auto Trucks login and Supabase Auto Data API.
- GPS: synchronized Wialon/SafeTrac tables; latest fix, trips, geofences, site visits and recorded stops. GPS age >15 minutes is flagged stale. Customer dwell requires a recent fix inside a customer geofence and a matching open visit. Unverified arrival is not zero delay.
- Jobs: current allocation lines and existing dispatch statuses; no fabricated dispatch timestamps.
- Ethos: real delivery trips, delivery notes and allocation links. Job Control permission required. Same truck/day evidence is a candidate only. GPS-only records require investigation, not an assertion of failed delivery.
- Existing active Dashboard permission required. Existing RLS applies. Each viewer uses their own login and JWT; no service-role credentials, source credentials, data snapshot or password stored.
- Browser requests use Supabase Auth token endpoint and authenticated GET/SELECT only. Data remains in memory; signing out clears the display. GPS refreshes every 60 seconds while open, other data approximately every 5 minutes.
- Production and test interface are isolated deployments; both may read the same authorized synchronized records. No database schema, existing ops worker, provider jobs, previous DNS records or production integrations are modified.
