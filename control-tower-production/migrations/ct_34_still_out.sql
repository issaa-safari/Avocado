-- Trucks still on earlier work are shown while planning, and an unfinished job can continue on the new plan.
-- The old line points to the line it continues on; it stays one job, and comes back if that line is removed.
do $$ declare s text:=pg_get_functiondef('app.ct_unfinished_lines(text,date)'::regprocedure); mark text:=' and (road.yes or h.state<>''available'''; begin
 if position(mark in s)=0 then raise exception 'ct_unfinished_lines is not the expected version'; end if;
 execute replace(s,mark,' and (road.yes or not exists(select 1 from public.allocation_trucks n join public.allocation_jobs nj on nj.id=n.job_id left join public.statuses ns on ns.id=nj.status_id'||chr(10)
  ||'  where n.id=a.moved_to_line and n.status=''active'' and n.date<before and coalesce(ns.name,'''') not in (''Cancelled'',''Replaced'')))'||chr(10)||mark);
end $$;
do $$ declare s text:=pg_get_functiondef('public.ct_continuity_context(text,date)'::regprocedure); mark text:='a.job_file,dr.full_name driver,'; begin
 if position(mark in s)=0 then raise exception 'ct_continuity_context is not the expected version'; end if;
 execute replace(s,mark,mark||chr(10)||'    a.moved_to_line continues_on,jsonb_build_object(''id'',j.id,''job_type_id'',j.job_type_id,''ethos_customer'',j.ethos_customer,''cargo_type_id'',j.cargo_type_id,''from_place_id'',j.from_place_id,''to_place_id'',j.to_place_id,''vessel'',j.vessel,''driver_id'',a.driver_id,''trailer_id'',a.trailer_id,''file_state'',a.job_file_state) plan,');
end $$;
do $$ declare s text:=pg_get_functiondef('public.ct_save_allocation(jsonb)'::regprocedure); mark text:=' return public.ct_save_allocation_plan_v2(p-''seen'');'; begin
 if position(mark in s)=0 then raise exception 'ct_save_allocation is not the expected version'; end if;
 s:=replace(s,'a public.allocation_saves%rowtype;','a public.allocation_saves%rowtype; r jsonb;');
 execute replace(s,mark,' r:=public.ct_save_allocation_plan_v2(p-''seen''-''continues'');
 if coalesce((r->>''ok'')::boolean,false) and jsonb_typeof(p->''continues'')=''object'' then
  update public.allocation_trucks o set moved_to_line=n.id from jsonb_each_text(p->''continues'') c join public.allocation_trucks n on n.truck_id=c.key::uuid and n.date=d and n.base_id=b and n.slot=s and n.status=''active''
   where o.id=c.value::uuid and o.truck_id=n.truck_id and o.id in (select u.line_id from app.ct_unfinished_lines(b,d) u where not u.on_road);
 end if;
 return r;');
end $$;
