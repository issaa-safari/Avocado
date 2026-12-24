-- Use the validated v3 endpoints for independent Control Tower dispatch writes.
revoke insert,update,delete on public.trip_lines,public.shift_reports from public,anon,authenticated;
revoke execute on function public.save_trip_lines(jsonb),public.close_shift(date,text,text),public.mark_trip_arrived(uuid,date,text,text) from public,anon,authenticated;
create or replace function public.road_trips(p_base text)
 returns table(id uuid,truck_id uuid,plate text,started_date date,started_shift text,trips integer,units numeric,unit_type text,container_no text,dn_or_gate_pass text,weight_t numeric,remarks text,client text)
 language sql stable security definer set search_path='' as $$
 select t.id,t.truck_id,k.plate,t.started_date,t.started_shift,t.road_trips,t.road_units,t.unit_type,t.container_no,t.dn_or_gate_pass,t.road_weight_t,t.remarks,coalesce(j.ethos_customer_name,c.name)
 from public.trip_lines t join public.trucks k on k.id=t.truck_id left join public.allocation_trucks a on a.id=t.allocation_truck_id left join public.allocation_jobs j on j.id=a.job_id left join public.clients c on c.id=j.client_id
 where t.on_road and t.base_id=p_base and app.base_ok(p_base)
 order by t.started_date,app.shift_key(t.started_date,t.started_shift),k.plate
 $$;
