-- 19 · Amazon MCF (Fulfillment Outbound) into mcf_order / mcf_item / mcf_package, filled by the Flowmerce-Sync backend.
--
-- The backend (src/mcf.ts) does three things per run, one database call per batch:
--   1. lists MCF orders changed since the cursor            → mcf_ingest (header only)
--   2. reads the detail (items, parcels) of orders that have none yet or changed since → mcf_ingest (items + packages)
--   3. asks Amazon for tracking of parcels not delivered yet → mcf_package_update
-- Rules: the same call twice changes nothing more; delivered_at, once set, is never cleared; last scan place is
-- "city, state" only; nothing personal is stored (no names, no addresses).
-- Orders called SHOP-<number> are linked to the Shopify order with that number.

alter table flowmerce.mcf_order add column if not exists detail_at timestamptz;

create or replace function flowmerce.mcf_ingest(p_store text, p_rows jsonb, p_run uuid default null)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  st uuid; ws uuid; r jsonb; pk jsonb; it jsonb;
  v_oid uuid; v_order uuid; v_ship uuid; v_num bigint; v_tn text;
  n_orders integer := 0; n_items integer := 0; n_pk integer := 0;
begin
  select s.id, s.workspace_id into st, ws from flowmerce.store s where s.code = p_store;
  if st is null then raise exception 'unknown store %', p_store; end if;

  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    if coalesce(r ->> 'seller_fulfillment_order_id', '') = '' then continue; end if;

    v_order := null;
    if (r ->> 'seller_fulfillment_order_id') ~ '^SHOP-[0-9]{1,12}$' then
      v_num := substr(r ->> 'seller_fulfillment_order_id', 6)::bigint;
      select so.id into v_order from flowmerce.shop_order so where so.store_id = st and so.order_number = v_num limit 1;
    end if;

    insert into flowmerce.mcf_order as mo (
      workspace_id, store_id, order_id, seller_fulfillment_order_id, amazon_order_id, marketplace_id, status,
      shipping_speed, received_at, status_updated_at, source, synced_at, detail_at)
    values (
      ws, st, v_order, r ->> 'seller_fulfillment_order_id', r ->> 'amazon_order_id', r ->> 'marketplace_id',
      coalesce(r ->> 'status', 'UNKNOWN'), r ->> 'shipping_speed',
      (r ->> 'received_at')::timestamptz, (r ->> 'status_updated_at')::timestamptz, 'spapi', now(),
      case when r ? 'items' then now() end)
    on conflict (store_id, seller_fulfillment_order_id) do update set
      order_id          = coalesce(excluded.order_id, mo.order_id),
      amazon_order_id   = coalesce(excluded.amazon_order_id, mo.amazon_order_id),
      marketplace_id    = coalesce(excluded.marketplace_id, mo.marketplace_id),
      status            = excluded.status,
      shipping_speed    = coalesce(excluded.shipping_speed, mo.shipping_speed),
      received_at       = coalesce(excluded.received_at, mo.received_at),
      status_updated_at = coalesce(excluded.status_updated_at, mo.status_updated_at),
      source            = 'spapi',
      synced_at         = now(),
      detail_at         = coalesce(excluded.detail_at, mo.detail_at)
    returning mo.id into v_oid;
    n_orders := n_orders + 1;

    if r ? 'items' then
      delete from flowmerce.mcf_item where mcf_order_id = v_oid;
      for it in select * from jsonb_array_elements(coalesce(r -> 'items', '[]'::jsonb)) loop
        if coalesce(it ->> 'seller_sku', '') = '' then continue; end if;
        insert into flowmerce.mcf_item (workspace_id, store_id, mcf_order_id, seller_sku, quantity, cancelled_quantity, unfulfillable_quantity)
        values (ws, st, v_oid, it ->> 'seller_sku', coalesce((it ->> 'quantity')::int, 0),
                coalesce((it ->> 'cancelled_quantity')::int, 0), coalesce((it ->> 'unfulfillable_quantity')::int, 0));
        n_items := n_items + 1;
      end loop;
    end if;

    if r ? 'packages' then
      for pk in select * from jsonb_array_elements(coalesce(r -> 'packages', '[]'::jsonb)) loop
        if pk ->> 'package_number' is null then continue; end if;
        v_tn := nullif(pk ->> 'tracking_number', '');
        v_ship := null;
        if v_tn is not null then
          select t.shipment_id into v_ship from flowmerce.tracking t where t.store_id = st and t.tracking_number = v_tn limit 1;
        end if;
        insert into flowmerce.mcf_package as mp (
          workspace_id, store_id, mcf_order_id, shipment_id, amazon_shipment_id, package_number, carrier_code,
          tracking_number, estimated_arrival_at, shipped_at, status)
        values (
          ws, st, v_oid, v_ship, pk ->> 'amazon_shipment_id', (pk ->> 'package_number')::int, pk ->> 'carrier_code',
          v_tn, (pk ->> 'estimated_arrival_at')::timestamptz, (pk ->> 'shipped_at')::timestamptz, pk ->> 'status')
        on conflict (mcf_order_id, package_number) do update set
          shipment_id          = coalesce(excluded.shipment_id, mp.shipment_id),
          amazon_shipment_id   = coalesce(excluded.amazon_shipment_id, mp.amazon_shipment_id),
          carrier_code         = coalesce(excluded.carrier_code, mp.carrier_code),
          tracking_number      = coalesce(excluded.tracking_number, mp.tracking_number),
          estimated_arrival_at = coalesce(excluded.estimated_arrival_at, mp.estimated_arrival_at),
          shipped_at           = coalesce(excluded.shipped_at, mp.shipped_at),
          status               = coalesce(excluded.status, mp.status);
        n_pk := n_pk + 1;
      end loop;
    end if;
  end loop;

  return jsonb_build_object('orders', n_orders, 'items', n_items, 'packages', n_pk);
