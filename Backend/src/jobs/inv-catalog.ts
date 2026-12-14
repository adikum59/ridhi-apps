/* JOB · INVENTORY CATALOGUE (12 Dec 2026). Port of the `cat` step of Pricing-API/InvSync.gs (see INVSYNC-PORT-PLAN.md).
 *
 *   INV_CATALOG_JOB unset / 'off'   the job does nothing (the default; any value other than the two below is 'off' too)
 *   INV_CATALOG_JOB = 'dry'         reads Amazon, works the catalogue rows out and compares them with what the store holds: same / new /
 *                                   changed / only in the store, with samples. WRITES NOTHING.
 *   INV_CATALOG_JOB = 'write'       also writes the new and changed rows (store.upsertCatalog). Needs Umesh's yes before it is ever set.
 *
 * Task: { job: 'inv-catalog', brand?: 'SP'|'CPC' }  (no brand = both, one after the other). No other args are accepted.
 *
 * Per brand: what the store holds (catalogue + hand edits) -> Amazon: the listings report (SKU, ASIN, name, open date) and the FNSKU report
 * (through lib/reports.ts: reused when asked for in the last hour; not ready = come back next run, which is NOT a failure) -> catalogue
 * details (picture, parent, colour, size, category, brand, title) ONLY for ASINs we know nothing useful about -> rules
 * (src/jobs/inv-cat-rules.ts: a held value always wins; FNSKU is the exception) -> compare -> in 'write' only: refuse, or write.
 *
 * THE RULES (each has a test):
 *   - the listings report failing, empty, cut (a tenth of a million lines) or far smaller than what the store holds (under half of >= 20
 *     rows) = nothing is written; the old rows stay. The FNSKU report failing is NOT fatal (held FNSKUs stay), as in the old step;
 *   - a listing whose catalogue details were needed but not obtained (a failed batch, the time or the speed limit used up) is NOT
 *     written this run - it would pin the listing's own name as the held title. The others are written; the next run goes on;
 *   - a failed catalogue batch makes the run report a failure (after writing what is complete); running out of time or speed is not a failure;
 *   - only new and changed rows are written; a known row keeps its first_seen_at (passed on);
 *   - hand edits are applied on top by catalogMap() for the readers; they are never written into the catalogue rows;
 *   - one run at a time; one brand failing does not stop the other, but the run is then reported as failed.
 * NOT ported: invSeed_ (the one-time copy of hand-typed values from the old sheets). Like the old step, catalogue rows are never deleted. */

import type { JobCtx, JobDef, Task } from '../lib/tasks.ts';
import type { Brand } from '../lib/env.ts';
import type { CatalogRow, InventoryStore } from '../lib/inventory-store.ts';
import { ThrottledError, type AmazonGateway } from '../lib/gateway.ts';
import { marketplaceId } from '../lib/amazon.ts';
import { withTimeout } from '../lib/with-timeout.ts';
import { awaitReports, lookupAsins, startReport, FNSKU_REPORT, LISTINGS_REPORT, type CatFetchEnv } from './inv-cat-fetch.ts';
import { MAX_LISTINGS, buildRows, compareCatalog, needLookup, parseFnsku, parseListings, type CatCompare } from './inv-cat-rules.ts';

export type CatMode = 'off' | 'dry' | 'write';
/** Only the two exact words turn it on; anything else (a typo, "on", "true") is OFF. Never write by default. */
export const catMode = (v: string | undefined): CatMode => { const s = String(v ?? '').trim().toLowerCase(); return s === 'dry' || s === 'write' ? s : 'off'; };

const BRANDS: readonly Brand[] = ['SP', 'CPC'];
export const RUN_BUDGET_MS = 7 * 60_000;           // a task is cut at 9 minutes
export const CALL_TIMEOUT_MS = 60_000;
export const STORE_TIMEOUT_MS = 120_000;
export const REPORT_WAIT_MS = 3 * 60_000;
export const REPORT_POLL_MS = 15_000;
export const SHRINK_MIN_HELD = 20;                 // the "under half" check applies from this many held rows

