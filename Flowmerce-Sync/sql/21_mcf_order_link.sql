-- 21 · Link Amazon MCF orders to their Shopify order for every id format Amazon really uses.
--
-- Found 1 Dec: migration 19 only matched ids like SHOP-9580. Real ids are SHOP-RBP9580, SHOP-RBP10040,
-- "Shopify #3564 13005325041823" and "Shopify # RBP6134 8773483135137". The number is matched to
-- shop_order.order_number in the same store. Orders from other channels (CONSUMER-..., WMT-..., 18-digit ids) stay unlinked.
-- The function is patched by exact text (it stops if the text is not found once); the file skips itself when already applied.

do $mig$
declare
  v_def text; v_new text;
  v_old1 text := 'v_oid uuid; v_order uuid;';
  v_new1 text := 'v_m text[]; v_oid uuid; v_order uuid;';
  v_old2 text := $o$    if (r ->> 'seller_fulfillment_order_id') ~ '^SHOP-[0-9]{1,12}$' then
      v_num := substr(r ->> 'seller_fulfillment_order_id', 6)::bigint;
      select so.id into v_order from flowmerce.shop_order so where so.store_id = st and so.order_number = v_num limit 1;
    end if;$o$;
  v_new2 text := $n$    v_m := regexp_match(r ->> 'seller_fulfillment_order_id', '^(?:SHOP-|Shopify\s*#)\s*(?:RBP|CPC)?\s*([0-9]{1,12})(?:[^0-9]|$)', 'i');
    if v_m is not null then
      v_num := v_m[1]::bigint;
      select so.id into v_order from flowmerce.shop_order so where so.store_id = st and so.order_number = v_num limit 1;
    end if;$n$;
begin
  select pg_get_functiondef('flowmerce.mcf_ingest(text,jsonb,uuid)'::regprocedure) into v_def;
  if v_def like '%v_m := regexp_match%' then raise notice 'mcf_ingest already patched, skipping the function';
  else
    if (length(v_def) - length(replace(v_def, v_old1, ''))) / length(v_old1) <> 1 then raise exception 'declare line matched wrong number of times'; end if;
    if (length(v_def) - length(replace(v_def, v_old2, ''))) / length(v_old2) <> 1 then raise exception 'link block matched wrong number of times'; end if;
    v_new := replace(replace(v_def, v_old1, v_new1), v_old2, v_new2);
    execute v_new;
  end if;
end
$mig$;

-- Link the orders already stored.
update flowmerce.mcf_order mo
   set order_id = so.id
  from flowmerce.shop_order so
 where mo.order_id is null
   and so.store_id = mo.store_id
   and so.order_number = (regexp_match(mo.seller_fulfillment_order_id,
        '^(?:SHOP-|Shopify\s*#)\s*(?:RBP|CPC)?\s*([0-9]{1,12})(?:[^0-9]|$)', 'i'))[1]::bigint;
