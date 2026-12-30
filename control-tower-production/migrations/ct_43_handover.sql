-- One incoming receipt per shift, including clearly identified supervisor exceptions.
alter table public.ct_handover_receipt add column supervisor_override boolean not null default false,
 add constraint ct_override_reason check(not supervisor_override or (confirmed_by is not null and coalesce(note,'') ~ '[^[:space:]]'));

create function app.ct_require_receipt(b text,d date,s text) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not app.base_has_shifts(b) then return; end if;
 perform pg_advisory_xact_lock(hashtextextended(b||d::text||s,0));
 if not exists(select from public.ct_handover_receipt where (base_id,date,shift)=(b,d,s))
    and exists(select from app.ct_handover_carry(d,b,s)) then
  raise exception 'Confirm the incoming handover before reporting or closing this shift.';
 end if;
end $$;

-- Keep the existing confirmation path, including its access checks and opening snapshot.
create function app.ct_receipt_check() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if jsonb_array_length(new.items)=0 then raise exception 'There is no handover to confirm'; end if;
 return new;
end $$;
create trigger ct_nonempty_receipt before insert on public.ct_handover_receipt
 for each row execute function app.ct_receipt_check();

create function public.ct_override_handover(p_base text,p_date date,p_shift text,p_note text)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if not coalesce(app.has_perm('shift.reopen') or app.has_perm('users'),false) then
  raise exception 'Supervisor permission required';
 end if;
 if coalesce(p_note,'') !~ '[^[:space:]]' or length(p_note)>500 then
  raise exception 'Enter a supervisor override reason (up to 500 characters)';
 end if;
 perform public.ct_confirm_handover(p_base,p_date,p_shift,trim(p_note));
 update public.ct_handover_receipt set supervisor_override=true
 where base_id=p_base and date=p_date and shift=p_shift and confirmed_by=auth.uid();
 if not found then raise exception 'Override could not be recorded'; end if;
 return jsonb_build_object('ok',true);
end $$;

-- Check before a save can alter its own carry list, including WhatsApp imports and arrivals.
do $$
declare f text; target regprocedure; anchor text; guard text;
begin
 for target,anchor,guard in values
 ('public.ct_confirm_offload(uuid,date,text,text,timestamptz)'::regprocedure,'perform app.ct_check_open_shift(p_base,p_date,p_shift);','perform app.ct_require_receipt(p_base,p_date,p_shift);'),
 ('public.ct_save_truck_report(jsonb)'::regprocedure,'perform pg_advisory_xact_lock(hashtextextended(b||d::text||s,0));','perform app.ct_require_receipt(b,d,s);'),
 ('public.ct_close_shift_v3(date,text,text)'::regprocedure,'perform pg_advisory_xact_lock(hashtextextended(p_base||p_date::text||p_shift,0));','perform app.ct_require_receipt(p_base,p_date,p_shift);')
 loop
  f:=pg_get_functiondef(target);
  if strpos(f,anchor)=0 then raise exception 'Unexpected function definition %',target; end if;
  execute replace(f,anchor,anchor||chr(10)||guard);
 end loop;
end $$;

-- Direct imports, other report actions and older closure routes must respect the same rule.
create function app.ct_guard_incoming() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='ct_side_work' then
  perform app.ct_require_receipt(new.base_id,coalesce(new.finished_date,new.started_date),coalesce(new.finished_shift,new.started_shift));
 elsif tg_table_name='ct_resolution' then
  perform app.ct_require_receipt(new.base,new.day,new.slot);
 else
  perform app.ct_require_receipt(new.base_id,new.date,new.shift);
 end if;
 return new;
end $$;
create trigger ct_incoming_status before insert or update on public.ct_shift_handover for each row execute function app.ct_guard_incoming();
create trigger ct_incoming_close before insert or update of closed_at on public.shift_reports for each row when (new.closed_at is not null) execute function app.ct_guard_incoming();
create trigger ct_incoming_secondary before insert or update of state on public.ct_side_work for each row execute function app.ct_guard_incoming();
create trigger ct_incoming_resolution before insert on app.ct_resolution for each row execute function app.ct_guard_incoming();
revoke all on function app.ct_require_receipt(text,date,text),app.ct_receipt_check(),app.ct_guard_incoming(),public.ct_override_handover(text,date,text,text) from public,anon,authenticated;
grant execute on function public.ct_override_handover(text,date,text,text) to authenticated;
notify pgrst,'reload schema';
