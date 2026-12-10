// OpenNext adapter config for Cloudflare Workers.
// Every page in this app is per-user and dynamic, so no incremental (ISR) cache is configured.
import { defineCloudflareConfig } from "@opennextjs/cloudflare";

export default defineCloudflareConfig({});
