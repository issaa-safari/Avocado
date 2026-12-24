-- The same protection for allocations: a plan saved by someone else after this page opened it is not
-- replaced in silence. "seen" is the last-saved time the page knew, or null for a plan not yet saved.
create or replace function public.ct_save_allocation(p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare d date:=(p->>'date')::date; b text:=p->>'base_id'; s text:=coalesce(nullif(p->>'slot',''),'day'); a public.allocation_saves%rowtype;
begin
 if auth.uid() is null or not app.can_write_allocations(b,d) then raise exception 'Not authorized for this base and date'; end if;
 if not p ? 'seen' then raise exception 'Reload the page before saving'; end if;
 perform pg_advisory_xact_lock(hashtextextended('allocation'||b||d::text||s,0));
 select * into a from public.allocation_saves x where x.date=d and x.base_id=b and x.slot=s;
 if a.saved_at is distinct from nullif(p->>'seen','')::timestamptz then
  return jsonb_build_object('ok',false,'changed',true,'message','This allocation was saved by someone else while you were working on it.','seen',a.saved_at,'at',a.saved_at,'by',a.saved_by_name,
   'trucks',(select count(*) from public.allocation_trucks t where t.date=d and t.base_id=b and t.slot=s and t.status='active'));
 end if;
 return public.ct_save_allocation_plan_v2(p-'seen');
end $$;
revoke all on function public.ct_save_allocation(jsonb) from public,anon,authenticated;
grant execute on function public.ct_save_allocation(jsonb) to authenticated;
