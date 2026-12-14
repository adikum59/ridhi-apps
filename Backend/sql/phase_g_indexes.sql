-- ============================================================================================================
-- PREPARED, NOT APPLIED - needs Umesh's yes
-- Phase G (1 of 4): missing indexes.  Prepared 14 Dec 2026 from READ-ONLY looks at the live ERP database
-- (Supabase project xkpktnsdmpkwaingvdbd). Nothing in this file has been run anywhere.
-- ============================================================================================================
--
-- CHECKED AGAINST THE LIVE SCHEMA (read-only, 14 Dec 2026): core.sync_inbox exists with columns
--   id bigint, at timestamptz, saved_at, email, kind, path, value jsonb, screen, status, section, error, done_at.
-- Existing indexes on it: sync_inbox_pkey (id, 18 MB), sync_inbox_path (path, id desc, 62 MB), sync_inbox_new
-- (id where status in new/applied, 4.5 MB), sync_inbox_waiting (id where status='new', 2.3 MB). The name
-- core.sync_inbox_at is not used by anything.
--
-- EVIDENCE (pg_stat_user_tables since stats reset 23 Nov 2026, plus EXPLAIN, no ANALYZE):
--   * core.sync_inbox: 1,070 sequential scans that read 181 million rows (about 169,000 per scan, i.e. the whole
--     table, 575,000 rows). EXPLAIN of "done rows older than 14 days" = Parallel Seq Scan, cost 47,556.
--     Callers are retention / monitoring queries ("saves today", "waiting vs applied last minute", the archive and
--     slim checks) - none are on the staff save path. So this index is a tidy-up, LOW priority.
--   * The save path itself is already index-driven: rt_changes' read of core.sync_inbox uses sync_inbox_pkey
--     (EXPLAIN: Index Scan using sync_inbox_pkey, id range). No change needed there.
--   * production.order_book (25,948 seq scans), vendor_order_lines (28,206), job_work (4,644), shopify_order_notes
--     (26,630), flowmerce.shop_order (76,785), flowmerce.tracking (19,141): each seq scan reads about the whole
--     table, and the tables are small (2k-19k rows). These come from whole-register rebuilds inside
--     core.rt_build (plpgsql, not visible in pg_stat_statements). A whole-table read is the right plan for a
--     whole-register build, so NO index is proposed for them. I could not see the individual statements, so I
--     cannot prove an index would help; I am not guessing.
--   * sellora.fetch_runs and flowmerce.sync_run: 2,028 and 1,023 seq scans, but the status queries I could see
--     already use an index (EXPLAIN: Bitmap Index Scan on fetch_runs_job / sync_run_job_time). NO index proposed.
--   * history.audit_entries (at_time) already exists and is used (EXPLAIN: Index Scan using audit_entries_at).
--     The existing archive doors filter on (at_time at time zone 'Asia/Kolkata')::date, which cannot use it;
--     phase_g_audit_archive.sql uses a plain at_time range instead, so no index is needed.
--
-- WHAT THIS FILE WOULD ADD (1 index):
--   core.sync_inbox_at  on core.sync_inbox (at)
--   Size cost: about 18 MB (same width as sync_inbox_pkey, 575k rows; ESTIMATE, measure after with the query below).
--   Write cost: one extra b-tree entry per saved change (about 21,000 saves a day) - negligible.
--
-- HOW IT MUST BE RUN:
--   CREATE INDEX CONCURRENTLY cannot run inside a transaction block. So:
--     * use psql on the DIRECT connection (db.<ref>.supabase.co:5432) in autocommit mode, one statement at a time;
--     * NOT the Supabase SQL editor and NOT the transaction-mode pooler (both wrap statements in a transaction);
--     * NOT through the Supabase MCP / apply_migration (migrations run in a transaction).
--   EXPECTED RUN TIME: about 10-30 seconds (ESTIMATE: 575k rows, 308 MB heap; the live "inbox_slim" statement on
--   3,000 rows takes 5.7 s mean, so this table is not fast to scan). Two passes because it is CONCURRENTLY.
--   LOCK IMPACT: takes SHARE UPDATE EXCLUSIVE only - saves (INSERT/UPDATE) keep running. It waits for any older
--   open transaction to finish first (the 10-second sync engine and 15-second cache warmer are short). It adds
--   read/write load of one table scan x2. RUN WINDOW: 00:30-02:00 IST (staff saves are almost zero from 22:00 to
--   08:00 IST; the live jobs at 02:30-03:30 IST, 04:00 IST and 05:15 IST are avoided).
--   If it is cancelled it leaves an INVALID index: drop it (undo below) and run again.
--
-- IDEMPOTENT: IF NOT EXISTS. Re-running does nothing once the index is there (check indisvalid, below).
-- ============================================================================================================

\echo '--- 0. before: confirm nothing is using the name, and the table size'
select indexname from pg_indexes where schemaname = 'core' and tablename = 'sync_inbox' and indexname = 'sync_inbox_at';
select pg_size_pretty(pg_relation_size('core.sync_inbox')) heap, pg_size_pretty(pg_indexes_size('core.sync_inbox')) indexes;

set lock_timeout = '5s';        -- give up quickly instead of queueing behind a long transaction
set statement_timeout = 0;      -- the build is allowed to take its time (it is non-blocking)

-- 1. the index
create index concurrently if not exists sync_inbox_at on core.sync_inbox (at);

\echo '--- 2. after: it must be VALID, and its size recorded'
select i.indexrelid::regclass idx, i.indisvalid valid, pg_size_pretty(pg_relation_size(i.indexrelid)) size
  from pg_index i where i.indexrelid = 'core.sync_inbox_at'::regclass;
analyze core.sync_inbox;
explain select count(*) from core.sync_inbox where at < now() - interval '14 days' and status = 'done';  -- expect an Index/Bitmap scan, not Seq Scan

-- ============================================================================================================
-- ROLLBACK / UNDO (safe any time; nothing depends on the index):
--   set lock_timeout = '5s';
--   drop index concurrently if exists core.sync_inbox_at;
-- If the build was interrupted and left an INVALID index, the same DROP removes it.
-- ============================================================================================================
-- NOT PROPOSED, FOR LATER REVIEW ONLY (do not run): the live database reports 1,106 indexes never used since
-- 23 Nov, 56 MB in total (pg_stat_user_indexes idx_scan = 0). Dropping them saves little and needs a case-by-case
-- check (some guard unique rules or foreign keys). Also sync_inbox_new (981 scans) overlaps sync_inbox_waiting.
-- The Supabase performance advisor output is 342 KB and was only checked for its category names
-- (unindexed foreign keys, unused index, duplicate index, multiple permissive policies, no primary key).
-- ============================================================================================================
