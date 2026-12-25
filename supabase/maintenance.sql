-- Run once after permissions.sql. Free Supabase projects include pg_cron.
-- Deletes inactive groups and compacts old tombstones every day at 03:10 UTC.

create extension if not exists pg_cron;

do $$
declare job_id bigint;
begin
  select jobid into job_id
  from cron.job
  where jobname = 'hisaabkitaab-daily-cleanup';
  if job_id is not null then
    perform cron.unschedule(job_id);
  end if;
end;
$$;

select cron.schedule(
  'hisaabkitaab-daily-cleanup',
  '10 3 * * *',
  $cron$select public.cleanup_groups(1000);$cron$
);
