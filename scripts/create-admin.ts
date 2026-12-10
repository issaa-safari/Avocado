// Creates (or resets) an admin login. Use once to create the first admin;
// after that, admins add users from the Users page.
//
//   npm run create-admin -- --name "Issa" --email issa@autotrucks.co.ke --password "..."
//   npm run create-admin -- --name "Issa" --phone 0712345678 --password "..."
//
// Reads NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from .env.local or the environment.
import { config } from "dotenv";
import { parseArgs } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { normalizePhone } from "../src/lib/phone";
import { loginEmailFor, MIN_PASSWORD } from "../src/lib/users";

config({ path: ".env.local", quiet: true });

const { values } = parseArgs({
  options: {
    name: { type: "string" },
    email: { type: "string" },
    phone: { type: "string" },
    password: { type: "string" },
  },
});

function fail(msg: string): never {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) fail("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (e.g. in .env.local).");
if (!values.name) fail("--name is required");
if (!values.password || values.password.length < MIN_PASSWORD) fail(`--password must be at least ${MIN_PASSWORD} characters`);
const phone = values.phone ? normalizePhone(values.phone) : null;
if (values.phone && !phone) fail("--phone is not a valid number");
const email = values.email?.toLowerCase() ?? null;
if (!phone && !email) fail("give --email or --phone");

const loginEmail = loginEmailFor({ email, phone });
const supabase = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });

async function main() {
  // Existing login? reset its password and make it admin.
  const { data: list, error: listErr } = await supabase.auth.admin.listUsers({ perPage: 1000 });
  if (listErr) fail(listErr.message);
  let id = list.users.find((u) => u.email === loginEmail)?.id;

  if (id) {
    const { error } = await supabase.auth.admin.updateUserById(id, {
      password: values.password,
      ban_duration: "none",
      app_metadata: { role: "admin" },
    });
    if (error) fail(error.message);
    console.log(`• Login ${loginEmail} already existed: password reset.`);
  } else {
    const { data, error } = await supabase.auth.admin.createUser({
      email: loginEmail,
      password: values.password,
      email_confirm: true,
      app_metadata: { role: "admin" },
      user_metadata: { full_name: values.name },
    });
    if (error || !data.user) fail(error?.message ?? "could not create user");
    id = data.user.id;
    console.log(`• Created login ${loginEmail}`);
  }

  const { error } = await supabase.from("profiles").upsert({
    id,
    full_name: values.name,
    phone,
    email: loginEmail,
    role: "admin",
    base_id: null,
    active: true,
  });
  if (error) fail(error.message);
  console.log(`✓ ${values.name} is an admin. Log in with ${phone ? "phone " + values.phone : email}.`);
}

main();
