-- 22 · Wider rule for linking Amazon MCF orders to Shopify orders (applied as migration flowmerce_22_mcf_order_link_wider).
--
-- 1 Dec: after migration 21, about 1,800 more orders had a Shopify number in a plainer shape: "#1705", "# RBP5966", "#RBP6026", "5008".
-- Rule: optional SHOP- or "Shopify", optional #, optional RBP/CPC, then a number of 3 to 6 digits (not starting with 0) that ends the
-- text or is followed by a non-digit. Ten-digit Amazon marketplace numbers, 18-digit ids, CONSUMER-... and WMT-... do not match
-- and stay unlinked (about 3,900 orders from other channels). Customer names are never read or kept.
-- The function is patched by exact text (stops if the text is not found once); the update links the orders already stored.

do $mig$
declare
  v_def text;
  v_old text := $o$'^(?:SHOP-|Shopify\s*#)\s*(?:RBP|CPC)?\s*([0-9]{1,12})(?:[^0-9]|$)'$o$;
  v_new text := $n$'^\s*(?:SHOP-|Shopify\s*)?#?\s*(?:RBP|CPC)?\s*([1-9][0-9]{2,5})(?:[^0-9]|$)'$n$;
begin
  select pg_get_functiondef('flowmerce.mcf_ingest(text,jsonb,uuid)'::regprocedure) into v_def;
  if v_def like '%#?\s*(?:RBP|CPC)?\s*([1-9]%' then raise notice 'already wider, skipping';
  else
    if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then raise exception 'pattern matched wrong number of times'; end if;
    execute replace(v_def, v_old, v_new);
  end if;
end
$mig$;

update flowmerce.mcf_order mo
   set order_id = so.id
  from flowmerce.shop_order so
 where mo.order_id is null
   and so.store_id = mo.store_id
   and so.order_number = (regexp_match(mo.seller_fulfillment_order_id,
        '^\s*(?:SHOP-|Shopify\s*)?#?\s*(?:RBP|CPC)?\s*([1-9][0-9]{2,5})(?:[^0-9]|$)', 'i'))[1]::bigint;
