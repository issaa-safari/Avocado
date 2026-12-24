-- Two people reporting the same truck: the second save used to replace the first without a word, and
-- removed trips the second person had never seen. The page now sends what it showed ("seen"); when the
-- truck has been saved since, nothing is written and the answer says who saved it and what is there now.
create or replace function public.ct_save_truck_report(p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare d date:=(p->>'date')::date; b text:=p->>'base_id'; s text:=p->>'shift'; k uuid:=(p->>'truck_id')::uuid;
 h public.ct_shift_handover%rowtype; seen jsonb; trips numeric; road numeric; who uuid; at_ timestamptz;
begin
 if auth.uid() is null or not app.can_write_shift(b,d) or not app.shift_ok(b,s) or d>app.today() then raise exception 'Shift entry is not authorized'; end if;
 if jsonb_typeof(p#>'{seen,lines}') is distinct from 'object' then raise exception 'Reload the page before saving'; end if;
 perform pg_advisory_xact_lock(hashtextextended(b||d::text||s,0));
 select * into h from public.ct_shift_handover x where x.date=d and x.base_id=b and x.shift=s and x.truck_id=k;
 if h.reported_at is distinct from (p#>>'{seen,at}')::timestamptz or exists(
  select 1 from (select t.id,t.updated_at u from public.trip_lines t where t.date=d and t.base_id=b and t.shift=s and t.truck_id=k) t
  full join (select e.key::uuid id,e.value::timestamptz u from jsonb_each_text(p#>'{seen,lines}') e) c using(id) where t.u is distinct from c.u) then
  select coalesce(jsonb_object_agg(t.id,t.updated_at),'{}'),coalesce(sum(t.trips),0),count(*) filter(where t.on_road),max(t.updated_at),(array_agg(t.created_by order by t.created_at desc))[1]
   into seen,trips,road,at_,who from public.trip_lines t where t.date=d and t.base_id=b and t.shift=s and t.truck_id=k;
  return jsonb_build_object('ok',false,'changed',true,'message','This truck was saved by someone else while you were working on it.',
   'seen',jsonb_build_object('at',h.reported_at,'lines',seen),'state',h.state,'trips',trips,'on_road',road,'at',coalesce(greatest(h.reported_at,at_),now()),
   'by',(select q.full_name from public.profiles q where q.id=coalesce(h.reported_by,who)));
 end if;
 return public.ct_save_trip_lines_v3(p-'seen');
end $$;
revoke all on function public.ct_save_truck_report(jsonb) from public,anon,authenticated;
grant execute on function public.ct_save_truck_report(jsonb) to authenticated;
