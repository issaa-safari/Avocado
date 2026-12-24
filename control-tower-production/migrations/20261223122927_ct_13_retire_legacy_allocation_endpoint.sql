-- Retire the previous Control Tower write endpoint after production-2 is live.
revoke execute on function public.ct_save_allocation_plan(jsonb) from authenticated,anon,public;
