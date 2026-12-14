# Apps Script → backend: what changes in Apps Script (E9)

Written 12 Dec 2026. Apps Script is deployed only from the office PC, by Umesh. Nothing here is deployed.
Every backend job below is OFF by default (`off | dry | write`). Order for each: dry → compare → Umesh's yes for write →
switch the Apps Script piece off → keep it 2 weeks → delete.

| Apps Script piece | Backend job / route (built, tested, off) | Change to make in Apps Script (office PC) | Before that |
|---|---|---|---|
| ShopifyCache.gs | job `shopify-cache`, `SHOPIFY_CACHE_JOB` | Run `shopCacheRemove()` (removes the 5-minute trigger) once `write` is on and dry showed 0 "content differs" | Four Shopify settings on the server; screens must read the ERP-data copy of `shopify_cache` |
| ShopifySkuSales.gs / `shopSku` phase in Nightly.gs | job `shopify-sku-sales`, `SHOPIFY_SKU_JOB` | Switch off the nightly `shopSku` phase | New `core.fs_can` rule for `shop_sku_cache`; point Replenish `shopify-stock.js` reads (`?cache=shopSku`) at it |
| ReplSnap.gs (`repl` step of InvSync) | job `repl-snap`, `REPL_SNAP_JOB` | Remove `repl` from `invStepsFor_` in InvSync.gs | Inputs now come from the inventory tables (wired 14 Dec, every 3 hours, off by default); they are empty until the inv-* jobs have filled them. Both writers write the same documents, so switch at one chosen moment |
| InvSync.gs (inventory, shipments, orders, catalog) | NOT built yet | Retire last, after the Inventory app reads Supabase | Next piece to build |
| SkuPictures.gs (`imgsku`, `piclinks`) | routes in `src/routes/sku-pictures.ts` | Delete `skuImages_` / `pictureLinks_` and their routes from Code.gs after 2 quiet weeks | Routes are registered (14 Dec) with catalogue rows from the inventory tables, and answer "belongs to apps-script" until `owner:catalog` = backend (Umesh's yes); the catalogue table must be filled (inv-catalog); run `tools/parity.ts` |
| OrderAudits.gs | job `order-audits`, `ORDER_AUDITS_JOB` | None (it only ran by hand); drop the editor functions after 2 weeks | Wired 14 Dec (off by default) with orders rows and `daily`/`weekly` caches built from the orders table; no timer (Apps Script had none), so it runs only as a hand-queued task. Needs the orders table filled; `core.fs_can` rule for `orderAudits` if a page reads it |
| Mcf.gs / McfTrack.gs | NOT built (money, customers; last) | Later | Test orders first |
| MailPo.gs | STAYS in Apps Script (Umesh, 14 Dec) | Not planned | Decision: no backend mail service for now, so no new monthly cost. Revisit only with a stated ₹/month and a yes |
| CreatorOrders.gs | NOT touched (owner's order) | None | — |
| SbMirror.gs, SupaJob.gs | retire last | Delete once nothing calls them | After all pieces above are live |
| FriBooks.gs | kept | None for now | Retires when Sellora reads Supabase directly |

## Still open, not Apps Script
- ONE document writer now (`src/lib/doc-sink.ts`); the Shopify and snapshot jobs use it (12 Dec).
- Wired in `standalone.ts`, off unless the switch is `dry` or `write`: `shopify-cache` (`SHOPIFY_CACHE_JOB`, every 5 minutes) and
  `shopify-sku-sales` (`SHOPIFY_SKU_JOB`, 02:30 India time; the cron form runs on QUEUE=durable only). They run in the
  backend's own process on the Droplet: no Cloud Scheduler cost. A test server (TIMERS=off) never runs them.
- Wired 14 Dec in `standalone.ts` (`src/jobs/inventory-wiring.ts`), off unless the switch is `dry` or `write`: `repl-snap`
  (`REPL_SNAP_JOB`, every 3 hours) and `order-audits` (`ORDER_AUDITS_JOB`, no timer). Their data now comes from the inventory
  tables, which are EMPTY until the SQL is applied and the inv-* jobs have run: until then a dry run reports "no inventory stored" /
  an empty orders tab, never a clean result. `imgsku`/`piclinks` are registered and refused ("belongs to apps-script") until
  `owner:catalog` = backend.
- Still NOT built for order-audits: the SHOP, weekly.check, dailyAsin, ads and sessions parts of the nightly caches (the caches say which parts they omit).
- Timers on Cloud Scheduler (the Google version) would cost about ₹9 a month each beyond three free: not added.
- Firestore rules (`shopbkt`, `bsrweeks`) deploy from the office PC.
