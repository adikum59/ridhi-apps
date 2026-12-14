-- ============================================================================================================
-- PREPARED, NOT APPLIED - needs Umesh's yes
-- Phase G (3 of 4): audit archive - move old audit rows to archive TABLES inside the ERP database, in batches.
-- Prepared 14 Dec 2026 from READ-ONLY looks at the live ERP database (Supabase project xkpktnsdmpkwaingvdbd).
-- Nothing in this file has been run anywhere.
-- ============================================================================================================
--
-- CHECKED AGAINST THE LIVE SCHEMA (read-only, 14 Dec 2026):
--   history.audit_entries (id, month, entry_id, at_time, by_email, tab, kind, n, note, paths, person_id, mark,
--     legacy_key, firebase, fp, created_at, created_by, updated_at, updated_by) - 82,404 rows, 96 MB, oldest
--     29 Oct 2026, newest today.
--   history.audit_changes (id, audit_entry_id, place, path, list, mark, legacy_key, firebase, fp, created_at,
--     created_by, updated_at, updated_by) - 142,600 rows, 118 MB, no orphans (every change has its entry).
--   Foreign key: audit_changes.audit_entry_id -> audit_entries(id) (no cascade). Other FKs go to core.people.
--   Triggers (all four on both tables): aa_fp, zz_stamp (BEFORE INSERT/UPDATE), sku_side_rules (BEFORE
--   INSERT/DELETE/UPDATE) and zz_log (AFTER ... copies to core.change_log). sku_side_rules, zz_log and zz_stamp
--   all return at once when core.loading() is true (setting core.loading = 'on'); the live archive doors use the
--   same switch, so this file does too. Both tables have row security on; anon/authenticated hold default grants
--   (the new tables below get theirs revoked). The planner accepted the move statement (EXPLAIN of the two
--   DELETE parts only; the INSERT parts need the archive tables, which do not exist yet - see TEST FIRST).
--
-- WHAT EXISTS TODAY AND WHY THIS IS NEEDED:
--   * Standing decision (Ravi, 23 Nov 2026, ERP-DB/sql/archive_30_days.sql): "just 30 days in the table, the rest
--     in archive". It was done by a Firebase function (archiveNightly, 4:15 IST) writing one .json.gz per day to
--     the private storage bucket erp-archive and then deleting from the table. core.archive_log shows only 28
--     audit days archived (1-28 Oct, 35,973 rows, 14.5 MB), last run 27 Nov 2026 22:45 UTC; sync_inbox was never
--     archived (0 rows). The Firebase functions were deleted on 10 Dec (see "MIS on the R-one backend"), so the
--     nightly archive has not run for ~17 days and I found no replacement. 19,929 entries (+ 34,687 changes) are
--     now older than 30 days and unmoved.
--   * The live doors (core.archive_days / archive_audit_day / archive_audit_delete) refuse anything under 30 days.
--     This file keeps the same 30-day floor.
--
-- PROPOSED RETENTION (exact): keep the LAST 30 FULL INDIAN DAYS in history.audit_entries / audit_changes
--   (cut-off = start of today IST minus 30 days). Older rows move to history.audit_entries_archive /
--   history.audit_changes_archive. WHY 30: it is the owner's standing decision (Ravi, 23 Nov), the live doors
--   already enforce it as the minimum, and the ERP history screen shows the last 30 days from the table.
--   If Umesh prefers a longer window, change c_keep_days (>= 30) below; 90 days would keep ~170k entries hot.
--   Growth now: about 1,800 entries and 4,700 changes a day (~4 MB a day).
-- WHAT IT BUYS (be clear): the archive tables live in the SAME database, so the database does not get smaller.
--   It makes the hot tables ~25% smaller today (19,929 of 82,404 entries) and keeps them flat afterwards, so the
--   audit screen builds (pt_audit) and the 134 sequential scans of audit_entries (8.4 M rows read) get cheaper.
--   To really free disk, export the archive tables to files and drop them (a later, separate yes).
--   Also note: flowmerce.audit_log (122k rows, 87 MB, 20 days old, +6,100 rows a day = the fastest-growing audit
--   table, ~1.6 GB a year, almost never read: 11 index scans) is NOT in this file - it belongs to the Flowmerce
--   database and needs its own retention decision.
--
-- WHAT THIS CHANGES FOR PEOPLE: audit lines older than 30 days no longer appear in the live history screen / the
--   pt_audit register after the move (same as the Oct files today). I did NOT read the page code that fills the
--   history screen; Umesh/Ravi should confirm that nobody needs >30 days there before running. Restore is below.
--
-- HOW IT MUST BE RUN: psql, DIRECT connection, autocommit (COMMIT per batch inside DO). NOT the SQL editor, NOT
--   the transaction pooler, NOT a migration. Section 1 (DDL) is fast and may also go as a migration.
--   BATCH: 2,000 entries (+ their ~4,300 changes) per batch, 0.5 s pause, at most 30 batches / 150 s per run.
--   EXPECTED RUN TIME: about 2-4 s per batch (ESTIMATE - 2,000 deletes + 6,300 index-heavy inserts, with 5 and 6
--   indexes on the two hot tables); 10 batches = ~30 s for today's 19,929 entries.
--   LOCK IMPACT: row locks only (on the moved rows), per batch. The two new tables are new - no one else uses
--   them. The DELETE takes ROW EXCLUSIVE on the hot tables (the same as a normal save); it does not block saves.
--   The FK check at the end of each statement is a read. ANALYZE (section 3) is light.
--   LOAD: a few seconds of one CPU per batch + WAL for ~8,000 rows; autovacuum cleans up afterwards.
--   RUN WINDOW: 00:30-02:00 IST (audit saves: pt_audit has ~10,000 saves in 3-4 working days, none at night).
--   IDEMPOTENT: tables/indexes are IF NOT EXISTS; the move only picks rows older than the cut-off, so running it
--   again moves only what has aged since.
--   TEST FIRST: per the roadmap method (test server before live), run sections 1-3 against the test database
--   with a copy of the data and compare counts. This file has NOT been executed anywhere, including the CTE.
-- ============================================================================================================

