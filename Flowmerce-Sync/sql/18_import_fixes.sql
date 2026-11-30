-- 18 · Three fixes in the shared Shopify import (asked for in the Flowmerce Data Request, 30 Nov 2026)
--
--   1. A label is not a parcel in transit: FULFILLED and MARKED_AS_FULFILLED map to 'pending'
--      (they used to fall through to the 'in_transit' default).
--   2. A delivery is final: once fulfillment.delivered_at is set it is never cleared, and the shipment and tracking
--      stay 'delivered' even when Shopify later shows another word (e.g. DHL NOT_DELIVERED).
--   3. tracking.last_scan_at / last_scan_place come from the newest fulfillment_event of the parcel.
--
-- The function is patched by exact text replacement; the migration stops (and rolls back) if any piece is not found
-- exactly once. The data fixes below re-apply the rules to parcels that are already stored.

select set_config('flowmerce.actor', 'migration:flowmerce_18', true);

do $do$
declare v_def text; r record; cnt integer;
begin
  v_def := pg_get_functiondef('flowmerce.ingest_shopify_orders'::regproc);
  -- already applied (applied live on 30 Nov 2026 as migration flowmerce_18): nothing to patch
  if v_def like '%coalesce(fu.delivered_at, excluded.delivered_at)%' then
    raise notice 'flowmerce_18: import already patched, skipping';
    return;
  end if;
  for r in select * from (values
    -- 2a. the parcel keeps its delivery date once it has one
    (1, $q$delivered_at = excluded.delivered_at,$q$,
        $q$delivered_at = coalesce(fu.delivered_at, excluded.delivered_at),$q$),
    -- 2b. a delivered parcel's shipment step stays 'delivered'
    (2, $q$else 'shipped' end;$q$,
        $q$else 'shipped' end;
      if v_step <> 'cancelled' and exists (select 1 from flowmerce.fulfillment x where x.id = fid and x.delivered_at is not null) then
        v_step := 'delivered';
      end if;$q$),
    -- 2c. ... and so does its tracking status
    (3, $q$v_status := coalesce(v_status, case when v_step = 'cancelled' then 'expired' else 'in_transit' end);$q$,
        $q$v_status := coalesce(v_status, case when v_step = 'cancelled' then 'expired' else 'in_transit' end);
      if v_step = 'delivered' then v_status := 'delivered'; end if;$q$),
    -- 2d. tracking keeps its first delivery time
    (4, $q$delivered_at = case when t.source = 'shopify' then excluded.delivered_at else t.delivered_at end,$q$,
        $q$delivered_at = case when t.source = 'shopify' then coalesce(t.delivered_at, excluded.delivered_at) else t.delivered_at end,$q$),
    -- 3. last scan from the newest event
    (5, $q$n_track := n_track + 1;$q$,
        $q$n_track := n_track + 1;
        update flowmerce.tracking tk set last_scan_at = ev.happened_at, last_scan_place = ev.place
          from (select e2.happened_at, nullif(concat_ws(', ', nullif(e2.city, ''), nullif(e2.province, '')), '') as place
                  from flowmerce.fulfillment_event e2 where e2.fulfillment_id = fid
                 order by e2.happened_at desc, e2.id desc limit 1) ev
         where tk.shipment_id = shid
           and (tk.last_scan_at is distinct from ev.happened_at or tk.last_scan_place is distinct from ev.place);$q$)
  ) as t(pn, old_text, new_text) loop
    cnt := (length(v_def) - length(replace(v_def, r.old_text, ''))) / length(r.old_text);
    if cnt <> 1 then raise exception 'patch % matched % times, expected once', r.pn, cnt; end if;
    v_def := replace(v_def, r.old_text, r.new_text);
  end loop;
  execute v_def;
end $do$;

-- 1. the two label-only words
insert into flowmerce.status_map (workspace_id, carrier_code, raw_status, our_status, is_delivery_proof, note, source)
select null, '_any', w.word, 'pending', false, 'label made, not a carrier scan', 'shopify'
  from (values ('FULFILLED'), ('MARKED_AS_FULFILLED')) w(word)
 where not exists (select 1 from flowmerce.status_map m
                    where m.source = 'shopify' and m.carrier_code = '_any' and upper(m.raw_status::text) = w.word);

-- 2. parcels already stored: a set delivery date wins over a later word
update flowmerce.tracking t set status = 'delivered', delivered_at = coalesce(t.delivered_at, f.delivered_at)
  from flowmerce.shipment s join flowmerce.fulfillment f on f.id = s.fulfillment_id
 where t.shipment_id = s.id and f.delivered_at is not null and t.source = 'shopify'
   and t.status in ('pending', 'info_received', 'in_transit', 'out_for_delivery', 'exception');

update flowmerce.shipment s set step = 'delivered'
  from flowmerce.fulfillment f
 where f.id = s.fulfillment_id and f.delivered_at is not null and s.step not in ('delivered', 'cancelled');

-- 1 (again). open parcels that only have a label are 'pending', not moving
update flowmerce.tracking set status = 'pending'
 where source = 'shopify' and status = 'in_transit' and delivered_at is null
   and upper(raw_status) in ('FULFILLED', 'MARKED_AS_FULFILLED');

-- 3. last scan for parcels already stored
update flowmerce.tracking t set last_scan_at = ev.happened_at, last_scan_place = ev.place
  from flowmerce.shipment s
  join lateral (select e.happened_at, nullif(concat_ws(', ', nullif(e.city, ''), nullif(e.province, '')), '') as place
                  from flowmerce.fulfillment_event e where e.fulfillment_id = s.fulfillment_id
                 order by e.happened_at desc, e.id desc limit 1) ev on true
 where t.shipment_id = s.id
   and (t.last_scan_at is distinct from ev.happened_at or t.last_scan_place is distinct from ev.place);
