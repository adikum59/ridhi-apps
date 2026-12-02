# R-one backend — roadmap to the end (30 Nov 2026)

One page that says what is done, what is left, in what order, and the one method every piece follows.
Replaces nothing: the 28 Nov plan (E0–E8) and E9 (PLAN-E9-APPS-SCRIPT.md) are the "what"; this is the "how and when".

## 1. The method — every piece, no exceptions

| Stage | What happens | Who says go |
|---|---|---|
| 1 Build | On this PC, branch `backend-local`. Structured code: input checks, time limits, safe fallback, refuse a broken result. | Umesh picks the piece |
| 2 Prove | Tests for every rule (incl. "refuses" and "fails safely"). A dry run on live data, **read only**, compared with today's answer (parity = 0 differences, or every difference explained). | — |
| 3 Switch | Off by default. One setting per piece (`ALERTS_JOB`, `ORDER_LINES`, page `localStorage` switch). Undo = turn it off. | — |
| 4 Test site | Pushed to `dev` → test site. Checked there. | **Umesh's yes** |
| 5 Live | Merged to `main` → live at the 1:17 / 6:47 release. Switched on for 1–2 people, then everyone. Old path kept 2 weeks. | **Umesh's yes** |
| 6 Retire | The old path is removed after 2 quiet weeks. | **Umesh's yes** |

Rules that never bend: nothing touches main, the test site or the live database without Umesh's yes; every ask says why;
any step that costs money states ₹/month first; the server always runs the **live** ERP release's code (`live-site` tag).

## 2. Done

| | Piece | Where |
|---|---|---|
| ✅ | E0 open database functions closed | live |
| ✅ | Sync incident fixes (timer limit 010, audit + alert-lock page fixes, runbook) | live |
| ✅ | Backend foundation: one Node process, health, sign-in door | branch |
| ✅ | Direct database link (all-or-nothing saves), durable queue (pg-boss) | branch, tested on live |
| ✅ | 4 save actions: RFD challan, receive, approve SO, approve vendor order | main (not switched on) |
| ✅ | RFD challan page switch (off) | branch |
| ✅ | Page code on the server (live release), registers cache with change feed | branch |
| ✅ | Order-alerts job (off / dry / write), parity 0 differences | branch |
| ✅ | Order Console lines read `/erp/read/order-lines` (off), 34 KB vs 11 MB | branch |

## 3. Remaining — in order

Each phase ends with a check that must pass before the next starts.

### Phase A · Server live (1–2 days after the droplet's IP + domain)
1. DigitalOcean droplet (BLR1, $18/mo ≈ ₹1,500): Node 24, firewall, a `rone` user, no password logins.
2. Backend as a systemd service (restarts by itself), Caddy for HTTPS on `api.<domain>`, logs kept 14 days.
3. Deploy: push to `backend-local` → tests → test copy on the server; merge to `main` → live copy. Secrets only in the server's environment.
4. Nightly database backup check + droplet snapshot (≈ ₹150/mo extra — ask first).

**Done when:** `https://api.<domain>/health` answers; a crash restarts it; a push deploys it after tests pass.

### Phase B · Order alerts by the server (1 day + 2 weeks watching)
1. `ALERTS_JOB=dry` on the server for 2 days → parity stays 0.
2. With Umesh's yes: `ALERTS_JOB=write`.
3. Page change (test site first): browsers stop building the list (they only read it).

**Done when:** no ERP page writes `pt_orderAlerts`; the stored list = server list every run. Removes the cause of the 30 Nov incident.

### Phase C · Order Console on the server (E2, ~2 days + 2 weeks)
1. Server also works out each row's QC, store/FBA, printing, quantity-change and delete-request columns, the dropdown lists and the tiles — with the page's own functions (`ordQcOf`, `ordFgAt`, `ordVendorShown`, `ordQtyAdj`, `odrPendingOf`).
2. Page switch (off): the book view asks the server instead of downloading 11 MB; for 2 weeks it also compares with its own answer and logs any difference.
3. Then the other slow screens, picked by Umesh/Ravi, the same way.

**Done when:** the Order Console opens with < 500 KB and < 1 s, and the comparison shows 0 differences for 2 weeks.

### Phase D · The remaining 7 save actions (E3/E4, ~1.5–2 weeks)
Order: due-receive → PPC plan → place vendor order → accept printer delivery → QC pass → job-work correction → freeze payout.
Each one: rights checked on the server, number from `next_no`, one transaction (direct database link), repeat-safe, a test
that a failure half-way saves nothing, a page switch (off).

**Done when:** all 11 multi-step saves are single server calls; none can leave half a save.

### Phase E · Rules, jobs, database tidy-up (E5–E7, ~3 weeks)
- Rules package: projection/season, RFD cover, FG stock, vendor holdings, payout rate matcher, printer capacity — on the
  server with golden tests (today's validated numbers).
- Jobs: materialized-view refresh, audit archive, `sync_inbox` slimming, each logged with an alert on failure.
- Database: missing indexes (from `pg_stat_statements`), skip no-change writes, `updated_at` triggers.

### Phase F · Apps Scripts into the backend (E9, 3–4 weeks)
ShopifySkuSales → SkuPictures → CreatorOrders → ShopifyCache → OrderAudits → InvSync → ReplSnap → MailPo (mail service: ask
₹ first) → Mcf last → retire SupaJob + SbMirror. Each: parity with the Apps Script answer (tools/parity.ts) before switching.

### Phase G · Switch every screen, retire the old path (E8, ongoing)
One screen at a time, 2 quiet weeks each; then stop the compat list copy, retire `sync_inbox`/`rt_cache` plumbing and the
Firebase-style lists; sign-in to Supabase Auth last.

## 4. Timeline (one developer, estimates)

| Weeks from now | Phase |
|---|---|
| 0–1 | A server live, B alerts (dry → write) |
| 1–2 | C Order Console |
| 2–4 | D 7 save actions |
| 4–7 | E rules, jobs, database |
| 5–9 | F Apps Scripts (overlaps E) |
| 3–12 | G screen switches (each after its piece is ready) |

**About 35–40% done. Everything: roughly 9–12 weeks.** The one thing blocking progress now: the droplet's IP + domain.

## 5. Risks and how each is held

| Risk | Held by |
|---|---|
| Server and screens disagree after an ERP release | server runs the `live-site` release's code; parity checks |
| A broken result wipes shared data | safety check refuses writes that look wrong (no lines, < 80 %, > 50 % changing) |
| A slow list blocks everything | per-list 60 s limit; failed list read whole next time; sync timer 50 s cap |
| Half-finished saves | one transaction per action; tested by stopping mid-way |
| Something goes wrong live | every piece has an off switch; old path kept 2 weeks; runbook for the sync queue |
| Cost creep | ₹/month stated and a yes before anything that costs |
