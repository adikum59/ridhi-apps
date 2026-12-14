-- ============================================================================================================
-- PREPARED, NOT APPLIED - needs Umesh's yes
-- Phase G (2 of 4): view refresh job design. Prepared 14 Dec 2026 from READ-ONLY looks at the live ERP database
-- (Supabase project xkpktnsdmpkwaingvdbd). Nothing in this file has been run anywhere.
-- ============================================================================================================
--
-- WHAT "VIEWS TO REFRESH" EXIST (read-only look, pg_matviews + cron.job + core.rt_cache, 14 Dec 2026):
--   1. Materialized views: exactly ONE, creator_feed.products (3.7 MB, populated). It is CREATOR-RELATED and is
--      therefore NOT touched, designed for or changed here. For the record: it is already refreshed by a job
--      (cron "creator-feed-products", hourly at :05, REFRESH ... CONCURRENTLY; 281 runs, mean 0.54 s, max 1.4 s,
--      ~5,070 rows each). Age is therefore at most ~1 hour. No change proposed.
--   2. The ERP's own "refreshed copies" are NOT materialized views: they are the register cache core.rt_cache
--      (86 rows, 45 MB) kept fresh by cron "r1-rt-warm" (core.rt_cache_warm(4000), every 15 s: rebuilds only a
--      register a save marked dirty, or one older than 23 h) and published by "r1-lists-publish"
--      (core.rt_publish(15), every 2 min, to the storage bucket erp-lists, at most once per 30 min per register).
--      That job design is sound and is left as it is.
--   So there is NO ERP materialized view to schedule; the design question that remains is the cost of that cache.
--
-- THE ONE FINDING WORTH ACTING ON (evidence, all read-only):
--   pt_monitor is the biggest register in the cache: 19 MB as text (the row keeps two copies, value and text,
--   about 5.5 MB compressed on disk). It is a diagnostic log: every open ERP screen writes lines to it (13,300
--   saves from 26 users in ~3.5 days, second only to fs), and the only reader I found in the repo is the morning
--   health mail (Backup-Script/Code.gs dailyHealth reads one day, pt_monitor/<day>; a 2-part path is built
--   directly by core.rt_value, not from the cache - I did not trace the gateway in between). Yet each applied
--   save marks the register dirty (trigger rt_cache_mark) and the 15-second warmer rebuilds the whole 19 MB: one
--   rebuild measured at 734 ms (EXPLAIN ANALYZE of core.rt_build('pt_monitor'), a read), the row is rewritten
--   each time, and rt_publish can upload the whole 19 MB file to storage about every 30 minutes. Totals since the
--   stats reset (23 Nov): rt_cache_warm 76,875 calls = 14,653 s (mean 190 ms, max 86 s); rt_publish 15,148 calls =
--   1,167 s (max 48 s); core.rt_cache has 138,005 seq scans and 418,485 updates on 86 rows (45 MB for 86 rows).
--   core.rt_cache_warm is about 9% of ALL database time (14,660 of 164,484 s in pg_stat_statements).
--   I did not measure how much of the 14,660 s is pt_monitor alone (the statement text does not say which
--   register); the 734 ms per rebuild x the number of dirty marks is the part that is certain.
--
-- PROPOSED FIX (smallest, reversible): stop caching pt_monitor, as pt_audit and pt_trash already are not.
--   The proper change is in the functions (core.rt_value, core.rt_get_text, ... each have the list
--   ('pt_audit','pt_trash') hard-coded in ~6 places: erp_lists_files.sql, fix_readytext.sql, fix_text_plain.sql,
--   sync_engine.sql:3758, job_door_backup.sql:18/37). I have NOT written that, because it touches six live
--   functions and needs a test-server run.
--   The one-statement version below works because the warmer, the dirty trigger and the publisher only look at
--   rows that EXIST in core.rt_cache - verified in the live source of core.rt_cache_warm, core.rt_cache_mark and
--   core.rt_publish. Read of the whole register after that is still answered (core.rt_value rebuilds it and
--   re-inserts the row - self-healing), so nothing breaks; if something reads the whole pt_monitor again the row
--   comes back and the statement has to be repeated (see "NIGHTLY" below).
--   SIDE EFFECT TO DECIDE: job_door_backup.sql builds its list of registers to back up from core.rt_cache
--   (line 37: "from core.rt_cache where reg like 'pt\_%' and reg not in ('pt_audit','pt_trash')"), so pt_monitor
--   would drop out of the Apps-Script backup list. The monitor lines are diagnostic and also kept in the inbox,
--   but this is Umesh's/Ravi's call.
--   EXPECTED EFFECT: no more 19 MB rebuilds / rewrites / uploads; I estimate it removes the largest single
--   source of cache churn, but the saving in seconds is NOT measured - measure rt_cache_warm mean/total again
--   after a quiet week (pg_stat_statements.reset is not part of this file).
--   RUN TIME: milliseconds. LOCK IMPACT: a one-row delete on core.rt_cache; the warmer takes advisory locks, not
--   table locks. RUN WINDOW: any time (a few seconds of rebuilds simply stop). IDEMPOTENT: deleting a row that is
--   not there does nothing.
-- ============================================================================================================

-- 0. READ-ONLY: the freshness picture (run any time)
select reg, built_at, dirty, changed_at, pub_at, pg_size_pretty(octet_length(txt)::bigint) text_size,
       now() - built_at as age
  from core.rt_cache order by octet_length(txt) desc nulls last limit 15;
select jobid, jobname, schedule, active from cron.job where jobname in ('r1-rt-warm', 'r1-lists-publish', 'creator-feed-products');

-- 1. THE CHANGE (needs the yes)
-- delete from core.rt_cache where reg = 'pt_monitor';

-- 2. NIGHTLY (OPTIONAL, second yes): if a reader brings the row back, remove it after the morning health mail.
--    The mail runs in the morning IST; this runs after the working day. 17:30 UTC = 23:00 IST.
-- select cron.schedule('r1-monitor-uncache', '30 17 * * *', $$ delete from core.rt_cache where reg = 'pt_monitor' $$);

-- 3. CHECK AFTER (next day): the row is gone and stays gone; rt_cache_warm should show fewer long builds
-- select count(*) from core.rt_cache where reg = 'pt_monitor';                                  -- expect 0
-- select calls, round(mean_exec_time) mean_ms, round(total_exec_time/1000) total_s
--   from extensions.pg_stat_statements where query like '%rt_cache_warm%';

-- ============================================================================================================
-- ROLLBACK / UNDO
--   * The row is rebuilt by the system itself on the next whole-register read of pt_monitor
--     (select core.rt_value('pt_monitor')), or by hand:
--       select core.rt_value('pt_monitor');          -- ~0.7 s, rebuilds and inserts the cache row
--   * The nightly job:  select cron.unschedule('r1-monitor-uncache');
--   * There is nothing else to restore: the monitor lines themselves are in the data tables and are not touched.
--
-- GENERAL DESIGN FOR ANY FUTURE MATERIALIZED VIEW (when one is added for the ERP, not now):
--   * one pg_cron job per view, off-peak unless staff need it fresh, always REFRESH ... CONCURRENTLY (needs a
--     unique index on the view) so readers are never blocked; set statement_timeout and lock_timeout in the job;
--   * a freshness column or table (view name, last_ok_at, last_ms, last_error) and an alert when age > 2x the
--     schedule - the live cron history is trimmed to 1 day by "r1-cron-log-trim", so keep your own record;
--   * never refresh inside the 09:00-18:00 IST staff window more often than the data needs.
-- ============================================================================================================
