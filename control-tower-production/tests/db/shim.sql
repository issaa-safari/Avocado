-- Stand-in for the Supabase parts the Control Tower migrations use, so they run on
-- plain Postgres. Test only: nothing here calls a network, a scheduler or a real vault.
-- Run after tests/db/supabase-shim.sql (auth schema and API roles).

-- Hosted projects give signed-in users table privileges by default; RLS and explicit
-- revokes in the migrations do the restricting.
alter default privileges in schema public grant select, insert, update, delete, truncate on tables to authenticated;
create schema if not exists extensions; create extension if not exists pgcrypto with schema extensions;
create schema if not exists net; create table net.calls(id bigint generated always as identity,url text,body jsonb);
create function net.http_post(url text,body jsonb default '{}',params jsonb default '{}',headers jsonb default '{}',timeout_milliseconds int default 5000) returns bigint language sql as $$ insert into net.calls(url,body) values($1,$2) returning id $$;
create schema if not exists cron; create table cron.job(jobid bigint generated always as identity,jobname text unique,schedule text,command text,active boolean default true);
create function cron.schedule(a text,b text,c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values(a,b,c) on conflict(jobname) do update set schedule=excluded.schedule,command=excluded.command returning jobid $$;
create function cron.alter_job(job_id bigint,schedule text default null) returns void language sql as $$ update cron.job j set schedule=coalesce($2,j.schedule) where j.jobid=$1 $$;
create schema if not exists vault; create table vault.secrets(name text unique,secret text); create view vault.decrypted_secrets as select name,secret decrypted_secret from vault.secrets;
create function vault.create_secret(s text,n text,d text default '') returns uuid language sql as $$ insert into vault.secrets values(n,s); select gen_random_uuid() $$;
create table cron.job_run_details(runid bigint generated always as identity,jobid bigint,status text,start_time timestamptz);
