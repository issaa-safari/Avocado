-- Master data: one checked way to add and correct trucks, drivers, trailers, clients, places and lists.
-- Additive: two functions. Nothing is deleted; old records are marked not active.
create function public.ct_master_data() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare edit_ boolean:=app.has_perm('master_data');
begin
 if not app.ct_sees('registers') or not exists(select 1 from public.profiles where id=auth.uid() and active and not must_change_password) then raise exception 'Master data access required'; end if;
 return jsonb_build_object('edit',edit_,
  'trucks',(select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'name',t.plate,'base_id',t.base_id,'type',t.type,'ownership',t.ownership,'usual_driver_id',t.usual_driver_id,'usual_trailer_id',t.usual_trailer_id,'wialon_unit_id',t.wialon_unit_id,'active',t.active,'seen',t.updated_at) order by t.plate),'[]') from public.trucks t where t.merged_into_id is null),
  -- Phone numbers are for the people who keep the records.
  'drivers',(select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'name',d.full_name,'phone',case when edit_ then d.phone end,'base_id',d.base_id,'active',d.active,'seen',d.updated_at) order by d.full_name),'[]') from public.drivers d where d.merged_into_id is null),
  'trailers',(select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'name',t.plate,'active',t.active,'seen',t.updated_at) order by t.plate),'[]') from public.trailers t where t.merged_into_id is null),
  'clients',(select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'free_hours',c.free_hours,'active',c.active,'seen',c.updated_at,
    'ethos',(select coalesce(jsonb_agg(jsonb_build_object('id',n.id,'name',n.ethos_name) order by n.ethos_name),'[]') from public.client_ethos_names n where n.client_id=c.id and n.kind='owner')) order by c.name),'[]') from public.clients c where c.merged_into_id is null),
  'ethos_names',case when edit_ then (select coalesce(jsonb_agg(jsonb_build_object('id',n.id,'name',n.ethos_name) order by n.ethos_name),'[]') from public.client_ethos_names n where n.kind<>'owner') end,
  'places',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'active',p.active,'seen',p.updated_at,
    'sites',(select coalesce(jsonb_agg(x.wialon_geofence_id::text order by x.wialon_geofence_id),'[]') from public.place_geofences x where x.place_id=p.id)) order by p.name),'[]') from public.places p where p.merged_into_id is null),
  'sites',(select coalesce(jsonb_agg(jsonb_build_object('id',g.wialon_id::text,'name',g.name,'type',g.site_type) order by g.name,g.wialon_id),'[]') from public.gps_geofences g),
  'cargo',(select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'unit',c.default_unit_type,'active',c.active,'seen',c.updated_at) order by c.name),'[]') from public.cargo_types c where c.merged_into_id is null),
  'types',(select coalesce(jsonb_agg(jsonb_build_object('id',j.id,'name',j.name,'shunting',j.is_shunting,'active',j.active,'seen',j.updated_at) order by j.name),'[]') from public.job_types j where j.merged_into_id is null));
end $$;

