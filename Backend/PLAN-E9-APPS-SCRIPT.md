# E9 · Move the ERP Apps Scripts into the backend

Added 30 Nov 2026 (Umesh) to the 28 Nov plan (E0–E8). Same method as every other step: build it, run old and new side by
side, compare (tools/parity.ts), switch with a setting, keep the old one two weeks, then retire it.

| File | Becomes | Size | Notes |
|---|---|---|---|
| SupaJob.gs | retired | — | the backend writes to Supabase itself |
| SbMirror.gs | retired | — | old double write; retire once nothing calls it |
| ShopifyCache.gs | timed job: both stores' orders into Supabase | 2–3 days | Flowmerce sync already covers part of it |
| Mcf.gs | save action: ship a Shopify order from FBA (MCF), tracking back to Shopify | 4–5 days | money and customers: test with test orders first |
| InvSync.gs | timed job: Amazon inventory, shipments, orders, catalog | 4–5 days | through the Amazon gateway (limits); the FabriCrush Inventory app must read Supabase before this retires |
| ReplSnap.gs | timed job: Replenish snapshot (keep levels, projections, AWD flag) | 3–4 days | shares rules with E5 |
| ShopifySkuSales.gs | timed job: per-SKU Shopify sales and stock | 1–2 days | |
| CreatorOrders.gs | incoming route for Creator Setu gift orders + status reply | 2 days | outsiders get an endpoint, never a database login |
| MailPo.gs | STAYS in Apps Script (Umesh, 14 Dec): no backend mail service, no new cost | none | revisit only with a stated ₹/month and a yes |
| SkuPictures.gs | route: pictures for a SKU | 1 day | |
| OrderAudits.gs | timed checks into a table, alert on failure | 2–3 days | |
| FriBooks.gs | kept for now | later | retires when Sellora reads Supabase directly |

About 3–4 weeks in all. Suggested order: ShopifySkuSales, SkuPictures, CreatorOrders (small, prove the pattern) →
ShopifyCache, OrderAudits → InvSync, ReplSnap → MailPo → Mcf last (highest risk) → retire SupaJob and SbMirror.
