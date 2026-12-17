-- Schedules for the gps-sync Edge Function (pg_cron + pg_net, times in UTC; Nairobi is UTC+3):
--   every 15 minutes  positions   last position of every truck
--   hourly at :05     today       km, visits, speeding and stops so far today
--   21:30 UTC         yesterday   the whole previous day (00:30 Nairobi)
-- The function URL and the shared secret are read from Supabase Vault at run time
-- (names gps_sync_url and gps_sync_secret). Without them the jobs do nothing.
-- Where pg_cron / pg_net are not available (plain Postgres in tests) only the function is created.

create or replace function app.gps_sync_call(p_mode text) returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  v_url    text;
  v_secret text;
begin
  if to_regclass('vault.decrypted_secrets') is null or to_regnamespace('net') is null then
    return null;
  end if;
  execute $q$select max(decrypted_secret) filter (where name = 'gps_sync_url'),
                    max(decrypted_secret) filter (where name = 'gps_sync_secret')
               from vault.decrypted_secrets where name in ('gps_sync_url', 'gps_sync_secret')$q$
    into v_url, v_secret;
  if v_url is null or v_secret is null then
    return null;
  end if;
  return net.http_post(
    url := v_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-gps-sync-secret', v_secret),
    body := jsonb_build_object('mode', p_mode),
    timeout_milliseconds := 120000
  );
end
$$;
revoke all on function app.gps_sync_call(text) from public, anon, authenticated;

do $$
begin
  if exists (select from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net;
  end if;
  if exists (select from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('gps-positions', '*/15 * * * *', $c$select app.gps_sync_call('positions')$c$);
    perform cron.schedule('gps-today', '5 * * * *', $c$select app.gps_sync_call('today')$c$);
    perform cron.schedule('gps-yesterday', '30 21 * * *', $c$select app.gps_sync_call('yesterday')$c$);
  end if;
end
$$;