create function public.ct_master_save(p jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare k text:=p->>'kind'; rid uuid:=nullif(p->>'id','')::uuid; n text:=nullif(regexp_replace(trim(p->>'name'),'\s+',' ','g'),''); on_ boolean:=coalesce((p->>'active')::boolean,true);
 seen_ timestamptz; was_on boolean; tab text; col text; b text:=nullif(p->>'base_id',''); dr uuid:=nullif(p->>'usual_driver_id','')::uuid; tr uuid:=nullif(p->>'usual_trailer_id','')::uuid;
 unit_ text:=nullif(trim(p->>'wialon_unit_id'),''); other text; hit record; sites_ bigint[]; names_ uuid[]; x uuid; r jsonb;
begin
 if not app.has_perm('master_data') or not exists(select 1 from public.profiles where id=auth.uid() and active and not must_change_password) then raise exception 'Only an administrator can change master data'; end if;
 tab:=case k when 'truck' then 'trucks' when 'driver' then 'drivers' when 'trailer' then 'trailers' when 'client' then 'clients' when 'place' then 'places' when 'cargo' then 'cargo_types' when 'type' then 'job_types' end;
 if tab is null then raise exception 'Choose what to change'; end if;
 col:=case when k in ('truck','trailer') then 'plate' when k='driver' then 'full_name' else 'name' end;
 if k in ('truck','trailer') then
  n:=app.normalize_plate(n);
  if n is null or n !~ '^[A-Z0-9]{3,12}$' then raise exception 'Enter the registration, letters and numbers only'; end if;
 end if;
 if n is null or length(n)>120 then raise exception 'Enter the name'; end if;
 perform pg_advisory_xact_lock(hashtextextended('master'||k,0));
 if rid is not null then
  execute format('select updated_at,active from public.%I where id=$1 and merged_into_id is null for update',tab) into seen_,was_on using rid;
  if seen_ is null then raise exception 'This record is no longer there. Refresh the page'; end if;
  if seen_ is distinct from (p->>'seen')::timestamptz then raise exception 'This record was changed by someone else. Refresh the page and try again'; end if;
 end if;
 -- Same name with other capitals, spaces or signs is the same record.
 execute format('select active from public.%I where id is distinct from $1 and merged_into_id is null and lower(regexp_replace(%I,''[^A-Za-z0-9]'','''',''g''))=lower(regexp_replace($2,''[^A-Za-z0-9]'','''',''g'')) limit 1',tab,col) into hit using rid,n;
 if hit.active is not null then raise exception '%',n||' already exists'||case when hit.active then '' else '. It is marked not active; edit that record to use it again' end; end if;
 if k in ('truck','driver') and b is not null and not exists(select 1 from public.bases where id=b and active) then raise exception 'Choose an active base'; end if;
 if k in ('truck','driver','trailer') and not on_ and was_on then
  select t.plate into other from public.allocation_trucks a join public.trucks t on t.id=a.truck_id where a.status='active' and a.finished_at is null and a.date>=app.today()
   and case k when 'truck' then a.truck_id when 'driver' then a.driver_id else a.trailer_id end=rid limit 1;
  if found then raise exception '%','Still allocated today or later ('||other||'). Remove it from the allocation first'; end if;
 end if;
 begin
 if k='truck' then
  if coalesce(p->>'type','other') not in ('flatbed','coil_carrier','other') or coalesce(p->>'ownership','own') not in ('own','hired') then raise exception 'Choose the type and ownership'; end if;
  if unit_ is not null and unit_ !~ '^[0-9]{1,12}$' then raise exception 'The tracker number has digits only'; end if;
  if dr is not null and not exists(select 1 from public.drivers where id=dr and active) then raise exception 'Choose an active driver'; end if;
  if tr is not null and not exists(select 1 from public.trailers where id=tr and active) then raise exception 'Choose an active trailer'; end if;
  select plate into other from public.trucks where wialon_unit_id=unit_ and id is distinct from rid;
  if found then raise exception '%','This tracker number is already on '||other; end if;
  select plate into other from public.trucks where usual_driver_id=dr and active and on_ and id is distinct from rid;
  if found then raise exception '%','This driver is already the usual driver of '||other||'. Change that truck first'; end if;
  select plate into other from public.trucks where usual_trailer_id=tr and active and on_ and id is distinct from rid;
  if found then raise exception '%','This trailer is already the usual trailer of '||other||'. Change that truck first'; end if;
  if rid is null then insert into public.trucks(plate,base_id,type,ownership,usual_driver_id,usual_trailer_id,wialon_unit_id,active) values(n,b,coalesce(p->>'type','other'),coalesce(p->>'ownership','own'),dr,tr,unit_,on_) returning id into rid;
  else update public.trucks set plate=n,base_id=b,type=coalesce(p->>'type','other'),ownership=coalesce(p->>'ownership','own'),usual_driver_id=dr,usual_trailer_id=tr,wialon_unit_id=unit_,active=on_ where id=rid; end if;
 elsif k='driver' then
  if nullif(trim(p->>'phone'),'') is not null and trim(p->>'phone') !~ '^\+?[0-9 ]{7,20}$' then raise exception 'Enter the phone number with digits only'; end if;
  if rid is null then insert into public.drivers(full_name,phone,base_id,active) values(n,nullif(trim(p->>'phone'),''),b,on_) returning id into rid;
  else update public.drivers set full_name=n,phone=nullif(trim(p->>'phone'),''),base_id=b,active=on_ where id=rid; end if;
  if not on_ then update public.trucks set usual_driver_id=null where usual_driver_id=rid; end if;
 elsif k='trailer' then
  if rid is null then insert into public.trailers(plate,active) values(n,on_) returning id into rid; else update public.trailers set plate=n,active=on_ where id=rid; end if;
  if not on_ then update public.trucks set usual_trailer_id=null where usual_trailer_id=rid; end if;
 elsif k='client' then
  if nullif(p->>'free_hours','') is null or (p->>'free_hours')::numeric not between 0 and 240 then raise exception 'Free hours must be from 0 to 240'; end if;
  if rid is null then insert into public.clients(name,free_hours,active) values(n,(p->>'free_hours')::numeric,on_) returning id into rid;
  else update public.clients set name=n,free_hours=(p->>'free_hours')::numeric,active=on_ where id=rid; end if;
  if jsonb_typeof(p->'ethos')='array' and on_ then
   select coalesce(array_agg(v::uuid),'{}') into names_ from jsonb_array_elements_text(p->'ethos') v;
   if exists(select 1 from public.client_ethos_names q where q.id=any(names_) and q.kind='owner' and q.client_id<>rid) then raise exception 'That Ethos name belongs to another client'; end if;
   for x in select q.id from public.client_ethos_names q where (q.client_id=rid)<>(q.id=any(names_)) or (q.client_id is null and q.id=any(names_)) loop
    r:=public.map_ethos_name(x,case when x=any(names_) then 'owner' else 'pending' end,case when x=any(names_) then rid end);
    if not (r->>'ok')::boolean then raise exception '%',r->>'error'; end if;
   end loop;
  end if;
 elsif k='place' then
  select coalesce(array_agg(distinct v::bigint),'{}') into sites_ from jsonb_array_elements_text(coalesce(p->'sites','[]')) v;
  if (select count(*) from public.gps_geofences where wialon_id=any(sites_))<>cardinality(sites_) then raise exception 'A chosen geofence is no longer in Wialon. Refresh the page'; end if;
  -- Visits to a geofence marked Other are not recorded, so it could never prove an arrival.
  if exists(select 1 from public.gps_geofences where wialon_id=any(sites_) and site_type='other') then
   if coalesce(p->>'other_as','') not in ('loading','customer') then raise exception 'Say if the new GPS site is a loading point or a customer'; end if;
   update public.gps_geofences set site_type=p->>'other_as',type_locked=true,updated_at=now() where wialon_id=any(sites_) and site_type='other';
  end if;
  if rid is null then insert into public.places(name,active) values(n,on_) returning id into rid; else update public.places set name=n,active=on_ where id=rid; end if;
  delete from public.place_geofences where place_id=rid and not wialon_geofence_id=any(sites_);
  insert into public.place_geofences(place_id,wialon_geofence_id) select rid,v from unnest(sites_) v where not exists(select 1 from public.place_geofences g where g.place_id=rid and g.wialon_geofence_id=v);
 elsif k='cargo' then
  if nullif(p->>'unit','') is not null and p->>'unit' not in ('containers','coils','bags') then raise exception 'Choose containers, coils or bags'; end if;
  if rid is null then insert into public.cargo_types(name,default_unit_type,active) values(n,nullif(p->>'unit',''),on_) returning id into rid; else update public.cargo_types set name=n,default_unit_type=nullif(p->>'unit',''),active=on_ where id=rid; end if;
 else
  if rid is null then insert into public.job_types(name,is_shunting,active) values(n,coalesce((p->>'shunting')::boolean,false),on_) returning id into rid; else update public.job_types set name=n,is_shunting=coalesce((p->>'shunting')::boolean,false),active=on_ where id=rid; end if;
 end if;
 exception when unique_violation then raise exception '%',n||' already exists'; end;
 return jsonb_build_object('ok',true,'id',rid);
end $$;
revoke execute on function public.ct_master_data(),public.ct_master_save(jsonb) from public,anon;
grant execute on function public.ct_master_data(),public.ct_master_save(jsonb) to authenticated;
-- The people who keep master data also match customer places.
do $$ declare s text:=pg_get_functiondef('public.ct_customer_place(jsonb)'::regprocedure); begin
 if position('if not app.has_perm(''users'') or' in s)=0 then raise exception 'ct_customer_place is not the expected version'; end if;
 execute replace(s,'if not app.has_perm(''users'') or','if not (app.has_perm(''users'') or app.has_perm(''master_data'')) or');
end $$;
