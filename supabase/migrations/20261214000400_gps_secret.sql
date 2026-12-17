-- The gps-sync Edge Function checks the cron's shared secret against Supabase Vault
-- (secret gps_sync_secret, generated inside the database), so the value is never in code or settings.
create or replace function public.gps_secret_ok(p_secret text) returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare v text;
begin
  if p_secret is null or length(p_secret) < 32 or to_regclass('vault.decrypted_secrets') is null then
    return false;
  end if;
  execute $q$select decrypted_secret from vault.decrypted_secrets where name = 'gps_sync_secret'$q$ into v;
  return v is not null and v = p_secret;
end
$$;
revoke all on function public.gps_secret_ok(text) from public, anon, authenticated;
grant execute on function public.gps_secret_ok(text) to service_role;
