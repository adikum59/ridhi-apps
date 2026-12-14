-- ============================================================================================================
-- PREPARED, NOT APPLIED - needs Umesh's yes
-- Phase G (4 of 4): core.sync_inbox slimming. Prepared 14 Dec 2026 from READ-ONLY looks at the live ERP database
-- (Supabase project xkpktnsdmpkwaingvdbd). Nothing in this file has been run anywhere.
-- ============================================================================================================
--
-- CHECKED AGAINST THE LIVE SCHEMA (read-only, 14 Dec 2026):
--   core.sync_inbox columns used here: id, at, status, value (jsonb). core.fb_pushback_state columns used: id, on_,
--   upto, test_prefix. Triggers on core.sync_inbox: erp_check_save (AFTER INSERT) and rt_cache_mark (AFTER UPDATE OF
--   status) - an UPDATE of "value" alone fires neither. The planner accepted the batch statement (EXPLAIN only):
--   it walks sync_inbox_pkey in id order and updates through the same index.
--
-- WHAT IS THERE TODAY (live numbers):
--   core.sync_inbox = 869 MB (heap 308 MB, indexes 87 MB, TOAST 474 MB), 575,000 rows. Almost all of the size is
--   the "value" of saves that were applied long ago (status 'done').
--     done, unslimmed, value > 2,000 stored bytes:   older than 3 days: 10,502 rows / 373 MB
--                                                    older than 7 days:  8,515 rows / 298 MB   <- this file
--                                                    older than 14 days: 4,932 rows / 138 MB
--   The largest screens by value size: "test link - erp shop" 169 MB (36k rows), "job - pricing-api" 163 MB,
--   "firebase capture" 73 MB, "test link - erp repl/ord/so/fab..." ~110 MB together.
--   A slimming job already exists (cron r1-inbox-slim, 05:15 IST, core.inbox_slim(3)). It slimmed only 2,464 rows
--   so far because (a) it only touches 4 job/capture screens, (b) only values above 50,000 bytes, and
--   (c) ONLY ids up to the Firebase way-back mark: core.fb_pushback_state is on_=true, upto=223,788, last_run
--   28 Nov 2026; the newest inbox id is about 594,960. About 340,000 'done' rows sit above the mark and are
--   protected by that guard.  >>> DECISION NEEDED FIRST (see section 0). <<<
--
-- WHAT CAN BE TRIMMED SAFELY, AND WHY:
--   Only the "value" of rows with status = 'done' and older than 7 days, where the value is above 2,000 stored
--   bytes. The row stays (id, at, kind, path, screen, email, status, done_at), so every list/ordering that reads
--   ids and paths (rt_changes, rt_live_lists, rt_cache_mark, sync_run for status 'new') is unchanged.
--   The value is replaced by the SAME marker the live function writes: {"_slimmed": true, "bytes": N, "on": date}.
--   NEVER touched: status new / failed (143 failed rows, 8 MB, kept for diagnosis), kind 'delete' (value is null),
--   rows within 7 days, values <= 2,000 bytes, rows above the way-back mark while that mark is on.
--   What is lost: the exact saved content of old applied saves (the live copy of each record is in its own table;
--   Firebase and the nightly backups hold older states). The old file-archive (archive_inbox_day) would export a
--   slimmed row without its value - so slim only what you accept not to archive in full.
--
-- RESULT AND LIMITS:
--   Expected: about 298 MB of stored values (8,515 rows) replaced by about 60-byte markers (7-day rule), once the
--   guard allows it. If the guard stays (way-back mark kept), only ids <= 223,788 qualify: 4,157 rows / 103 MB.
--   The database FILE does not shrink: Postgres reuses the freed TOAST space for new saves, the OS file stays at
--   its size. Giving disk back needs pg_repack (extension is available but NOT installed) or VACUUM FULL (full
--   table lock - not recommended on this table). The benefit is: no further growth, less bloat, smaller backups
--   going forward, less cache pressure. Cost: 1 GB shared_buffers is shared by everything.
--
-- HOW IT MUST BE RUN (batches with a COMMIT each => psql, direct connection, autocommit; NOT the SQL editor, NOT
--   the transaction pooler, NOT a migration):
--     psql "<direct connection string>" -f phase_g_inbox_slim.sql        (run section by section, see markers)
--   BATCH SIZE: 2,000 rows per batch, 0.5 s pause between batches, at most 20 batches and 120 s per run
--   (so one run slims up to 40,000 rows; a second run continues where the first stopped, because it only picks
--   rows that are still big).
--   EXPECTED RUN TIME: about 4 s per batch (live evidence: inbox_slim on 3,000 rows = 5.7 s mean, 11.4 s max) =>
--   about 20-40 s for the 8,515 rows.
--   LOCK IMPACT: row locks only, on the rows being updated, held for one batch (~4 s). The sync engine takes
--   "for update skip locked" on status 'new' rows only - no clash. No table lock. Extra load: ~4 s of one CPU
--   per batch, TOAST + WAL writes of the marker rows, and autovacuum afterwards.
--   RUN WINDOW: 00:30-02:00 IST. Staff saves are 1,000-24,000 per hour from 09:00 to 18:00 IST and under 60 per
--   hour from 22:00 to 08:00 IST. Avoid 02:30-03:30 IST (flowmerce trim job), 04:00 IST (cron log trim),
--   05:15 IST (existing inbox slim).
--   IDEMPOTENT: the batch only selects rows whose stored value is still above 2,000 bytes; slimmed rows are ~60
--   bytes, so a second run finds nothing and does nothing.
-- ============================================================================================================

