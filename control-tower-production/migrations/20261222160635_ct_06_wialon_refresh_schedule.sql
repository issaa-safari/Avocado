create extension if not exists pg_cron;
revoke usage on schema cron from public,anon,authenticated;
revoke execute on all functions in schema cron from public,anon,authenticated;
select cron.schedule('ct-gps-positions','*/5 * * * *',$cron$select app.ct_request_sync('gps-sync','{"mode":"positions"}'::jsonb)$cron$);
select cron.schedule('ct-gps-today','12,42 * * * *',$cron$select app.ct_request_sync('gps-sync','{"mode":"today"}'::jsonb)$cron$);
select cron.schedule('ct-gps-yesterday','17 21 * * *',$cron$select app.ct_request_sync('gps-sync','{"mode":"yesterday"}'::jsonb)$cron$);
