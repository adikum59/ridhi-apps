# InvSync port: decisions and plan (12 Dec 2026)

Why this is next: the replenishment snapshot, the order audits, the SKU pictures and inventory age all need the inventory
data, and that data exists only in the Firebase project `fabricrush-inventory` (written by `Pricing-API/InvSync.gs`).
Checked 12 Dec (read-only): ERP data holds only the `price-research-48ff3` copy (695 documents, 40 MB); none of the inventory
data is there. Bridging the old Google Sheets instead would be work thrown away, because InvSync already replaced those workbooks.

## Decisions (taken by Claude on Umesh's "take the best decision", 12 Dec)
1. **Where the data lives:** new schema `inventory` in the existing ERP project. No new project, no new cost (a second Supabase
   project, about ₹900 a month, stays unapproved). Layout: `Backend/sql/inventory_schema.sql` (prepared, NOT applied).
2. **Real tables, not documents.** orders, shipments, catalog, catalog_edits as typed tables with keys and indexes; the wide
   inventory snapshot as one jsonb row per SKU (its columns follow Amazon's reports). This replaces the 700 KB chunk documents
   and their index documents, which is why every reader had to download and join whole sets.
3. **Efficient writes:** upsert only rows that differ; the last 20 days of orders are re-read each run, history is loaded once;
   the stock snapshot is replaced all-or-nothing by `inventory.set_stock` and an empty set is refused.
4. **One FBA inventory step** feeds the snapshot job, inventory age and the planning view (they read the stored copy; no second
   Amazon call). Every Amazon call goes through the gateway (limits shared with Apps Script, half each while both run).
5. **Safe switch-over:** the backend job runs in `dry` beside Apps Script (compares with what Firestore holds), then `write`
   with Umesh's yes. Apps Script InvSync keeps running until the numbers match for two weeks. The Inventory app keeps reading
   `fabricrush-inventory` until it is pointed at the backend; that app change is a separate, later step.

## Build order (each step: code + tests with fakes, switch off by default, then Umesh's yes for anything live)
1. Apply `inventory_schema.sql` (needs Umesh's yes: it creates tables in the live ERP project).
2. Table access layer: upsert orders / shipments / catalog, `set_stock`, readers that give the shapes `repl-snap`,
   `order-audits` and `imgsku` already expect (`BrandInputs`, `OrdersSource`, `CatalogSource`).
3. InvSync steps as jobs, smallest first: `cat` (catalogue), `ship` (shipments), `ord` (last 20 days), `hist` (history, once),
   `inv` (FBA + AWD stock, sales buckets, receipts, Air/Sea plan).
4. Wire `repl-snap` to the new inputs; then `order-audits` and the pictures routes to the new sources.
5. Dry runs, compare, then `write`; then the Apps Script changes in `APPS-SCRIPT-CHANGES.md`.

## Built 12 Dec (all OFF by default; tests with fakes only, nothing live)
- `src/lib/inventory-store.ts` (+ `sql/inventory_functions.sql` replace_orders, NOT applied) — the one access layer.
- Jobs: `inv-orders` (ord, hist; INV_ORDERS_JOB), `inv-shipments` (INV_SHIPMENTS_JOB), `inv-catalog` (INV_CATALOG_JOB),
  `inv-stock` (INV_STOCK_JOB); each off | dry | write. Wired in `standalone.ts` with their own timers (orders 6 h, shipments 3 h,
  stock 3 h, catalogue every 24 h: not a cron, so a local run starts it too); `hist` has no timer (start by hand).
- Readers `src/jobs/inventory-inputs.ts` for repl-snap, order-audits, sku-pictures (wired 14 Dec, see below; they have nothing to read until the tables are filled).
- Settings live in meta key `inv-settings` (air / sea / awd / cutoff, + safety / growth); first-seen dates in `inv-shipseen-<brand>`.
- 14 Dec: `delete_shipments` (SQL in inventory_functions.sql, NOT applied) + `store.deleteShipments`: inv-shipments in write mode now
  deletes lines Amazon no longer lists (refused if > 20 lines and > 60% of the store).
- 14 Dec: `src/jobs/inventory-caches.ts` gives order-audits its 'daily' and 'weekly' caches from the orders table (checked against the
  real Nightly.gs); not built: SHOP, weekly.check, dailyAsin, ads, sessions caches. Wired into order-audits on 14 Dec (see below).
- 14 Dec: `src/routes/inventory-age.ts` (InventoryAge.gs: ?age=create / ?age=poll), registered in standalone.ts; answers "belongs to
  apps-script" until owner:inventory-age = backend.
- 14 Dec WIRED in `standalone.ts` through `src/jobs/inventory-wiring.ts` (all OFF by default, tests with fakes only, nothing run live):
  - job `repl-snap`, `REPL_SNAP_JOB` = off | dry | write (any other word = off); inputs `storeSnapshotInputs(store)`; timer `every 3 hours`
    (InvSync ended each scheduled inventory run, at 0, 3 … 21 India time, with `repl`). `write` uses the one writer (doc-sink) limited to
    the six snapshot collections, plus the engine-inbox mirror for replshop/replshoprows that SbMirror.gs gave them; `dry` gets no writer.
  - job `order-audits`, `ORDER_AUDITS_JOB` = off | dry | write; sources `storeAuditSources(store)` (orders + the `daily`/`weekly` caches);
    writer limited to `orderAudits`; `dry` gets a writer that refuses. NO timer: OrderAudits.gs only ever ran by hand, so none was invented.
    It runs only when a task is queued by hand (or when Umesh asks for a timer: the job's own header assumed one).
  - routes `imgsku`, `piclinks` registered beside the age routes, catalogue rows from `storeCatalogSource(store)`. Both are wrapped so that
    until `owner:catalog` is exactly `backend` in backend.controls they answer ok:false `Not fetched: "catalog" belongs to apps-script, not
    this backend.` BEFORE reading the catalogue or fetching a page (an unreadable switch counts as apps-script). Before this wrapper
    imgsku was refused only by the Amazon gateway (per catalogue call, so the answer said "all N call(s) failed", not the owner), and
    piclinks was not refused at all (it makes no Amazon call, only fetches share pages). `catalog` is also the dataset other
    jobs may use: setting `owner:catalog` = backend is one switch for all of them.
  - A test server (TIMERS=off) registers neither job and adds no timer; the routes exist (refused) on every server.

## Still needs a person
- Umesh's yes to apply the SQL (live ERP project) and to each `write`.
- The Amazon logins already live in the backend's settings for both brands; AWD and the Orders reports must be allowed for them
  (InvSync already uses them from Apps Script).