-- ------------------------------------------------------------------------------------------------------
-- 0. DECISION + READ-ONLY CHECKS (run first, change nothing)
-- ------------------------------------------------------------------------------------------------------
-- 0a. The way-back (Firebase push-back) state. If on_ is true and last_run is old, the guard in the batch limits
--     slimming to ids <= upto. To lift the guard, Umesh decides whether the push-back is finished:
--         select core.fb_pushback_switch(false);     -- NOT part of this file; a separate yes (see memory:
--                                                       "Firebase bridge switch-off")
--     With on_ = false the guard is open (this is how the live core.inbox_slim and core.archive_inbox_ok behave).
select on_, upto, test_prefix, last_run, last_error, (select max(id) from core.sync_inbox) newest_inbox_id
  from core.fb_pushback_state where id = 1;

-- 0b. What would be slimmed right now (counts + stored bytes, nothing is changed). Same filter as the batch.
select count(*) rows_to_slim, pg_size_pretty(coalesce(sum(pg_column_size(value)), 0)::bigint) stored_bytes
  from core.sync_inbox
 where status = 'done' and at < now() - interval '7 days' and value is not null and pg_column_size(value) > 2000
   and id <= coalesce((select case when on_ or test_prefix is not null then upto end from core.fb_pushback_state where id = 1),
                      9223372036854775807);

-- ------------------------------------------------------------------------------------------------------
-- 1. THE SLIM RUN (bounded loop, one COMMIT per batch)
-- ------------------------------------------------------------------------------------------------------
set lock_timeout = '2s';          -- a batch that cannot get its row locks in 2 s fails and stops; nothing is half done
set statement_timeout = '60s';    -- one batch never runs longer than a minute

do $slim$
declare
  c_days        constant int := 7;       -- keep the last 7 days whole
  c_min_bytes   constant int := 2000;    -- stored (compressed) value size; smaller values are not worth touching
  c_batch       constant int := 2000;
  c_max_batches constant int := 20;
  c_max_secs    constant int := 120;
  v_from bigint := 0; v_last bigint; v_n int; v_batches int := 0; v_total int := 0;
  v_t0 timestamptz := clock_timestamp();
