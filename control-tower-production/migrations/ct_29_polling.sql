-- Opt-in Wialon positions trial. Leave all history and ERP schedules alone.
-- Run as owner of the dedicated Control Tower jobs after the desk is verified.
create function app.ct_check_polling() returns void language plpgsql set search_path='' as $$
declare pos bigint;
begin
 select jobid into pos from cron.job where jobname='ct-gps-positions' and active and schedule='*/2 * * * *';
 if pos is null then return;end if;
 if not exists(select 1 from public.gps_sync_log where mode='positions' and ok and at>now()-interval '8 minutes')
  or (select count(*) from public.gps_sync_log where mode='positions' and not ok and at>now()-interval '8 minutes')>=2
  or exists(select 1 from public.gps_sync_log where mode='positions' and not ok and at>now()-interval '8 minutes' and detail::text~*'429|rate limit|too many requests')
 then
  perform cron.alter_job(pos,schedule:='*/5 * * * *');
  insert into app.ct_journal(object_id,kind,note) values(gen_random_uuid(),'GPS schedule fallback','Position synchronisation returned to five minutes. Review Wialon responses.');
 end if;
end $$;
revoke execute on function app.ct_check_polling() from public,anon,authenticated;
do $trial$
declare pos bigint;
begin
 select jobid into strict pos from cron.job where jobname='ct-gps-positions' and active and schedule='*/5 * * * *';
 if (select count(*) from public.gps_sync_log where mode='positions' and ok and at>now()-interval '1 hour')<10
  or exists(select 1 from public.gps_sync_log where mode='positions' and not ok and at>now()-interval '1 hour')
 then raise exception 'Position sync not healthy enough for trial';end if;
 perform cron.alter_job(pos,schedule:='*/2 * * * *');
 perform cron.schedule('ct-gps-watch','1-59/2 * * * *','select app.ct_check_polling()');
 perform app.ct_check_polling();
end $trial$;