export interface InvCatalogDeps {
  store: InventoryStore | ((ctx: JobCtx) => InventoryStore);
  /** tests; otherwise INV_CATALOG_JOB is read at every run */
  mode?: CatMode;
  log?: (line: object) => void;
  sleep?: (ms: number) => Promise<void>;
  budgetMs?: number;
  callTimeoutMs?: number;
  storeTimeoutMs?: number;
  reportWaitMs?: number;
  reportPollMs?: number;
}

export interface CatBrandReport {
  brand: Brand; ms: number;
  listings?: number; duplicateSkus?: number; asinsToLookUp?: number; lookedUp?: number; notWritten?: number; failedBatches?: number;
  fnsku?: 'fresh' | 'kept' ;
  fnskuError?: string;
  edits?: { total: number; onUnknownSku: number };
  compare?: Omit<CatCompare, 'toWrite'>;
  waiting?: string; stoppedBy?: string; refused?: string; wrote?: number; warnings?: string[]; error?: string;
}

/** The task's own arguments, checked: only {} or nothing. */
export function checkCatArgs(raw: unknown): void {
  if (raw === undefined) return;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('args must be an object');
  const k = Object.keys(raw as object);
  if (k.length) throw new Error(`unknown arg "${k[0].slice(0, 40)}"`);
}

const msg = (e: unknown): string => String((e as Error)?.message || e).slice(0, 300);

