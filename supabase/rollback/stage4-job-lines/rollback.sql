-- Rollback of Stage 4 (20261228000100_job_lines.sql). Read functions only: nothing to keep, no data touched.
begin;
drop function if exists public.job_control_totals(date, date);
drop function if exists public.job_line_detail(text, date, date);
drop function if exists public.job_lines(date, date);
drop function if exists app.job_line_items(date, date);
commit;
