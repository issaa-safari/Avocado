select vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'), 'control_tower_sync_secret', 'Server-to-server authorization for independent Control Tower sync');
create function public.ct_sync_secret_ok(p_secret text) returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(length(p_secret)=64 and exists (select 1 from vault.decrypted_secrets s where s.name='control_tower_sync_secret' and s.decrypted_secret=p_secret),false)
$$;
revoke all on function public.ct_sync_secret_ok(text) from public, anon, authenticated;
grant execute on function public.ct_sync_secret_ok(text) to service_role;
create function app.ct_request_sync(p_function text,p_payload jsonb) returns bigint language plpgsql security definer set search_path='' as $$
declare s text;
begin
 if p_function not in ('gps-sync','ethos-sync') then raise exception 'Unknown integration'; end if;
 select decrypted_secret into s from vault.decrypted_secrets where name='control_tower_sync_secret';
 if s is null then raise exception 'Integration scheduler secret not configured'; end if;
 return net.http_post(url:='https://fsdecqszibvqgmkvwgai.supabase.co/functions/v1/'||p_function,body:=p_payload,headers:=jsonb_build_object('Content-Type','application/json','x-control-tower-sync',s),timeout_milliseconds:=120000);
end $$;
revoke all on function app.ct_request_sync(text,jsonb) from public, anon, authenticated, service_role;
