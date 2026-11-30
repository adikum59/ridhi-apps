-- 20 · Shopify analytics (ShopifyQL) into the 11 sq_* tables, filled by the Flowmerce-Sync backend (src/analytics.ts).
-- (Applied as migrations flowmerce_20 and flowmerce_20b; this file is the final version.)
--
-- One function saves rows into any sq_* table: it finds the table's primary key itself and does an upsert, so a day read again
-- simply overwrites that day. A day marked is_final is never touched again. Only the columns that were sent are written (the
-- table's own defaults, e.g. 0 for money, cover the rest). Key columns that are empty arrive as ''. The function adds
-- workspace_id, store_id and pulled_at.

create or replace function flowmerce.sq_ingest(p_store text, p_table text, p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  st uuid; ws uuid; v_rows jsonb; v_pk text; v_cols text; v_set text; v_reg regclass; v_final boolean; n integer;
begin
  if p_table !~ '^sq_[a-z0-9_]+$' then raise exception 'not an analytics table: %', p_table; end if;
  select c.oid::regclass into v_reg
    from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
   where ns.nspname = 'flowmerce' and c.relname = p_table and c.relkind in ('r', 'p');
  if v_reg is null then raise exception 'no such analytics table: %', p_table; end if;

  select s.id, s.workspace_id into st, ws from flowmerce.store s where s.code = p_store;
  if st is null then raise exception 'unknown store %', p_store; end if;

  select jsonb_agg(r || jsonb_build_object('workspace_id', ws, 'store_id', st, 'pulled_at', now()))
    into v_rows from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) r;
  if v_rows is null then return 0; end if;

  select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into v_cols
    from pg_attribute a
   where a.attrelid = v_reg and a.attnum > 0 and not a.attisdropped
     and a.attname in (select distinct jsonb_object_keys(r) from jsonb_array_elements(v_rows) r);

  select string_agg(quote_ident(a.attname), ', ' order by array_position(i.indkey::int2[], a.attnum))
    into v_pk from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey::int2[])
   where i.indrelid = v_reg and i.indisprimary;

  select string_agg(format('%1$I = excluded.%1$I', a.attname), ', ')
    into v_set from pg_attribute a
   where a.attrelid = v_reg and a.attnum > 0 and not a.attisdropped and a.attname not in ('workspace_id', 'store_id')
     and a.attname in (select distinct jsonb_object_keys(r) from jsonb_array_elements(v_rows) r)
     and a.attnum <> all (select unnest(i.indkey::int2[]) from pg_index i where i.indrelid = v_reg and i.indisprimary);

  v_final := exists (select 1 from pg_attribute where attrelid = v_reg and attname = 'is_final' and not attisdropped);

  execute format(
    'insert into %1$s as t (%5$s) select %5$s from jsonb_populate_recordset(null::%1$s, $1) on conflict (%2$s) do update set %3$s %4$s',
    v_reg, v_pk, v_set, case when v_final then 'where t.is_final is not true' else '' end, v_cols) using v_rows;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function flowmerce.sq_ingest(text, text, jsonb) from public, anon, authenticated;
grant execute on function flowmerce.sq_ingest(text, text, jsonb) to service_role;

-- the job, OFF until checked live. Login = the store's own Flowmerce Shopify app (needs read_reports, which both apps have).
insert into flowmerce.connection (workspace_id, store_id, provider_code, account_ref, display_name, auth_type, secret_name, can_write, status)
select s.workspace_id, s.id, 'shopifyql', 'analytics', 'Shopify analytics (' || s.code || ')', 'client_credentials',
       'FLOWMERCE_' || s.code || '_CLIENT_SECRET', false, 'active'
  from flowmerce.store s
on conflict (store_id, provider_code, account_ref) do nothing;

insert into flowmerce.sync_job (workspace_id, store_id, connection_id, stream, mode, schedule_cron, repull_days, is_enabled)
select c.workspace_id, c.store_id, c.id, 'shopify.analytics', 'incremental', '0 */6 * * *', 3, false
  from flowmerce.connection c where c.provider_code = 'shopifyql'
on conflict (connection_id, stream, mode) do nothing;