begin
  if c_days < 3 then raise exception 'keep at least 3 days'; end if;      -- same floor as core.inbox_slim
  loop
    with c as (
      select id from core.sync_inbox
       where id > v_from and status = 'done' and at < now() - make_interval(days => c_days)
         and value is not null and pg_column_size(value) > c_min_bytes
         and id <= coalesce((select case when on_ or test_prefix is not null then upto end
                               from core.fb_pushback_state where id = 1), 9223372036854775807)
       order by id limit c_batch),
    u as (
      update core.sync_inbox i
         set value = jsonb_build_object('_slimmed', true, 'bytes', octet_length(i.value::text), 'on', now()::date)
        from c where i.id = c.id
      returning i.id)
    select coalesce(max(id), v_from), count(*) into v_last, v_n from u;
    v_total := v_total + v_n; v_batches := v_batches + 1; v_from := v_last;
    raise notice 'batch %: % rows slimmed (total %), last id %', v_batches, v_n, v_total, v_last;
    exit when v_n < c_batch;                                   -- nothing more that qualifies
    exit when v_batches >= c_max_batches or clock_timestamp() - v_t0 > make_interval(secs => c_max_secs);
    commit;
    perform pg_sleep(0.5);
  end loop;
  raise notice 'slimmed % rows in % batches, % s', v_total, v_batches, round(extract(epoch from clock_timestamp() - v_t0));
end $slim$;

-- 2. AFTER: numbers, then let autovacuum reuse the space (a plain VACUUM is non-blocking; do NOT use VACUUM FULL)
select count(*) filter (where value ? '_slimmed') slimmed_rows,
       pg_size_pretty(sum(pg_column_size(value))::bigint) stored_values_now
  from core.sync_inbox;
-- vacuum (analyze) core.sync_inbox;     -- optional, ~1 min, no blocking; autovacuum will do it anyway

-- ------------------------------------------------------------------------------------------------------
-- 3. NIGHTLY UPKEEP (OPTIONAL, a SECOND yes; do not schedule with the run above)
--    About 1,000 rows / 35 MB a day newly cross the 7-day line. The existing r1-inbox-slim (05:15 IST) keeps its
--    50,000-byte / four-screen rule. One extra job, single batch per night:
--      select cron.schedule('r1-inbox-slim-7d', '45 19 * * *',     -- 19:45 UTC = 01:15 IST
--        $$ with c as (select id from core.sync_inbox where status = 'done' and at < now() - interval '7 days'
--                        and value is not null and pg_column_size(value) > 2000
--                        and id <= coalesce((select case when on_ or test_prefix is not null then upto end
--                                              from core.fb_pushback_state where id = 1), 9223372036854775807)
--                      order by id limit 3000)
--           update core.sync_inbox i set value = jsonb_build_object('_slimmed', true, 'bytes', octet_length(i.value::text), 'on', now()::date)
--             from c where i.id = c.id $$);
-- ------------------------------------------------------------------------------------------------------

-- ============================================================================================================
-- ROLLBACK / UNDO
--   * A slimmed value CANNOT be rebuilt from the inbox. The row keeps its id, path and kind; the content comes
--     back only from outside: the record's own table (current state), the nightly backups, or Firebase.
--     => Before the run, Umesh must be happy that old applied saves need not be kept in full. Optional safety copy
--        BEFORE running (costs about 300 MB of database space, drop it after a quiet week):
--          create table if not exists core.sync_inbox_slim_backup_20261214 as
--            select id, value from core.sync_inbox
--             where status = 'done' and at < now() - interval '7 days' and value is not null and pg_column_size(value) > 2000;
--          -- restore one row:  update core.sync_inbox i set value = b.value from core.sync_inbox_slim_backup_20261214 b where b.id = i.id and i.id = <id>;
--          -- drop it later:    drop table core.sync_inbox_slim_backup_20261214;
--   * To stop a run: Ctrl-C in psql (the current batch rolls back, finished batches stay).
--   * The nightly job (section 3), if created:  select cron.unschedule('r1-inbox-slim-7d');
-- ============================================================================================================
