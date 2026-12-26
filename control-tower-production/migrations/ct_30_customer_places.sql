-- Customer places: an administrator says what a Wialon place is, whose it is and its free hours.
-- A wrong match can be corrected or removed. Additive: one new function, no table changes.
create function public.ct_customer_place(p jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare site_ bigint:=(p->>'site')::bigint; kind_ text:=p->>'kind'; cid uuid:=nullif(p->>'client','')::uuid; hours_ numeric:=nullif(p->>'hours','')::numeric;
 g public.gps_geofences%rowtype; was_client uuid; was_hours numeric; links int; changed boolean;
begin
 if not app.has_perm('users') or not exists(select 1 from public.profiles where id=auth.uid() and active and not must_change_password) then raise exception 'Administrator required'; end if;
 if kind_ is null or kind_ not in ('customer','loading','yard','border','other') then raise exception 'Choose what kind of place this is'; end if;
 if kind_<>'customer' and (cid is not null or hours_ is not null) then raise exception 'Only a customer place has a customer and free hours'; end if;
 if cid is null and hours_ is not null then raise exception 'Choose the customer before the free hours'; end if;
 if hours_ is not null and hours_ not between 0 and 240 then raise exception 'Free hours must be from 0 to 240'; end if;
 if cid is not null and not exists(select 1 from public.clients where id=cid and active) then raise exception 'Choose an active customer'; end if;
 -- The minute check of the trucks uses the same lock, so it never sees half a change.
 perform pg_advisory_xact_lock(hashtextextended('ct-monitor',0));
 perform pg_advisory_xact_lock(site_);
 select * into g from public.gps_geofences where wialon_id=site_ for update;
 if not found then raise exception 'This place is no longer in Wialon. Refresh the page'; end if;
 select count(*),(array_agg(client_id))[1],(array_agg(free_hours))[1] into links,was_client,was_hours from public.client_geofences where wialon_geofence_id=site_;
 if links<>1 then was_client:=null;was_hours:=null; end if;
 if p#>>'{seen,kind}' is distinct from g.site_type or nullif(p#>>'{seen,client}','')::uuid is distinct from was_client or nullif(p#>>'{seen,hours}','')::numeric is distinct from was_hours
 then raise exception 'This place was changed by someone else. Refresh the page and try again'; end if;
 changed:=g.site_type<>kind_ or links>1 or was_client is distinct from cid or was_hours is distinct from hours_;

 -- A type set by hand is locked, so the Wialon sync does not set it back from the name.
 update public.gps_geofences set site_type=kind_,type_locked=true,updated_at=now() where wialon_id=site_ and (site_type<>kind_ or not type_locked);
 if changed then
  delete from public.client_geofences where wialon_geofence_id=site_ and client_id is distinct from cid;
  if cid is not null then
   insert into public.client_geofences(client_id,wialon_geofence_id,created_by,role,free_hours) values(cid,site_,auth.uid(),'site',hours_)
   on conflict(client_id,wialon_geofence_id) do update set free_hours=excluded.free_hours;
  end if;
  -- The old warning time belonged to the old agreement; the usual warning applies again.
  delete from app.ct_contract where site=site_;
  update public.site_visits set site_type=kind_ where geofence_id=site_ and site_type<>kind_ and kind_<>'other' and (left_at is null or left_at>now()-interval '7 days');
  -- Trucks there now: close delay cases opened under the old answer. The next check opens one again if it is still due.
  update app.ct_followup f set closed=now(),updated=clock_timestamp(),episode=f.episode||'/'||f.id,detail=concat_ws(' · ',f.detail,'Closed: customer place changed')
   from app.ct_watch w where w.id=f.visit_id and w.site=site_ and w.departed is null and f.kind='Customer delay' and f.closed is null;
  if kind_='customer' then
   update app.ct_watch w set client=cid,customer=(select c.name from public.clients c where c.id=cid),
    free_hours=(select coalesce(hours_,c.free_hours) from public.clients c where c.id=cid),stop_rule=coalesce((select t.stop_rule from app.ct_terms t where t.client=cid),'exit'),warning=null
    where w.site=site_ and w.departed is null;
  else
   update app.ct_watch set departed=now(),evidence=evidence||' · closed, not a customer place' where site=site_ and departed is null;
  end if;
  insert into app.ct_journal(object_id,kind,actor,note,details) values(coalesce(cid,was_client,auth.uid()),'customer place',auth.uid(),g.name,
   jsonb_build_object('site',site_,'before',jsonb_build_object('kind',g.site_type,'client',was_client,'hours',was_hours),'after',jsonb_build_object('kind',kind_,'client',cid,'hours',hours_)));
 end if;
 return jsonb_build_object('ok',true,'changed',changed);
end $$;
revoke execute on function public.ct_customer_place(jsonb) from public,anon;
grant execute on function public.ct_customer_place(jsonb) to authenticated;
