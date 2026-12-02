-- ERP-DB change 012 · THE FNSKU LIST TOPS ITSELF UP EVERY NIGHT                    written 2 Dec 2026 · run on live: ____
--
-- WHAT IT DOES
--   Every scanner (Pack & verify, Scan to pack, Finished Goods scanning, the phone) turns the FNSKU on a label into a SKU through
--   the list pt_fnskuMap. That list was filled by hand on 16 Sep and never again, so a label of a SKU listed on Amazon since then
--   read "NOT KNOWN" (2 Dec: X005BQXDHL, CPC039-5454). Amazon's FBA stock is copied into flowmerce.fba_stock all day;
--   this adds a function that reads it every night and adds the codes the list is missing.
--   core.fnsku_list_refresh() adds a code only when ALL of these hold (Ravi, 2 Dec):
--     · it is a real label code: X00 and 7 more letters or digits (ASIN-shaped B0… codes are not labels);
--     · it belongs to ONE SKU (a code on two SKUs would pack the wrong article);
--     · that SKU is in the Master Database or the custom SKUs;
--     · it is not on the list yet.
--   Codes already on the list are never changed or removed. The list's date (`at`) is renewed on every run, so the age shown on
--   Pack & verify means "checked against Amazon's stock this many days ago".
--   If the Amazon stock copy is older than 3 days, or the list is missing, it does nothing and says why: the age then grows
--   and Pack & verify turns it red.
--   The save goes into core.sync_inbox as 'server' (a nightly job has no sign-in, so core.rt_save cannot be used); the sync
--   timer applies it within seconds, like any other save.
--   A manual "Refresh from Amazon" in Finished Goods still replaces the whole list with Amazon's report; the next night puts
--   the codes it did not carry back.
--
-- UNDO
--   select cron.unschedule('r1-fnsku-refresh');
--   drop function core.fnsku_list_refresh();
--   (The list as it was before the first merge is core.bk_fnskumap_20261202.)
--
-- RUN: Supabase -> SQL editor -> paste all -> Run. The last query prints PASS. To try it at once: select core.fnsku_list_refresh();

create or replace function core.fnsku_list_refresh() returns text
language plpgsql security definer set search_path to 'core', 'public'
as $f$
declare
  cur jsonb := core.rt_value('pt_fnskuMap');
  stock_at timestamptz;
  n_old int; n_add int; merged text;
begin
  select max(as_of) into stock_at from flowmerce.fba_stock;
  if stock_at is null or stock_at < now() - interval '3 days' then
    return 'skipped: the Amazon FBA stock copy is older than 3 days (' || coalesce(stock_at::text, 'empty') || ') — the list is left as it is';
  end if;
  if cur is null or coalesce(cur->>'list', '') = '' then
    return 'skipped: there is no FNSKU list to add to';
  end if;

  with have as (select l from regexp_split_to_table(cur->>'list', E'\n') l where l <> ''),
       twice as (select upper(fnsku) f from flowmerce.fba_stock where fnsku <> '' group by 1 having count(distinct upper(seller_sku)) > 1),
       ours as (select upper(sku) s from core.skus union select upper(sku) from core.custom_skus),
       fresh as (select distinct upper(x.fnsku) f, upper(x.seller_sku) s from flowmerce.fba_stock x
                  where x.fnsku ~ '^X00[A-Za-z0-9]{7}$'
                    and upper(x.fnsku) not in (select f from twice)
                    and upper(x.seller_sku) in (select s from ours)
                    and not exists (select 1 from have h where upper(split_part(h.l, E'\t', 1)) = upper(x.fnsku)))
  select (select count(*) from have), (select count(*) from fresh),
         (select string_agg(l, E'\n') from have) || coalesce(E'\n' || (select string_agg(f || E'\t' || s, E'\n' order by f) from fresh), '')
    into n_old, n_add, merged;

  insert into core.sync_inbox (saved_at, email, kind, path, value, screen)
  values (now(), 'server', 'put', 'pt_fnskuMap',
          jsonb_build_object('at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                             'by', 'nightly top-up from the Amazon FBA stock (job r1-fnsku-refresh)',
                             'n', n_old + n_add, 'src', 'Amazon FBA inventory report + FBA stock sync', 'list', merged),
          'FNSKU list nightly top-up');
  return format('refreshed: %s codes kept, %s added, Amazon stock copy from %s', n_old, n_add, stock_at);
end $f$;

-- Like every other function here: not callable from a browser, only by the database itself (see 008_close_open_functions.sql).
revoke all on function core.fnsku_list_refresh() from public, anon, authenticated;

-- 3:45 am India time (22:15 UTC), when nobody is packing. Running this file again only re-sets the same job.
select cron.schedule('r1-fnsku-refresh', '15 22 * * *', 'select core.fnsku_list_refresh()');

select case when exists (select 1 from cron.job where jobname = 'r1-fnsku-refresh' and command = 'select core.fnsku_list_refresh()')
             and to_regprocedure('core.fnsku_list_refresh()') is not null
            then 'PASS · the FNSKU list tops itself up at 3:45 am India time' else 'FAIL · tell Claude' end as result;
