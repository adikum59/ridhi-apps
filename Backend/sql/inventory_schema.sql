-- R-one backend: the inventory data InvSync.gs keeps today in the Firebase project `fabricrush-inventory`
-- (inv / ship / cat / ord chunks, catedit, meta), as real tables in ERP data (Supabase). PREPARED, NOT APPLIED (12 Dec 2026).
-- Apply only with Umesh's yes, in the SQL editor, then add "inventory" under Project Settings → Data API → Exposed schemas.
-- No new cost: same project, same compute. Size estimate: orders since 2025-01-01 are the biggest set (a few hundred
-- thousand rows at most, about 100 bytes of real data each); everything else is small.
-- Only the backend's secret key reads and writes here: RLS is on with no policies (as in backend_core.sql).
-- Nothing in this file touches an existing table.

create schema if not exists inventory;

-- One row per order line: Amazon's Order ID + SKU. InvSync re-fetches the last 20 days every run and replaces them
-- (the old step "ord"); history is loaded once (the old step "hist"). An upsert changes a row only when it differs.
create table if not exists inventory.orders (
  brand         text        not null check (brand in ('SP', 'CPC')),
  order_id      text        not null,
  sku           text        not null,
  asin          text,
  purchased_at  timestamptz,                    -- "Purchase Date/Time"
  order_date    date        not null,           -- "Date": the Los Angeles day, as InvSync cuts it (INV.pt)
  units         integer     not null default 0,
  revenue       numeric(14,2) not null default 0,
  status        text,
  channel       text,                           -- "Sales Channel"
  mcf           boolean     not null default false,
  updated_at    timestamptz not null default now(),
  primary key (brand, order_id, sku)
);
create index if not exists orders_brand_date on inventory.orders (brand, order_date);
create index if not exists orders_brand_sku  on inventory.orders (brand, sku);

-- One row per shipment line: inbound FBA shipments (classic) and AWD STAR-* shipments.
create table if not exists inventory.shipments (
  brand           text not null check (brand in ('SP', 'CPC')),
  fba_id          text not null,
  sku             text not null,
  ship_date       timestamptz,
  eta             timestamptz,
  selling_month   text,
  qty             integer not null default 0,
  mode            text,                          -- Air / Sea / AWD
  status          text,
  transit_days    integer,
  shipment_name   text,
  date_from       text,                          -- where the date came from (name / created / first seen)
  first_seen_at   timestamptz not null default now(),   -- "meta/shipseen_<B>": a shipment with no date takes the day it was first seen
  updated_at      timestamptz not null default now(),
  primary key (brand, fba_id, sku)
);
create index if not exists shipments_brand_status on inventory.shipments (brand, status);

-- The catalogue: one row per SKU. A value held here always wins over Amazon's (InvSync change 1 of 24 Oct).
create table if not exists inventory.catalog (
  brand         text not null check (brand in ('SP', 'CPC')),
  sku           text not null,
  asin          text,
  fnsku         text,
  parent_asin   text,
  title         text,
  brand_name    text,
  image_url     text,
  color         text,
  size          text,
  sub_category  text,
  listing_type  text,
  parent_title  text,
  first_seen_at timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (brand, sku)
);
create index if not exists catalog_brand_asin on inventory.catalog (brand, asin);

-- Hand edits made in the Inventory app, applied on top of the catalogue (old doc catedit/<B>).
create table if not exists inventory.catalog_edits (
  brand      text not null check (brand in ('SP', 'CPC')),
  sku        text not null,
  field      text not null,
  value      text,
  edited_by  text,
  edited_at  timestamptz not null default now(),
  primary key (brand, sku, field)
);

-- The inventory snapshot (FBA + AWD stock, sales buckets, monthly receipts, Air/Sea plan): the columns are many and
-- change with Amazon's reports, so each SKU's row is kept as named columns in jsonb, one row per SKU, replaced as a
-- set (see inventory.set_stock below). `snapshot_at` is when the set was built.
create table if not exists inventory.stock (
  brand        text not null check (brand in ('SP', 'CPC')),
  sku          text not null,
  data         jsonb not null,
  snapshot_at  timestamptz not null,
  primary key (brand, sku)
);

-- Settings, status of the last runs, and the job in progress (old docs meta/settings, meta/status, work/job).
create table if not exists inventory.meta (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);

-- Replace a brand's stock snapshot all-or-nothing: the screens never see half of a set, and a smaller set removes the
-- rows it no longer has. Refuses an empty set (never "a page of zeros", InvSync change 3).
create or replace function inventory.set_stock(p_brand text, p_rows jsonb, p_at timestamptz) returns integer
language plpgsql security definer set search_path = inventory as $$
declare n integer;
begin
  if p_brand not in ('SP', 'CPC') then raise exception 'unknown brand %', p_brand; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then raise exception 'refusing an empty stock set'; end if;
  delete from inventory.stock where brand = p_brand;
  insert into inventory.stock (brand, sku, data, snapshot_at)
    select p_brand, r->>'SKU', r, p_at from jsonb_array_elements(p_rows) r where coalesce(r->>'SKU', '') <> ''
    on conflict (brand, sku) do update set data = excluded.data, snapshot_at = excluded.snapshot_at;
  get diagnostics n = row_count;
  return n;
end $$;

alter table inventory.orders        enable row level security;
alter table inventory.shipments     enable row level security;
alter table inventory.catalog       enable row level security;
alter table inventory.catalog_edits enable row level security;
alter table inventory.stock         enable row level security;
alter table inventory.meta          enable row level security;

revoke all on schema inventory from anon, authenticated;
grant usage on schema inventory to service_role;
grant all on all tables in schema inventory to service_role;
grant execute on function inventory.set_stock(text, jsonb, timestamptz) to service_role;