end $$;

-- tracking answers for parcels: [{seller_fulfillment_order_id, package_number, tracking_status, delivered_at, last_scan_at, ...}]
-- A row with only the two ids just marks the parcel as checked (used when Amazon has no answer, so it is not asked every run).
create or replace function flowmerce.mcf_package_update(p_store text, p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare st uuid; r jsonb; n integer := 0; k integer;
begin
  select s.id into st from flowmerce.store s where s.code = p_store;
  if st is null then raise exception 'unknown store %', p_store; end if;
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    update flowmerce.mcf_package mp set
      -- a delivery is final: once delivered_at is set the status stays DELIVERED (migrations 19b/19c)
      tracking_status      = case when mp.delivered_at is not null then 'DELIVERED'
                                  when (r ->> 'delivered_at') is not null then 'DELIVERED'
                                  else coalesce(r ->> 'tracking_status', mp.tracking_status) end,
      tracking_number      = coalesce(nullif(r ->> 'tracking_number', ''), mp.tracking_number),
      carrier_code         = coalesce(r ->> 'carrier_code', mp.carrier_code),
      estimated_arrival_at = coalesce((r ->> 'estimated_arrival_at')::timestamptz, mp.estimated_arrival_at),
      delivered_at         = coalesce(mp.delivered_at, (r ->> 'delivered_at')::timestamptz),
      last_scan_at         = case when r ->> 'last_scan_at' is not null then (r ->> 'last_scan_at')::timestamptz else mp.last_scan_at end,
      last_scan_text       = case when r ->> 'last_scan_at' is not null then left(r ->> 'last_scan_text', 300) else mp.last_scan_text end,
      last_scan_place      = case when r ->> 'last_scan_at' is not null then left(r ->> 'last_scan_place', 120) else mp.last_scan_place end,
      checked_at           = now()
     from flowmerce.mcf_order mo
    where mo.id = mp.mcf_order_id and mo.store_id = st
      and mo.seller_fulfillment_order_id = r ->> 'seller_fulfillment_order_id'
      and mp.package_number = (r ->> 'package_number')::int;
    get diagnostics k = row_count;
    n := n + k;
  end loop;
  return n;
end $$;

-- orders whose detail (items, parcels) is missing or older than their last status change, newest first
create or replace function flowmerce.mcf_need_detail(p_store text, p_limit integer default 25)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(jsonb_agg(x.id), '[]'::jsonb) from (
    select mo.seller_fulfillment_order_id as id
      from flowmerce.mcf_order mo join flowmerce.store s on s.id = mo.store_id
     where s.code = p_store and (mo.detail_at is null or mo.detail_at < mo.status_updated_at)
     order by coalesce(mo.status_updated_at, mo.received_at) desc nulls last
     limit greatest(p_limit, 1)) x;
$$;

-- orders that Amazon could not give detail for (deleted there): stop asking
create or replace function flowmerce.mcf_mark_detail(p_store text, p_ids jsonb)
returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare n integer;
begin
  update flowmerce.mcf_order mo set detail_at = now()
   from flowmerce.store s
  where s.id = mo.store_id and s.code = p_store
    and mo.seller_fulfillment_order_id in (select jsonb_array_elements_text(coalesce(p_ids, '[]'::jsonb)));
  get diagnostics n = row_count;
  return n;
end $$;

-- parcels to ask Amazon about: not delivered, never checked or last checked 3+ hours ago.
-- Parcels shipped 120+ days ago are asked once only.
create or replace function flowmerce.mcf_need_tracking(p_store text, p_limit integer default 40)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('o', x.o, 'n', x.n)), '[]'::jsonb) from (
    select mo.seller_fulfillment_order_id as o, mp.package_number as n
      from flowmerce.mcf_package mp
      join flowmerce.mcf_order mo on mo.id = mp.mcf_order_id
      join flowmerce.store s on s.id = mp.store_id
     where s.code = p_store and mp.delivered_at is null and mp.tracking_number is not null
       and coalesce(mp.status, '') not like 'CANCELLED%'
       and (mp.checked_at is null
            or (mp.checked_at < now() - interval '3 hours' and coalesce(mp.shipped_at, now()) > now() - interval '120 days'))
     order by mp.checked_at nulls first, mp.shipped_at desc nulls last
     limit greatest(p_limit, 1)) x;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'flowmerce.mcf_ingest(text,jsonb,uuid)', 'flowmerce.mcf_package_update(text,jsonb)', 'flowmerce.mcf_need_detail(text,integer)',
    'flowmerce.mcf_mark_detail(text,jsonb)', 'flowmerce.mcf_need_tracking(text,integer)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- the Amazon login of each store (the same Sellora secrets: SP_* for Ridhi, CPC_* for CPC) and the job, OFF until checked
insert into flowmerce.connection (workspace_id, store_id, provider_code, account_ref, display_name, auth_type, secret_name, can_write, status)
select s.workspace_id, s.id, 'amazon_spapi', case s.code when 'RBP' then 'SP' else 'CPC' end,
       'Amazon SP-API (' || s.code || ')', 'lwa', case s.code when 'RBP' then 'SP_CLIENT_SECRET' else 'CPC_CLIENT_SECRET' end, false, 'active'
  from flowmerce.store s
on conflict (store_id, provider_code, account_ref) do nothing;

insert into flowmerce.sync_job (workspace_id, store_id, connection_id, stream, mode, schedule_cron, repull_days, is_enabled)
select c.workspace_id, c.store_id, c.id, 'amazon.mcf', 'incremental', '*/5 * * * *', 0, false
  from flowmerce.connection c where c.provider_code = 'amazon_spapi'
on conflict (connection_id, stream, mode) do nothing;
