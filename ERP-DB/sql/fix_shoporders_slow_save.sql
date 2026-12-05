-- =====================================================================================================================
-- FIX: Shopify Orders saves took ~41 seconds and held up everybody's saves (Umesh, 5 Dec 2026)
--
-- What happened: every save on the Shop screen writes the Firestore document audit/shoporders (~550 KB, ~1,500 orders).
-- core.syf_doc rebuilt EVERY order of it into sales.shopify_order_notes on EVERY save, and for each order looked up the
-- Shopify order with core.fb_u(shop_order_id) = core.fb_u(...), which reads all ~5,000 Shopify orders each time
-- (~12 ms x ~1,500 = ~18.5 s; an index cannot help: Postgres expands fb_u inline and no longer matches it), plus
-- ~1,500 row rewrites. While that ran it held the single save slot (advisory lock 7426001), so other people's
-- saves queued for 5-35 s. It grew worse every day because the document only grows.
--
-- The fix, inside core.syf_doc for audit/shoporders only:
--   1. The order number -> Shopify order map is built ONCE per save (one pass over sales.shopify_orders), not once
--      per order. Same answer as before: the lowest id among Shopify orders with the same normalised number.
--   2. A shop-order note is rebuilt only when its content changed, it was marked gone, or its Shopify order link
--      changed. Unchanged orders are only kept on the "still there" list, exactly as before.
--   Everything else in the function is unchanged.
--
-- Applied to the live ERP project (xkpktnsdmpkwaingvdbd) on 5 Dec 2026, ~4:20 pm IST.
-- IMPORTANT: sync_engine.sql and MAIN_SETUP_3.sql still hold the OLD core.syf_doc. Running either of them again brings the
-- 41-second save back: run THIS file right after them (until they are updated the same way).
-- Undo: run core.syf_doc from sync_engine.sql.
-- =====================================================================================================================

CREATE OR REPLACE FUNCTION core.syf_doc(coll text, id text, x jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'core', 'public'
AS $function$
declare base text := 'fs/' || coll || '/' || id; keep text[] := '{}'; c record; lk text; tb text; meta jsonb;
        cur_fb jsonb; cur_link bigint; has_row boolean; is_gone boolean; link bigint; links jsonb;
begin
  perform set_config('core.loading', 'on', true);
  if coll in ('repl_india', 'replshoprows') then
    tb := case coll when 'repl_india' then 'planning.india_stock' else 'planning.amazon_stock' end;
    for c in select * from core.syf_ents(x -> 'r') z where jsonb_typeof(z.e) = 'object' loop
      lk := base || '/r/' || c.k; keep := keep || lk;
      meta := jsonb_build_object('doc_id', id, 'row_no', case when c.k ~ '^\d{1,9}$' then c.k::int end);
      perform core.syf_put(tb, (case coll when 'repl_india' then core.syf_india_stock(c.e, lk, meta, c.e)
                                 else core.syf_amazon_stock(c.e, lk, jsonb_build_object('brand', split_part(id, '_', 1)) || meta, c.e) end) || core.syp_sku(c.e ->> 'sku'));
    end loop;
    perform core.sy_gone_under(tb, base || '/r/', keep);
    if x is not null and x - 'r' <> '{}'::jsonb then perform core.syf_setting('planning.' || coll || '_' || id, x - 'r', 'Firestore ' || coll || '/' || id || ' without its rows', base); end if;
  elsif coll in ('replshop', 'stock') then
    tb := case coll when 'replshop' then 'planning.amazon_fulfillable' else 'planning.stock_snapshot' end;
    for c in select * from core.syf_ents(x -> (case coll when 'replshop' then 'ful' else 'm' end)) loop
      lk := base || case coll when 'replshop' then '/ful/' else '/m/' end || c.k; keep := keep || lk;
      perform core.syf_put(tb, jsonb_build_object('legacy_key', lk, 'firebase', c.e, 'brand', id, 'sku', c.k, 'qty', case when jsonb_typeof(c.e) = 'number' then c.e end) || core.syp_sku(c.k));
    end loop;
    perform core.sy_gone_under(tb, base || '/', keep);
    if x is not null then perform core.syf_setting(case coll when 'replshop' then 'planning.amazon_fulfillable_' else 'planning.stock_snapshot_' end || id,
      x - (case coll when 'replshop' then 'ful' else 'm' end),
      'Firestore ' || coll || '/' || id || ' without its ' || case coll when 'replshop' then 'ful map (the map is planning.amazon_fulfillable)' else 'm map (the map is planning.stock_snapshot)' end, base); end if;
  elsif coll = 'audit' and id in ('shoporders', 'skumeta') then
    tb := case id when 'shoporders' then 'sales.shopify_order_notes' else 'sales.sku_amazon_meta' end;
    if id = 'shoporders' then      -- 5 Dec: normalised order number -> lowest Shopify order id, built once per save
      select coalesce(jsonb_object_agg(k, oid), '{}'::jsonb) into links
        from (select core.fb_u(so.shop_order_id) k, min(so.id) oid from sales.shopify_orders so group by 1) z;
    end if;
    for c in select * from core.syf_ents(x -> 'm') loop
      lk := base || '/m/' || c.k; keep := keep || lk;
      if id = 'shoporders' then
        -- 5 Dec: skip an order whose note is already exactly this (the slow part was rebuilding all ~1,500 every save)
        select true, n.firebase, n.shopify_order_id into has_row, cur_fb, cur_link
          from sales.shopify_order_notes n where n.legacy_key = lk;
        is_gone := exists (select 1 from core.sync_gone g where g.tbl = tb and g.legacy_key = lk);
        link := (links ->> core.fb_u(c.k))::bigint;
        if coalesce(has_row, false) and not is_gone and cur_fb is not distinct from c.e and cur_link is not distinct from link then
          has_row := null; cur_fb := null; cur_link := null;
          continue;
        end if;
        has_row := null; cur_fb := null; cur_link := null;
        perform core.syf_put(tb, core.syf_shop_notes(case when jsonb_typeof(c.e) = 'object' then c.e else jsonb_build_object('value', c.e) end, lk, jsonb_build_object('shop_order_id', c.k), c.e)
          || jsonb_build_object('shopify_order_id', link));
      else
        perform core.syf_put(tb, core.syf_sku_meta(case when jsonb_typeof(c.e) = 'object' then c.e else jsonb_build_object('value', c.e) end, lk, jsonb_build_object('sku', c.k), c.e) || core.syp_sku(c.k));
      end if;
    end loop;
    perform core.sy_gone_under(tb, base || '/m/', keep);
    if x is not null then perform core.syf_setting(case id when 'shoporders' then 'sellora.shoporders_meta' else 'sellora.skumeta_meta' end, x - 'm',
      'Firestore audit/' || id || ' without its m map', base); end if;
  elsif coll = 'b2bimg' then
    if id = '_index' then perform core.syf_setting('sellora.b2bimg_index', x, 'Firestore b2bimg/_index exactly as it is', base);
    elsif x is null then insert into core.sync_gone (tbl, legacy_key) values ('sales.b2b_images', base) on conflict do nothing;
    else perform core.syf_put('sales.b2b_images', core.syf_b2b_images(x, base, jsonb_build_object('doc_id', id), x) || core.syp_sku(x ->> 'sku')); end if;
  end if;
end $function$;
