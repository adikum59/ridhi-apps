/* JOB · INVENTORY STOCK (12 Dec 2026). Port of the `inv` step of Pricing-API/InvSync.gs: FBA inventory + AWD inventory, the sales
 * buckets from the stored orders, the monthly "Rec." receipts from the stored shipments, the Air/Sea plan, the catalogue columns.
 * The result is one object per SKU (keys = the column names, see inv-stock-rules.ts) for store.setStock(brand, rows, at).
 *
 *   INV_STOCK_JOB unset / 'off'   the job does nothing (the default)
 *   INV_STOCK_JOB = 'dry'         fetches from Amazon, computes, compares with store.getStock (row counts, SKUs only new / only stored,
 *                                 columns that differ and how many SKUs differ in each, samples); WRITES NOTHING
 *   INV_STOCK_JOB = 'write'       also replaces the brand's stock snapshot (needs Umesh's yes before it is ever set anywhere; Apps Script
 *                                 InvSync keeps running until the numbers match for two weeks)
 *   anything else counts as 'off' - never as 'write'.
 *
 * Task: { job: 'inv-stock', brand?: 'SP'|'CPC', args?: { force?: true, awdFailOk?: true } }. No brand = both, one after the other.
 *
 * Every run, per brand: Amazon first (FBA pages, then AWD; one run reads the whole list) -> then what the store holds (settings = meta key
 * "settings", catalogue, hand edits, the last 90 days of orders, shipments, the current stock) -> compute -> check the result -> dry: report
 * / write: refuse or replace. One run at a time; a time budget for the whole run; every Amazon call and every store read has a timeout.
 *
 * REFUSALS (write mode; nothing is written, the old figures stay):
 *  - a failed FBA page (4 tries) or any FBA answer that is not a page; a list with no SKU; a page limit / SKU limit / time budget hit;
 *  - an AWD failure other than "not allowed" (see inv-stock-amazon.ts);
 *  - an empty result, or one that is not clean (a figure that is not a number, a repeated SKU);
 *  - THE PLAUSIBILITY RULE: fewer than 80% of the SKUs the store holds now (MIN_KEEP in inv-stock-rules.ts), or an FBA list with fewer than
 *    80% of the SKUs the last written run saw (kept in meta key inv_stock_last_<brand>: the catalogue alone fills a result with zero rows
 *    even when Amazon's list is cut short). args.force === true lifts these two 80% rules only; an empty result is never written;
 *  - the stored set (or the last-run note) cannot be read, so the check cannot be made (again unless forced).
 * A task that was told to wait (Amazon or our own limit, a pause switch) comes back as that same error, so the queue retries it. */

import type { JobDef, JobCtx, Task } from '../lib/tasks.ts';
import type { Brand } from '../lib/env.ts';
import type { InventoryStore } from '../lib/inventory-store.ts';
import { ThrottledError } from '../lib/gateway.ts';
import { marketplaceId } from '../lib/amazon.ts';
import { withTimeout } from '../lib/with-timeout.ts';
import { buildStock, checkStock, implausible, parseSettings, ptDay, salesFrom, type StockResult } from './inv-stock-rules.ts';
import { fetchAwd, fetchFba, JOB, type Caller } from './inv-stock-amazon.ts';
import { compareStock, type StockDiff } from './inv-stock-compare.ts';

export type InvStockMode = 'off' | 'dry' | 'write';
export const invStockMode = (v: string | undefined): InvStockMode => { const s = String(v ?? '').trim().toLowerCase(); return s === 'dry' || s === 'write' ? s : 'off'; };

export const SETTINGS_KEY = 'inv-settings';   // the same meta row inv-shipments reads (air / sea / awd / cutoff, + safety / growth here)
export const lastKey = (b: Brand) => `inv_stock_last_${b}`;
const BRANDS: readonly Brand[] = ['SP', 'CPC'];
const MAX_ORDERS = 1_000_000;

export interface InvStockDeps {
  mode: InvStockMode;
  store: InventoryStore;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: object) => void;
  /** the whole run's time budget (default 7 minutes; a task is cut at 9) */
  budgetMs?: number;
  /** one Amazon call */
  callTimeoutMs?: number;
  /** one read from the store */
  loadTimeoutMs?: number;
  /** tries per Amazon page, and the pause between them (multiplied by the try number) */
  attempts?: number;
  retryDelayMs?: number;
  maxPages?: number;
  maxSkus?: number;
}

interface BrandReport {
  brand: Brand; fbaSkus?: number; fbaPages?: number; fbaRestarted?: boolean; awdSkus?: number; awdNote?: string;
  rows?: number; months?: string[]; checkedInTrimmed?: number; orders?: number; shipments?: number;
  compare?: StockDiff | { error: string }; wouldRefuse?: string; refused?: string; wrote?: { rows: number; at: string }; warnings?: string[]; error?: string; throttled?: ThrottledError; ms: number;
}

const msg = (e: unknown) => String((e as Error)?.message || e).slice(0, 300);

