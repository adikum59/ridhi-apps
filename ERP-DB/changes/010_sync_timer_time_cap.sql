-- ERP-DB change 010 · THE SYNC TIMER STOPS IN TIME                                 written 30 Nov 2026 · run on live: ____
--
-- WHAT IT DOES
--   The 10-second timer (pg_cron job r1-sync-engine) ran core.sync_run(2000) with NO time limit. On 30 Nov 13,000 saves piled up
--   (95 copies of a 0.5 MB Shopify audit + a flood of order-alert lines); every run hit the 2-minute statement timeout, which
--   undid the whole run, so nothing was ever applied — for two hours.
--   Now the timer passes p_ms = 50000: it stops taking new saves after 50 s and COMMITS what it did. A big queue drains in
--   steps instead of never. Nothing else changes (same function, same order, same rebuilds).
--
-- UNDO
--   select cron.alter_job((select jobid from cron.job where jobname = 'r1-sync-engine'), command := 'select core.sync_run(2000)');
--
-- RUN: Supabase -> SQL editor -> paste all -> Run. Safe at any time (the next tick uses it). The last line prints PASS.

select cron.alter_job((select jobid from cron.job where jobname = 'r1-sync-engine'),
                      command := 'select core.sync_run(2000, true, 50000)');

select case when (select command from cron.job where jobname = 'r1-sync-engine') = 'select core.sync_run(2000, true, 50000)'
            then 'PASS · the sync timer now stops after 50 s and keeps its work' else 'FAIL · tell Claude' end as result;
