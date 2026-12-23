# Auto Trucks Control Tower
Independent production release for the Auto Trucks operational workflow. It does not deploy or modify the existing OPS worker or database.

- Worker: `autotrucks-control-tower`, custom host `control.autotrucks.co.ke`.
- Supabase: independent Control Tower project. Browser configuration contains a publishable key only.
- Operator authentication is scoped to this database. Dashboard permission permits read-only access to evidence; allocation and shift mutations use validated RPCs and date/base authorization. The provider integrations are server-side read-only.
- Allocation pulls the full active Ethos customer master and consignee catalogue. Job files filter by exact ERP customer ID or normalized consignee, or both when both are selected. Saves validate the selected parties and an eligible job file (or explicit "No job file created"). Billing client and consignee are retained separately; the consignee is preferred for operational reporting when selected. Customer catalogue refreshes hourly.
- Do not copy provider credentials, service-role keys, driver personal data or database exports into this repository. Do not point this release at the existing OPS database.
- Tests: `node tests/dispatch-model.mjs`, `node tests/snapshot-api.mjs`, `node tests/live-normalize.cjs`, `node tests/live-ui.cjs`.
- Deployment configuration is in `wrangler.jsonc`. The frontend must be deployed separately; existing OPS CI/CD remains unchanged.