export function makeInvStockJob(d: InvStockDeps): JobDef {
  const budget = d.budgetMs ?? 7 * 60_000, callMs = d.callTimeoutMs ?? 30_000, loadMs = d.loadTimeoutMs ?? 150_000;
  const sleep = d.sleep || (ms => new Promise<void>(r => setTimeout(r, ms)));
  let busy = false;

  return {
    name: JOB,
    async run(task: Task, ctx: JobCtx) {
      if (d.mode === 'off') return { rows: 0, details: { skipped: 'INV_STOCK_JOB is off' } };
      if (busy) return { rows: 0, details: { skipped: 'the last run is still going' } };
      if (task?.brand !== undefined && !BRANDS.includes(task.brand)) throw new Error(`inv-stock: the brand "${String(task.brand)}" is not SP or CPC.`);
      busy = true;
      try {
        const now = d.now || ctx.now || Date.now;
        const t0 = now(), force = task?.args?.force === true, awdFailOk = task?.args?.awdFailOk === true;
        const brands = task?.brand ? [task.brand] : [...BRANDS];
        const gw = (await ctx.gateway()) as unknown as Caller;
        const reports: BrandReport[] = [];
        let written = 0;

        for (const b of brands) {
          const tb = now(), rep: BrandReport = { brand: b, ms: 0 };
          reports.push(rep);
          try {
            const deadline = t0 + budget;
            const over = (what: string) => { if (now() > deadline) throw new Error(`the run is over its time budget; ${what}`); };
            over('this brand was not started');
            const load = <T>(p: () => Promise<T>, what: string) => withTimeout(p, loadMs, what);

            /* 1. Amazon: the whole FBA list in this run, then AWD */
            const amz = { gw, brand: b, now, sleep, callTimeoutMs: callMs, attempts: d.attempts ?? 4, retryDelayMs: d.retryDelayMs ?? 3000, deadline, maxPages: d.maxPages ?? 1000, maxSkus: d.maxSkus ?? 100_000 };
            const fba = await fetchFba({ ...amz, marketplace: marketplaceId(ctx.env, b) });
            rep.fbaSkus = Object.keys(fba.rows).length; rep.fbaPages = fba.pages; rep.fbaRestarted = fba.restarted || undefined;
            const awd = await fetchAwd({ ...amz, failOk: awdFailOk });
            rep.awdSkus = Object.keys(awd.map).length; rep.awdNote = awd.note || undefined;

            /* 2. what the store holds */
            over('nothing was written for this brand');
            const today = ptDay(now());
            const [settingsRaw, catalog, edits, orders, ships] = [
              await load(() => d.store.getMeta(SETTINGS_KEY), 'the settings'),
              await load(() => d.store.getCatalog(b), 'the catalogue'),
              await load(() => d.store.getCatalogEdits(b), 'the catalogue edits'),
              await load(() => d.store.getOrders(b, salesFrom(today), today), 'the orders'),
              await load(() => d.store.getShipments(b), 'the shipments'),
            ] as const;
            if (orders.length > MAX_ORDERS) throw new Error(`${orders.length} orders in the last 90 days is over the limit of ${MAX_ORDERS}; refused`);
            rep.orders = orders.length; rep.shipments = ships.length;

            /* 3. compute and check */
            const res: StockResult = buildStock({ fba: fba.rows, awd: awd.map, set: parseSettings(settingsRaw), catalog, edits, orders, ships, now: now() });
            checkStock(res);
            rep.rows = res.rows.length; rep.months = res.months; rep.checkedInTrimmed = res.checkedInTrimmed;

            /* 4. what is stored now, and what the last run saw (for the 80% rules) */
            let stored: { rows: Record<string, unknown>[]; at: string | null } | null = null, storedErr = '';
            let lastFba: number | null = null, lastErr = '';
            try { stored = await load(() => d.store.getStock(b), 'the current stock'); } catch (e) { storedErr = msg(e); }
            try {
              const last = await load(() => d.store.getMeta(lastKey(b)), 'the last-run note') as { fbaSkus?: unknown } | null;
              const n = Number(last?.fbaSkus);
              lastFba = last && Number.isFinite(n) && n > 0 ? n : null;
            } catch (e) { lastErr = msg(e); }

            const storedN = stored ? stored.rows.length : null;
            const why = implausible('inventory', res.rows.length, storedN, force)
              || (force ? null : implausible('FBA list', rep.fbaSkus, lastFba))
              || (storedErr && !force ? `the current stock could not be read (${storedErr}), so the 80% check cannot be made` : null)
              || (lastErr && !force ? `the last-run note could not be read (${lastErr}), so the FBA list check cannot be made` : null);

            if (d.mode === 'dry') {
              rep.compare = stored ? compareStock(res.rows, stored.rows) : { error: 'the current stock could not be read: ' + storedErr };
              if (why) rep.wouldRefuse = why;
              continue;
            }
            if (why) { rep.refused = why; continue; }
            over('nothing was written for this brand');
            const at = new Date(now()).toISOString();
            await d.store.setStock(b, res.rows, at);
            rep.wrote = { rows: res.rows.length, at };
            written += res.rows.length;
            try { await d.store.setMeta(lastKey(b), { at, fbaSkus: rep.fbaSkus, rows: res.rows.length, pages: rep.fbaPages }); }
            catch (e) { rep.warnings = ['the stock is written; the note for the next run could not be saved: ' + msg(e)]; }
          } catch (e) {
            if (e instanceof ThrottledError) rep.throttled = e;
            rep.error = msg(e);
          } finally { rep.ms = now() - tb; }
        }

        const facts = { mode: d.mode, force, awdFailOk: awdFailOk || undefined, brands: reports.map(({ throttled, ...r }) => r), ms: now() - t0 };
        d.log?.({ job: JOB, ...facts });
        const failed = reports.filter(r => r.error || r.refused);
        if (failed.length) {
          /* every failure is "come back later": hand the wait on, so the queue tries the task again */
          if (failed.every(r => r.throttled)) {
            const wait = Math.max(...failed.map(r => r.throttled!.retryAfterMs));
            throw Object.assign(new ThrottledError(JOB, wait, 'limit'), { message: failed.map(r => `${r.brand}: ${r.error}`).join(' · '), details: facts });
          }
          const text = failed.map(r => `${r.brand}: ${r.error || 'refused to write: ' + r.refused}`).join(' · ');
          throw Object.assign(new Error(text), { details: facts });
        }
        return { rows: written, details: facts };
      } finally { busy = false; }
    },
  };
}
