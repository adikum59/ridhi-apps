-- =====================================================================================================================
-- SELLORA · MIS FEEDS (Umesh, 30 Nov 2026: "get all the missing data, update the backend")
-- Run AFTER sql/sellora_live.sql. Safe to run again.
--
-- The MIS page's Stock, Customers, Operations and the Amazon/Shopify detail cards. Filled HOURLY by the backend function
-- selloraMisTick (src/mis.ts), separate from the 30-minute live tick so a slow Amazon report never delays live sales.
--
-- One table, one row per brand × kind × day, the figures as JSON — each kind keeps its own shape (documented in mis.ts):
--   kind              day means                       from
--   inventory         the day the snapshot was taken  SP-API FBA Inventory (getInventorySummaries)
--   traffic           the Pacific day it covers       SP-API report GET_SALES_AND_TRAFFIC_REPORT (by child ASIN)
--   returns           the day the returns happened    SP-API report GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA
--   health            the day the snapshot was taken  SP-API report GET_V2_SELLER_PERFORMANCE_REPORT
--   aged              the day the snapshot was taken  SP-API report GET_FBA_INVENTORY_PLANNING_DATA
--   stranded          the day the snapshot was taken  SP-API report GET_STRANDED_INVENTORY_UI_DATA
--   inbound           the day the snapshot was taken  SP-API Fulfillment Inbound (getShipments)
--   bsr               the day the snapshot was taken  SP-API Catalog Items (salesRanks), top ASINs
--   fees              the Pacific day money posted    SP-API Finances (listFinancialEvents): fees and refunds
--   shop_customers    the Pacific day of the orders   Shopify GraphQL: new vs returning customers
--   shop_refunds      the day the snapshot was taken  Shopify: refunds of the last 30 days by product
--   shop_fulfil       the day the snapshot was taken  Shopify: orders waiting to ship, late ones
--   shop_checkouts    the Pacific day                 Shopify: abandoned checkouts
--   shop_sessions     the store's day                 ShopifyQL: sessions and conversion (needs read_reports)
-- No customer names, emails, addresses or order numbers are stored: figures and product names only.
-- =====================================================================================================================
create table if not exists sellora.mis_snapshot (
  brand       text not null references sellora.brands (code),
  kind        text not null,
  day         date not null,
  data        jsonb not null,
  fetched_at  timestamptz not null default now(),
  primary key (brand, kind, day)
);
create index if not exists mis_snapshot_kind_day on sellora.mis_snapshot (kind, day desc);
alter table sellora.mis_snapshot enable row level security;
revoke all on sellora.mis_snapshot from public, anon, authenticated;
grant all on sellora.mis_snapshot to service_role;
comment on table sellora.mis_snapshot is 'MIS feeds (stock, traffic, returns, health, Shopify customers…), one JSON row per brand, kind and day. Filled hourly by selloraMisTick.';

-- ---------------------------------------------------------------------------------------------------------------------
-- THE MIS PAGE'S CALL:  POST /rest/v1/rpc/mis_data  (Content-Profile: sellora)  body {"p_days": 60}
--   → { ok, at, kinds: { kind: { SP|CPC: { 'YYYY-MM-DD': data } } }, runs: { "job:BRAND": { at, ok, error } } }
-- Snapshot kinds (inventory, health, aged, stranded, inbound, bsr, shop_refunds, shop_fulfil) only send their LATEST day;
-- day kinds send every day in the window. Read-only, like page_data.
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function sellora.mis_data(p_days int default 60)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
with w as (select (now() at time zone 'America/Los_Angeles')::date - least(greatest(coalesce(p_days, 60), 1), 400) as since),
snap as (                      -- latest row of each snapshot kind, per brand
  select distinct on (brand, kind) brand, kind, day, data from sellora.mis_snapshot
  where kind in ('inventory', 'health', 'aged', 'stranded', 'inbound', 'bsr', 'shop_refunds', 'shop_fulfil')
  order by brand, kind, day desc
),
daily as (
  select m.brand, m.kind, m.day, m.data from sellora.mis_snapshot m, w
  where m.kind not in ('inventory', 'health', 'aged', 'stranded', 'inbound', 'bsr', 'shop_refunds', 'shop_fulfil') and m.day >= w.since
),
allrows as (select * from snap union all select * from daily),
kinds as (
  select coalesce(jsonb_object_agg(kind, b), '{}'::jsonb) as j from (
    select kind, jsonb_object_agg(brand, d) as b from (
      select kind, brand, jsonb_object_agg(day::text, data) as d from allrows group by kind, brand
    ) x group by kind
  ) y
),
runs as (
  select coalesce(jsonb_object_agg(job || coalesce(':' || brand, ''), jsonb_build_object('at', finished_at, 'ok', ok, 'error', error)), '{}'::jsonb) as j
  from (select distinct on (job, brand) job, brand, finished_at, ok, error from sellora.fetch_runs
         where job like 'mis_%' and started_at > now() - interval '3 days' order by job, brand, started_at desc) r
)
select jsonb_build_object('ok', true, 'at', (select max(fetched_at) from sellora.mis_snapshot),
                          'kinds', (select j from kinds), 'runs', (select j from runs));
$$;
revoke all on function sellora.mis_data(int) from public;
grant execute on function sellora.mis_data(int) to anon, authenticated, service_role;
comment on function sellora.mis_data(int) is 'Everything the MIS page needs beyond page_data: stock, traffic, returns, health, Shopify customers. Read-only.';

notify pgrst, 'reload schema';

select case when exists (select 1 from information_schema.tables where table_schema = 'sellora' and table_name = 'mis_snapshot')
             and (sellora.mis_data(1) ->> 'ok') = 'true'
       then 'PASS — sellora.mis_snapshot ready, mis_data answers.' else 'FAIL' end as result;