export function makeInvCatalogJob(d: InvCatalogDeps): JobDef {
  let busy = false;
  const budget = d.budgetMs ?? RUN_BUDGET_MS, callMs = d.callTimeoutMs ?? CALL_TIMEOUT_MS, storeMs = d.storeTimeoutMs ?? STORE_TIMEOUT_MS;
  const waitMs = d.reportWaitMs ?? REPORT_WAIT_MS, pollMs = d.reportPollMs ?? REPORT_POLL_MS;
  const sleep = d.sleep || ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));

  async function brandRun(brand: Brand, mode: 'dry' | 'write', store: InventoryStore, gw: AmazonGateway, ctx: JobCtx, deadline: number): Promise<CatBrandReport> {
    const t0 = ctx.now(), rep: CatBrandReport = { brand, ms: 0 };
    const warnings: string[] = [];
    try {
      const heldRows = await withTimeout(() => store.getCatalog(brand), storeMs, 'reading the stored catalogue');
      if (!Array.isArray(heldRows)) throw new Error('the stored catalogue was not a list');
      const edits = await withTimeout(() => store.getCatalogEdits(brand), storeMs, 'reading the hand edits');
      if (!Array.isArray(edits)) throw new Error('the hand edits were not a list');
      const held = new Map<string, CatalogRow>(heldRows.map(r => [r.sku, r]));

      const f: CatFetchEnv = { gw, brand, marketplace: marketplaceId(ctx.env, brand), now: ctx.now, sleep, callMs, job: 'inv-catalog' };
      const listingsP = await startReport(f, 'listings', LISTINGS_REPORT);
      const fnskuP = await startReport(f, 'FNSKU', FNSKU_REPORT);
      await awaitReports(f, [listingsP, fnskuP], Math.min(deadline - 60_000, ctx.now() + waitMs), pollMs);
      if (listingsP.error) throw new Error(`the listings report failed: ${listingsP.error}`);
      if (listingsP.text === null) { rep.waiting = 'the listings report is not ready; it will be reused on the next run'; return rep; }
      if (!fnskuP.error && fnskuP.text === null) { rep.waiting = 'the FNSKU report is not ready; it will be reused on the next run'; return rep; }

      const { list, dupes } = parseListings(listingsP.text);
      rep.listings = list.length; if (dupes) rep.duplicateSkus = dupes;
      if (!list.length) throw new Error('the listings report has no listings; nothing written');
      if (list.length > MAX_LISTINGS) throw new Error(`the listings report has more than ${MAX_LISTINGS} listings; refusing`);
      let shrunk: string | null = null;
      if (held.size >= SHRINK_MIN_HELD && list.length * 2 < held.size) shrunk = `the listings report has ${list.length} listings but the store holds ${held.size}; the report looks cut`;

      let fn: ReadonlyMap<string, string> | null = null;
      if (fnskuP.text !== null) { fn = parseFnsku(fnskuP.text); rep.fnsku = 'fresh'; }
      else { rep.fnsku = 'kept'; rep.fnskuError = fnskuP.error || undefined; warnings.push('the FNSKU report was not available; held FNSKUs stay'); }

      const need = needLookup(list, held);
      rep.asinsToLookUp = need.length;
      const look = await lookupAsins(f, need, deadline - 30_000);
      rep.lookedUp = look.looked.size; rep.failedBatches = look.failedBatches;
      if (look.stoppedBy) { rep.stoppedBy = look.stoppedBy === 'time' ? 'the run time budget' : 'the speed limit'; warnings.push(`${look.unreached} ASIN(s) not looked up yet; the next run goes on`); }
      if (look.errors.length) warnings.push(...look.errors.map(e => 'catalogue batch failed: ' + e));
      const notLooked = new Set(need.filter(a => !look.looked.has(a)));

      const built = buildRows(list, fn, look.info, held, ctx.now(), notLooked);
      rep.notWritten = built.skipped.length;
      const cmp = compareCatalog(built.rows, heldRows);
      const { toWrite, ...facts } = cmp;
      rep.compare = facts;
      const known = new Set(list.map(l => l.sku));
      rep.edits = { total: edits.length, onUnknownSku: edits.filter(e => !known.has(e.sku) && !held.has(e.sku)).length };

      if (mode === 'write') {
        if (shrunk) rep.refused = shrunk;
        else rep.wrote = toWrite.length ? await withTimeout(() => store.upsertCatalog(brand, toWrite), storeMs, 'writing the catalogue') : 0;
      }
      if (look.failedBatches) rep.error = `${look.failedBatches} catalogue batch(es) failed (${look.errors[0] || 'no reason given'}); ${mode === 'write' ? 'the complete rows were written, ' : ''}${built.skipped.length} listing(s) wait for the next run`.slice(0, 300);
    } catch (e) {
      if (e instanceof ThrottledError) throw e;       // "come back later": the queue retries the task
      rep.error = msg(e);
    } finally {
      if (warnings.length) rep.warnings = warnings.slice(0, 20);
      rep.ms = ctx.now() - t0;
    }
    return rep;
  }

  return {
    name: 'inv-catalog',
    async run(task: Task, ctx: JobCtx) {
      const mode = d.mode ?? catMode(ctx.env('INV_CATALOG_JOB'));
      if (mode === 'off') return { rows: 0, details: { skipped: 'INV_CATALOG_JOB is off' } };
      if (busy) return { rows: 0, details: { skipped: 'the last run is still going' } };
      busy = true;
      try {
        if (task?.brand !== undefined && !BRANDS.includes(task.brand)) throw new Error(`inv-catalog: the brand "${String(task.brand)}" is not SP or CPC.`);
        checkCatArgs(task?.args);
        const store = typeof d.store === 'function' ? d.store(ctx) : d.store;
        const gw = await ctx.gateway();
        const t0 = ctx.now(), deadline = t0 + budget;
        const reports: CatBrandReport[] = [];
        let throttled: ThrottledError | null = null;
        for (const b of task?.brand ? [task.brand] : [...BRANDS]) {
          try { reports.push(await brandRun(b, mode, store, gw, ctx, deadline)); }
          catch (e) {
            if (e instanceof ThrottledError) { throttled = throttled ?? e; reports.push({ brand: b, ms: 0, error: msg(e) }); }
            else throw e;
          }
        }
        const written = reports.reduce((n, r) => n + (r.wrote || 0), 0);
        const facts = { mode, brands: reports, ms: ctx.now() - t0 };
        d.log?.({ job: 'inv-catalog', ...facts });
        const failed = reports.filter(r => r.error || r.refused);
        if (failed.length) {
          if (throttled && failed.every(r => r.error === msg(throttled))) throw throttled;
          throw Object.assign(new Error(failed.map(r => `${r.brand}: ${r.error || 'refused to write: ' + r.refused}`).join(' · ').slice(0, 480)), { details: facts });
        }
        return { rows: written, details: facts };
      } finally { busy = false; }
    },
  };
}
