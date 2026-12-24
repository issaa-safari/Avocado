/* eslint-disable -- Deno entry point. */
// @ts-nocheck
import { staffAccounts } from "./handler.mjs";
Deno.serve((req) => staffAccounts(req, {
  url: Deno.env.get("SUPABASE_URL")!,
  anonKey: Deno.env.get("SUPABASE_ANON_KEY")!,
  serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
}));
