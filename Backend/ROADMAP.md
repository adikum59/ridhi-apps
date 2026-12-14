# R-one backend — roadmap (3 Dec 2026)

One page: what is live, what is left, in what order, and what could go wrong.
The "what" is the E0–E8 plan (workflow-map). Apps Script jobs (E9) are handled by Umesh separately and are not in this plan.
The rule for switching a screen on for staff is in `SWITCH-ON.md`.

## 1. Where things stand now

| Piece | State |
|---|---|
| Server | **Live** at `https://erp.ridhiblockprint.info` since 2 Dec. DigitalOcean droplet 143.244.134.189, Docker container `rone-backend` in `/opt/rone`, behind edge-nginx. |
| Deploy | Only from `main`, by the GitHub Actions workflow. Waits for approval (environment `rone-production`); a failed deploy rolls back by itself. |
| Branches | `main` = live site + what the server runs. `dev` = test site. `backend-local` = newest work. |
| E0 — ~370 database functions closed to browsers | **Done, live** (ERP-DB changes 008/009). |
| Sync incident fixes (010/011) | Done, live. |
| Order Console fast read (~41 KB instead of ~11 MB) | On the server (`ORDER_LINES=on`). Tried on test site: compare "the same". Not on for staff. |
| 4 save actions: RFD challan, receive, approve SO, approve vendor order | On the server, page switches off. |
| Due receive | On the server, real test passed 2 Dec. |
| 6 more save actions (PPC plan, place vendor order, accept printer delivery, QC pass, job-work correction, freeze payout) | Built + tested, on `dev` only — not on any server yet. |
| Access rules + 6 business rules | Built + tested, not on any server yet. |
| Order alerts job | Built, **off**. 0 differences vs live. |
| Review fixes (repeat-safe ids from the request, compare-and-set approvals, RFD challan create-only, timeouts) | In progress today. |
| Security fixes (signed-in role per transaction, ERP-only CORS, short errors with a reference, speed limits, Google key refresh, one admin source) | In progress today. |
| Database change closing ~26 open views | Being written. |
| Health/alerts and builds | Being improved. |

## 2. The method — every piece

| Step | What happens | Who says go |
|---|---|---|
| 1 Build | On `backend-local`. Input checks, time limits, safe fallback, refuse a broken result. Tests for every rule. | Umesh picks the piece |
| 2 Test server | **As soon as it is built**, pushed to `dev` and tried on the test server + test site with throwaway data (deleted after). | **Umesh's yes** |
| 3 Compare | Read-only compare with today's answer: 0 differences, or every difference explained. | — |
| 4 Live | Merged to `main` → deploy with approval. Page switch stays off. | **Umesh's yes** |
| 5 Switch on | Only when the screen passes `SWITCH-ON.md`. 1–2 people, then everyone. Old path kept 2 weeks. | **Umesh's yes** |
| 6 Retire | Old browser path removed after 2 quiet weeks. | **Umesh's yes** |

Rules that never bend: nothing touches `main`, the test site or the live database without Umesh's yes; every ask says why;
any step that costs money states ₹/month first and waits for a yes.

## 3. Phases — in order

Change from the old plan: we no longer "build everything, then connect in one go". The test server comes first, and each
piece is connected to it the moment it is built, so problems show up one at a time.

| # | Phase | Status |
|---|---|---|
| A | Server live on the droplet, deploy with approval + roll-back | **Done** |
| E0 | Close database functions to browsers | **Done** |
| B | Review + security fixes (list in section 1); database change for ~26 open views; better health/alerts and builds | **In progress** |
| C | **Test server**: a second backend on the same droplet, deploying from `dev`. ₹0 extra; one sudo step. | **Next** — needs Umesh's yes |
| D | Connect what is already built to the test server, one at a time: the 6 newer save actions, access rules, business rules. Each tried on the test site with throwaway data, rights names checked. | Waiting for C |
| E | Order alerts: `ALERTS_JOB=dry` on the server for a day (parity 0), then `write` with a yes; browsers stop rebuilding the list. | Waiting — needs yes |
| F | Faster screens: the Order Console method on the next 3–4 slow screens (Umesh/Ravi name them). Each one goes to the test server as soon as it is built. | Waiting — screens not named |
| G | Rules, jobs, database tidy-up (E5–E7): view refresh, audit archive, `sync_inbox` slimming, missing indexes, skip no-change writes. Each to the test server as built. | Later |
| H | Switch on for staff, one screen at a time through `main` (E8). Order Console first. Each must pass `SWITCH-ON.md`. | Waiting — Umesh's plan |
| I | Retire old paths: browser alert rebuilds, Firebase-style lists, old sync plumbing; sign-in to Supabase Auth last. | Last |

## 4. Risks and open questions

| Item | What it means | What is needed |
|---|---|---|
| shopbkt rule mismatch | Database rules gave Shopify access to `shopbkt`; `firestore.rules` did not. **12 Dec: Umesh chose to add it.** Added to `firestore.rules` and the Access screen; the access model and tests now treat both the same. | Deploy `firestore.rules` from the office PC (with the `bsrweeks` change). |
| creatorOrders has no `core.fs_can` rule | The ERP lists it empty. | Decide whether to add a rule. |
| bsrweeks delete | Rules say "no delete", another line lets BSR users delete. | Decide whether delete is blocked. |
| Rights names (e.g. `vlogAccept`) | Some names were read from the page; if one is wrong the server refuses (safe, but blocks staff). | Check on the test server (phase D). |
| Backups not restore-tested | We have backups but have never restored one. | One restore drill to a throwaway copy. |
| No load test | The 2 GB droplet + Supabase pooler have not been tested under office-wide load. | A load test before phase H. |
| Supabase compute size not read | We do not know the current size, so we cannot judge headroom. | Read it from the Supabase dashboard. |
| `email_verified` not enforced | A signed-in user with an unverified email is not yet refused. | Add the check, test on the test server. |
| PPC plan partly on the page | The vendor-order part and "undo plan" stay in the browser for now. | Known; revisit later. |
| Server and screens disagree after an ERP release | Compare mode + parity checks catch it; page switch turns it off. | — |
