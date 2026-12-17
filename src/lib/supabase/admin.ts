import "server-only";
import { createClient } from "@supabase/supabase-js";
import { SUPABASE_URL, assertPublicEnv } from "@/lib/env";

/**
 * Service-role client. BYPASSES RLS. Only for: creating users, resetting
 * passwords, and looking up which login belongs to a phone number. Never
 * import this from a client component.
 */
export function createAdminClient() {
  assertPublicEnv();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  return createClient(SUPABASE_URL, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
