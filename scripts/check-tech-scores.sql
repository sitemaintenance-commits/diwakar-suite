-- Read-only check: why have technician scores stopped?
-- Run in Supabase -> SQL Editor. It changes nothing and shows no secrets.
-- Copy the result with Export -> Copy as Markdown.

select '1 scores per day (last 10 days)' as step,
       score_date::text as detail, count(*)::text as value
from public.om_tech_scores
where deleted_at is null and score_date >= current_date - 10
group by score_date

union all
-- When the scheduler last ran sheet-sync, and what the technician part said
select '2 last sheet sync', 'ran at', (select updated_at::text from public.app_settings where key = 'generation_sheet_last_sync')
union all
select '2 last sheet sync', 'error (whole sync)', (select value->>'error' from public.app_settings where key = 'generation_sheet_last_sync')
union all
select '2 last sheet sync', 'technician part', (select (value->'team')::text from public.app_settings where key = 'generation_sheet_last_sync')

union all
-- Which sheet and tab the technician scores are read from (ids only)
select '3 technician sheet', 'tab (gid) set?', (select coalesce(value->>'gid', 'no: reads the FIRST tab') from public.app_settings where key = 'tech_scores_sheet')
union all
select '3 technician sheet', 'sheet set?', (select case when value->>'sheet_id' is null then 'NO' else 'yes' end from public.app_settings where key = 'tech_scores_sheet')

union all
-- The scheduler job(s) that call sheet-sync
select '4 scheduler job', jobname, schedule || case when active then ' (active)' else ' (PAUSED)' end
from cron.job where command ilike '%sheet-sync%'

union all
-- Their last runs
select '5 last job runs', to_char(d.start_time, 'DD-MM HH24:MI'), d.status || coalesce(': ' || left(d.return_message, 120), '')
from (select r.* from cron.job_run_details r join cron.job j on j.jobid = r.jobid
      where j.command ilike '%sheet-sync%' order by r.start_time desc limit 5) d

union all
-- Replies from the function (status codes; body text only when it failed)
select '6 function replies', to_char(created, 'DD-MM HH24:MI'),
       coalesce(status_code::text, 'no reply') || case when coalesce(status_code, 0) >= 300 or status_code is null
         then ': ' || left(coalesce(content, error_msg, ''), 160) else '' end
from (select * from net._http_response order by created desc limit 8) h

order by 1, 2;
