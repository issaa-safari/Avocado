-- Rollback of 20261229000100_job_control_snapshot.sql. The table holds only a worked-out count (no people's data);
-- it is kept in schema rollback_home_count instead of dropped. Roll the app back first (it reads this table).
begin;
drop function if exists public.job_control_snapshot_save(int, jsonb, timestamptz);
create schema if not exists rollback_home_count;
revoke all on schema rollback_home_count from public, anon, authenticated;
alter table if exists public.job_control_snapshot set schema rollback_home_count;
commit;
