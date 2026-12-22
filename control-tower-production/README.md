# Auto Trucks Control Tower
Independent production release for the Auto Trucks operational workflow. It does not deploy or modify the existing OPS worker or database.

- Worker: `autotrucks-control-tower`, custom host `control.autotrucks.co.ke`.
- Supabase: independent Control Tower project. Browser configuration contains a publishable key only.
- Operator authentication is scoped to this database. Dashboard permission permits read-only access to evidence; allocation and shift mutations use validated RPCs and date/base authorization. The provider integrations are server-side read-only.
- Allocation requires a verified client-specific eligible Ethos file or explicit "No job file created"; exceptions require review.
- Do not copy provider credentials, service-role keys, driver personal data or database exports into this repository. Do not point this release at the existing OPS database.
- Tests: `node tests/dispatch-model.mjs`, `node tests/snapshot-api.mjs`, `node tests/live-normalize.cjs`, `node tests/live-ui.cjs`.
- Deployment configuration is in `wrangler.jsonc`. The frontend must be deployed separately; existing OPS CI/CD remains unchanged.
