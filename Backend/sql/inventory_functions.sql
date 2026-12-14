-- R-one backend: one more function for the `inventory` schema (inventory_schema.sql). PREPARED, NOT APPLIED (12 Dec 2026).
-- Apply only with Umesh's yes. It adds a function and changes no table.

-- Replace one brand's orders from a date onward, all-or-nothing: InvSync's step "ord" re-reads the last 20 days every run
-- and block-replaces them (a cancelled or changed order must not linger). Refuses an empty list (never wipe a window on
-- the strength of a failed or empty Amazon report) and a row older than the window. Duplicate Order ID + SKU rows keep the
-- last one. p_rows items: { order_id, sku, asin, purchased_at, order_date, units, revenue, status, channel, mcf }.
create or replace function inventory.replace_orders(p_brand text, p_from date, p_rows jsonb) returns integer
language plpgsql security definer set search_path = inventory as $$
declare n integer;
begin
  if p_brand not in ('SP', 'CPC') then raise exception 'unknown brand %', p_brand; end if;
  if p_from is null then raise exception 'the window start is missing'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then raise exception 'refusing to replace orders with an empty list'; end if;
  if exists (select 1 from jsonb_array_elements(p_rows) r where (r->>'order_date')::date < p_from) then
    raise exception 'a row is older than the window start %', p_from;
  end if;
  delete from inventory.orders where brand = p_brand and order_date >= p_from;
  insert into inventory.orders (brand, order_id, sku, asin, purchased_at, order_date, units, revenue, status, channel, mcf, updated_at)
    select distinct on (r->>'order_id', r->>'sku')
           p_brand, r->>'order_id', r->>'sku', r->>'asin', (r->>'purchased_at')::timestamptz, (r->>'order_date')::date,
           coalesce((r->>'units')::integer, 0), coalesce((r->>'revenue')::numeric, 0), r->>'status', r->>'channel',
           coalesce((r->>'mcf')::boolean, false), now()
    from jsonb_array_elements(p_rows) with ordinality as t(r, ord)
    where coalesce(r->>'order_id', '') <> '' and coalesce(r->>'sku', '') <> ''
    order by r->>'order_id', r->>'sku', ord desc;
  get diagnostics n = row_count;
  return n;
end $$;

-- Delete shipment lines that Amazon no longer lists (Delivered, or older than the 5 months kept), all-or-nothing: p_keys is a list of
-- { fba_id, sku }. A key the table does not hold is an error (nothing is deleted), so the answer always equals the list length.
create or replace function inventory.delete_shipments(p_brand text, p_keys jsonb) returns integer
language plpgsql security definer set search_path = inventory as $$
declare n integer; asked integer;
begin
  if p_brand not in ('SP', 'CPC') then raise exception 'unknown brand %', p_brand; end if;
  if jsonb_typeof(p_keys) <> 'array' then raise exception 'p_keys must be a list'; end if;
  asked := jsonb_array_length(p_keys);
  if asked > 5000 then raise exception 'refusing to delete more than 5000 lines at once'; end if;
  delete from inventory.shipments s using jsonb_array_elements(p_keys) k
    where s.brand = p_brand and s.fba_id = k->>'fba_id' and s.sku = k->>'sku';
  get diagnostics n = row_count;
  if n <> asked then raise exception 'asked to delete % lines but % matched; nothing deleted', asked, n; end if;
  return n;
end $$;
revoke all on function inventory.delete_shipments(text, jsonb) from public, anon, authenticated;
grant execute on function inventory.delete_shipments(text, jsonb) to service_role;

revoke all on function inventory.replace_orders(text, date, jsonb) from public, anon, authenticated;
grant execute on function inventory.replace_orders(text, date, jsonb) to service_role;
