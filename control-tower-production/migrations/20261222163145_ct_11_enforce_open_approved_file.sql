CREATE OR REPLACE FUNCTION public.ct_save_allocation_plan(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare j jsonb;t jsonb;r jsonb; i int:=0;v_job uuid; a public.allocation_trucks;f text;st text;v_msg text;v_client uuid;v_plate text; available_files jsonb;
begin
 if not app.can_write_allocations(p->>'base_id',(p->>'date')::date) then return jsonb_build_object('ok',false,'errors',jsonb_build_array(jsonb_build_object('message','Not authorized for this base and date.')));end if;
 begin
  r:=public.save_allocation_plan(p);
  if not coalesce((r->>'ok')::boolean,false) then raise exception using errcode='PZ001',message='Allocation validation failed';end if;
  for j in select value from jsonb_array_elements(coalesce(p->'jobs','[]')) loop
   i:=i+1;v_job:=(r->'job_ids'->>(i-1))::uuid;
   continue when v_job is null or coalesce((j->>'removed')::boolean,false);
   select client_id into v_client from public.allocation_jobs where id=v_job and date=(p->>'date')::date and base_id=p->>'base_id';
   for t in select value from jsonb_array_elements(coalesce(j->'trucks','[]')) loop
    continue when nullif(t->>'truck_id','') is null;
    select * into a from public.allocation_trucks where job_id=v_job and truck_id=(t->>'truck_id')::uuid and status='active';
    if not found then raise exception 'Truck allocation missing after save';end if;
    f:=nullif(trim(t->>'file_choice'),'');st:=null;
    if f='__NO_FILE__' then f:=null;st:='none_yet';elsif f='__NOT_SURE__' then f:=null;st:='not_sure';elsif f is null then raise exception 'Select a job file or No job file created';else
     f:=upper(f);f:=coalesce(app.job_file_current(f),f);v_msg:=app.file_owner_problem(f,v_client);
     if v_msg is not null then raise exception '%',v_msg;end if;
     if a.job_file is distinct from f then
      if available_files is null then available_files:=public.ct_dispatch_job_files()->'files';end if;
      if not exists(select 1 from jsonb_array_elements(available_files) e where e->>'name'=f and e->>'clientId'=v_client::text) then raise exception 'Select an open, approved Ethos job file for this client';end if;
     end if;
    end if;
    if a.job_file is distinct from f or a.job_file_state is distinct from st then
     update public.allocation_trucks set job_file=f,job_file_state=st where id=a.id;
     select plate into v_plate from public.trucks where id=a.truck_id;
     insert into public.allocation_changes(date,base_id,job_id,allocation_truck_id,kind,detail)
     values(a.date,a.base_id,a.job_id,a.id,'job_file_changed',v_plate||': Job File '||coalesce(a.job_file,a.job_file_state,'not selected')||' → '||coalesce(f,st,'not selected'));
    end if;
   end loop;
  end loop;
 exception when sqlstate 'PZ001' then return r;
 end;
 return r;
end $function$