-- ------------------------------------------------------------------------------------------------------
-- 0. READ-ONLY CHECK BEFORE (note the numbers)
-- ------------------------------------------------------------------------------------------------------
select count(*) entries_total,
       count(*) filter (where at_time < ((date_trunc('day', now() at time zone 'Asia/Kolkata') - interval '30 days') at time zone 'Asia/Kolkata')) entries_to_move,
       (select count(*) from history.audit_changes) changes_total,
       (select count(*) from history.audit_changes c join history.audit_entries e on e.id = c.audit_entry_id
         where e.at_time < ((date_trunc('day', now() at time zone 'Asia/Kolkata') - interval '30 days') at time zone 'Asia/Kolkata')) changes_to_move
  from history.audit_entries;

-- ------------------------------------------------------------------------------------------------------
-- 1. THE ARCHIVE TABLES (same columns as the hot tables, no triggers, no foreign keys, plus archived_at)
-- ------------------------------------------------------------------------------------------------------
create table if not exists history.audit_entries_archive (like history.audit_entries including defaults, primary key (id));
create table if not exists history.audit_changes_archive (like history.audit_changes including defaults, primary key (id));
alter table history.audit_entries_archive add column if not exists archived_at timestamptz not null default now();
alter table history.audit_changes_archive add column if not exists archived_at timestamptz not null default now();
create index if not exists audit_entries_archive_at on history.audit_entries_archive (at_time);      -- range restore / lookup
create index if not exists audit_changes_archive_entry on history.audit_changes_archive (audit_entry_id);
alter table history.audit_entries_archive enable row level security;       -- no policy = nobody but the server roles
alter table history.audit_changes_archive enable row level security;
revoke all on history.audit_entries_archive, history.audit_changes_archive from public, anon, authenticated;

-- ------------------------------------------------------------------------------------------------------
-- 2. THE MOVE (bounded loop, one COMMIT per batch, refuses a result that does not add up)
-- ------------------------------------------------------------------------------------------------------
set lock_timeout = '2s';
set statement_timeout = '60s';

