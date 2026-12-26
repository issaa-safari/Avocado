-- Storage: nightly clean-up of technical logs, a size warning, and a backup file the administrator downloads.
-- Never touches trips, allocations, reports, alerts or any other business record.
create table app.ct_backup_log(id uuid primary key default gen_random_uuid(),at timestamptz not null default now(),by_name text,source text not null default 'live',tables int not null,rows_ bigint not null,bytes bigint not null);
revoke all on app.ct_backup_log from public,anon,authenticated;
alter table app.ct_backup_log enable row level security;

create function app.ct_cleanup() returns jsonb language plpgsql set search_path='' as $$
declare a int; b int; c int;
begin
 delete from cron.job_run_details where start_time<now()-interval '7 days'; get diagnostics a=row_count;
 delete from public.gps_sync_log where at<now()-interval '14 days'; get diagnostics b=row_count;
 delete from public.ethos_sync_log where at<now()-interval '14 days'; get diagnostics c=row_count;
 return jsonb_build_object('job_log',a,'gps_log',b,'ethos_log',c);
end $$;

create function app.ct_require_keeper() returns text language plpgsql stable security definer set search_path='' as $$
declare n text;
begin
 select full_name into n from public.profiles where id=auth.uid() and active and not must_change_password;
 if not found or not app.has_perm('users') then raise exception 'Administrator required'; end if;
 return coalesce(n,'Administrator');
end $$;

-- The free plan holds 500 MB. Warn at 70%, while there is still time.
create function public.ct_storage_status() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare size_ bigint:=pg_database_size(current_database()); lim bigint:=500*1024*1024; last_ app.ct_backup_log;
begin
 perform app.ct_require_keeper();
 select * into last_ from app.ct_backup_log where source='live' order by at desc limit 1;
 return jsonb_build_object('bytes',size_,'limit',lim,'percent',round(100.0*size_/lim),'warn',size_>=lim*0.7,'last_at',last_.at,'last_by',last_.by_name,'due',last_.at is null or last_.at<now()-interval '7 days',
  'old',(select coalesce(jsonb_agg(jsonb_build_object('name',s.nspname,'bytes',s.b,'saved',(select max(l.at) from app.ct_backup_log l where l.source=s.nspname)) order by s.nspname),'[]') from (select n.nspname,sum(pg_total_relation_size(c.oid)) b from pg_namespace n join pg_class c on c.relnamespace=n.oid and c.relkind='r' where n.nspname ~ '^backup_[0-9]{8}[a-z_]*$' group by 1) s));
end $$;

create function app.ct_backup_tables(src text) returns table(sch text,tab text,big boolean) language sql stable set search_path='' as $$
 -- big: copies from Ethos and Wialon, and the change history; read in pages. All other tables are read at one moment.
 select n.nspname::text,c.relname::text,regexp_replace(c.relname,'^(public|app)__','') in ('ethos_delivery_notes','ethos_delivery_trips','ethos_sales_orders','ethos_sales_invoices','ethos_invoice_items','ethos_so_items','ethos_customers','ct_erp_dn_items','ct_erp_trip_stops','gps_stops','gps_trips','gps_events','gps_daily','gps_sync_log','ethos_sync_log','audit_log')
 from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind='r'
 and case when src='live' then n.nspname in ('public','app') and c.relname not in ('gps_sync_log','ethos_sync_log') else src ~ '^backup_[0-9]{8}[a-z_]*$' and n.nspname=src end $$;

-- Every table that staff write to, all read at the same moment, plus the names of the big ones.
create function public.ct_backup_start(p_source text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare t record; one jsonb; out_ jsonb:='[]';
begin
 perform app.ct_require_keeper();
 for t in select * from app.ct_backup_tables(p_source) where not big order by sch,tab loop
  execute format('select jsonb_build_object(''table'',%L,''n'',count(*),''rows'',coalesce(jsonb_agg(to_jsonb(x)),''[]'')::text) from %I.%I x',t.sch||'.'||t.tab,t.sch,t.tab) into one;
  out_:=out_||one;
 end loop;
 return jsonb_build_object('tables',out_,'big',(select coalesce(jsonb_agg(sch||'.'||tab order by sch,tab),'[]') from app.ct_backup_tables(p_source) where big));
end $$;

-- The next 1000 rows after the last key, so records that arrive meanwhile never repeat or push out others.
create function public.ct_backup_part(p_source text,p_table text,p_after jsonb default null) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare s text; t text; keys text; vals text; pick text; out_ jsonb;
begin
 perform app.ct_require_keeper();
 select sch,tab into s,t from app.ct_backup_tables(p_source) where big and sch||'.'||tab=p_table;
 if not found then raise exception 'Unknown table'; end if;
 select string_agg(format('x.%I',a.attname),',' order by k.n),string_agg(format('($1->>%s)::%s',k.n-1,format_type(a.atttypid,a.atttypmod)),',' order by k.n) into keys,vals
  from pg_constraint c cross join lateral unnest(c.conkey) with ordinality k(num,n) join pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.num
  where c.contype='p' and c.conrelid=format('%I.%I',s,t)::regclass;
 if keys is null then keys:='x.ctid'; vals:='($1->>0)::tid'; end if;
 pick:=case when keys='x.ctid' then 'x.ctid::text' else keys end;
 execute format('with q as (select to_jsonb(x) r,jsonb_build_array(%s) k,row_number() over(order by %s) n from %I.%I x where $1 is null or (%s)>(%s) order by %s limit 1000)
  select jsonb_build_object(''n'',count(*),''rows'',coalesce(jsonb_agg(r order by n),''[]'')::text,''next'',(select k from q order by n desc limit 1)) from q',pick,keys,s,t,keys,vals,keys) into out_ using nullif(p_after,'null');
 return out_;
end $$;

create function public.ct_backup_done(p jsonb) returns void language plpgsql security definer set search_path='' as $$
declare who text:=app.ct_require_keeper(); src text:=p->>'source';
begin
 if (select count(*) from app.ct_backup_tables(src))<>(p->>'tables')::int or (p->>'tables')::int=0 then raise exception 'The backup is not complete. Try again'; end if;
 insert into app.ct_backup_log(by_name,source,tables,rows_,bytes) values(who,src,(p->>'tables')::int,(p->>'rows')::bigint,(p->>'bytes')::bigint);
end $$;
revoke execute on function app.ct_cleanup(),app.ct_require_keeper(),app.ct_backup_tables(text) from public,anon,authenticated;
revoke execute on function public.ct_storage_status(),public.ct_backup_start(text),public.ct_backup_part(text,text,jsonb),public.ct_backup_done(jsonb) from public,anon;
grant execute on function public.ct_storage_status(),public.ct_backup_start(text),public.ct_backup_part(text,text,jsonb),public.ct_backup_done(jsonb) to authenticated;
-- 02:41 at night, East Africa Time.
select cron.schedule('ct-cleanup','41 23 * * *','select app.ct_cleanup()');