do $arch$
declare
  c_keep_days   constant int := 30;      -- never below 30 (the live doors' floor)
  c_batch       constant int := 2000;
  c_max_batches constant int := 30;
  c_max_secs    constant int := 150;
  v_cut timestamptz; v_me int; v_mc int; v_ie int; v_ic int;
  v_batches int := 0; v_te int := 0; v_tc int := 0; v_t0 timestamptz := clock_timestamp();
begin
  if c_keep_days < 30 then raise exception 'keep at least 30 days'; end if;
  v_cut := (date_trunc('day', now() at time zone 'Asia/Kolkata') - make_interval(days => c_keep_days)) at time zone 'Asia/Kolkata';
  perform set_config('core.loading', 'on', false);     -- same as the live archive doors: no copies into core.change_log
  loop
    with pick as (
      select id from history.audit_entries where at_time < v_cut order by at_time, id limit c_batch),
    mv_c as (delete from history.audit_changes c using pick p where c.audit_entry_id = p.id returning c.*),
    ins_c as (insert into history.audit_changes_archive select * from mv_c returning 1),
    mv_e as (delete from history.audit_entries e using pick p where e.id = p.id returning e.*),
    ins_e as (insert into history.audit_entries_archive select * from mv_e returning 1)
    select (select count(*) from mv_e), (select count(*) from mv_c), (select count(*) from ins_e), (select count(*) from ins_c)
      into v_me, v_mc, v_ie, v_ic;
    -- the numbers must agree, or this batch is undone (the exception rolls it back, nothing is lost)
    if v_me <> v_ie or v_mc <> v_ic then
      raise exception 'archive batch does not add up: entries moved % inserted %, changes moved % inserted %', v_me, v_ie, v_mc, v_ic;
    end if;
    v_batches := v_batches + 1; v_te := v_te + v_me; v_tc := v_tc + v_mc;
    raise notice 'batch %: % entries, % changes moved (total % / %)', v_batches, v_me, v_mc, v_te, v_tc;
    exit when v_me < c_batch;                                  -- nothing older is left
    exit when v_batches >= c_max_batches or clock_timestamp() - v_t0 > make_interval(secs => c_max_secs);
    commit;
    perform pg_sleep(0.5);
  end loop;
  perform set_config('core.loading', '', false);
  raise notice 'moved % entries and % changes in % batches', v_te, v_tc, v_batches;
end $arch$;
-- If the DO block fails, close the psql session (core.loading was set for the session only).

-- ------------------------------------------------------------------------------------------------------
-- 3. AFTER: check, refresh planner numbers. (no VACUUM FULL; autovacuum reuses the space)
-- ------------------------------------------------------------------------------------------------------
select (select count(*) from history.audit_entries) hot_entries, (select count(*) from history.audit_entries_archive) archived_entries,
       (select count(*) from history.audit_changes) hot_changes, (select count(*) from history.audit_changes_archive) archived_changes,
       (select count(*) from history.audit_entries) + (select count(*) from history.audit_entries_archive) entries_sum_should_be_82404_plus_new;
select count(*) orphans from history.audit_changes c where not exists (select 1 from history.audit_entries e where e.id = c.audit_entry_id);   -- must be 0
analyze history.audit_entries; analyze history.audit_changes;
-- Record it where the older archive is recorded (kind 'audit' rows hold the file archive; this note marks the table archive):
-- insert into core.archive_log (kind, day, rows, bytes, path, note)
--   values ('audit', (now() at time zone 'Asia/Kolkata')::date, <entries moved>, null, 'table:history.audit_entries_archive', 'phase G table archive');

-- ------------------------------------------------------------------------------------------------------
-- 4. NIGHTLY UPKEEP (OPTIONAL, a SECOND yes). About 1,800 entries a day age past the line. One batch a night:
--      select cron.schedule('r1-audit-archive', '0 20 * * *',       -- 20:00 UTC = 01:30 IST
--        $$ select set_config('core.loading', 'on', true);
--           with pick as (select id from history.audit_entries
--                          where at_time < ((date_trunc('day', now() at time zone 'Asia/Kolkata') - interval '30 days') at time zone 'Asia/Kolkata')
--                          order by at_time, id limit 4000),
--           mv_c as (delete from history.audit_changes c using pick p where c.audit_entry_id = p.id returning c.*),
--           ins_c as (insert into history.audit_changes_archive select * from mv_c returning 1),
--           mv_e as (delete from history.audit_entries e using pick p where e.id = p.id returning e.*),
--           ins_e as (insert into history.audit_entries_archive select * from mv_e returning 1)
--           select (select count(*) from mv_e), (select count(*) from ins_e) $$);
--    (A cron command runs in one transaction, so the loop with COMMIT above cannot be used there; 4,000 a night
--     is twice the daily growth.)
-- ------------------------------------------------------------------------------------------------------

-- ============================================================================================================
-- RESTORE (put a day range back into the live tables; nothing is deleted from the archive until the check passes)
--   Run in psql on the direct connection. Example: everything of 1-28 Nov 2026 (IST):
--     select set_config('core.loading', 'on', false);
--     begin;
--       insert into history.audit_entries
--         select <the original columns, i.e. all except archived_at> from history.audit_entries_archive
--          where at_time >= '2026-11-01 00:00+05:30' and at_time < '2026-11-29 00:00+05:30';
--       insert into history.audit_changes
--         select <all except archived_at> from history.audit_changes_archive
--          where audit_entry_id in (select id from history.audit_entries_archive
--                                    where at_time >= '2026-11-01 00:00+05:30' and at_time < '2026-11-29 00:00+05:30');
--       -- check the counts equal what you selected, then:
--       delete from history.audit_changes_archive where audit_entry_id in (select id from history.audit_entries_archive where at_time >= ... and at_time < ...);
--       delete from history.audit_entries_archive where at_time >= ... and at_time < ...;
--     commit;
--     select set_config('core.loading', '', false);
--   (Entries first, then changes, because of the foreign key. The id, legacy_key and fp values are unchanged, so
--    the unique legacy_key rule rejects a duplicate rather than doubling a line.)
--
-- UNDO OF THIS FILE: restore everything first (above), confirm counts, and only then:
--     drop table if exists history.audit_changes_archive;
--     drop table if exists history.audit_entries_archive;
--   and, if the nightly job was created:  select cron.unschedule('r1-audit-archive');
-- ============================================================================================================
