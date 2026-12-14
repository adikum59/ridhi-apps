/* JOB · INVENTORY SHIPMENTS (12 Dec 2026). Port of the `ship` step of Pricing-API/InvSync.gs (see INVSYNC-PORT-PLAN.md).
 *
 *   INV_SHIPMENTS_JOB unset / 'off'   the job does nothing (the default; any value other than the two below is 'off' too)
 *   INV_SHIPMENTS_JOB = 'dry'         reads Amazon, works the rows out and compares them with what the store holds: how many are the
 *                                     same / new / changed / only in the store, with samples. WRITES NOTHING (not even the first-seen map).
 *   INV_SHIPMENTS_JOB = 'write'       also writes the new and changed rows (store.upsertShipments) and the first-seen map. Needs Umesh's
 *                                     yes before it is ever set anywhere.
 *
 * Task: { job: 'inv-shipments', brand?: 'SP'|'CPC' }  (no brand = both, one after the other). No other args are accepted.
 *
 * Per brand: settings (meta `inv-settings`: air / sea / awd / cutoff, defaults 15 / 80 / 7 / 20) -> what the store holds + the first-seen
 * map (meta `inv-shipseen-<brand>`) -> Amazon: classic shipments of the last 5 months in the kept statuses and their items, AWD shipments
 * (Created / Shipped) and their details -> the rules (src/jobs/inv-ship-rules.ts) -> compare -> in 'write' only: refuse, or write.
 *
 * THE RULES (each has a test):
 *   - any Amazon failure, a cut list (page limit, repeated token), a time-out or the run's time budget used up = NOTHING is written and the
 *     old rows stay. The old step wrote whatever it had; a failed items call gave a shipment with no lines, silently.
 *   - an answer with no rows at all while the store holds rows is refused (never a page of zeros);
 *   - only new and changed rows are written; a known row keeps its first_seen_at (passed on), a new one gets none from us;
 *   - a shipment whose name has no date takes its created date (AWD) or the date WE first saw it, and keeps it (meta + the store's row);
 *   - the same SKU twice in one shipment is added up (the table has one row per FBA ID + SKU);
 *   - one run at a time; one brand failing does not stop the other, but the run is then reported as failed.
 *   - in 'write', lines the store holds that Amazon no longer lists (Delivered, or out of the 5 months) are deleted (store.deleteShipments,
 *     rpc delete_shipments); in 'dry' they are only counted ("onlyInStore"). A delete of more than STALE_MIN lines and more than
 *     STALE_SHARE of the store is refused (it looks like a cut list). */

import type { JobCtx, JobDef, Task } from '../lib/tasks.ts';
import type { Brand } from '../lib/env.ts';
import type { InventoryStore, ShipmentRow } from '../lib/inventory-store.ts';
import { ThrottledError, type AmazonGateway } from '../lib/gateway.ts';
import { marketplaceId } from '../lib/amazon.ts';
import { withTimeout } from '../lib/with-timeout.ts';
import { awdDetail, classicItems, listAwd, listClassic, type FetchEnv } from './inv-ship-fetch.ts';
import {
  SETTINGS_KEY, awdLines, checkSeen, classicLines, compareShipments, linesToRows, parseSettings, rowKey, seenKey,
  type Compare, type SeenMap, type ShipLine, type ShipSettings,
} from './inv-ship-rules.ts';

export type InvMode = 'off' | 'dry' | 'write';
/** Only the two exact words turn it on; anything else (a typo, "on", "true") is OFF. Never write by default. */
export const invMode = (v: string | undefined): InvMode => { const s = String(v ?? '').trim().toLowerCase(); return s === 'dry' || s === 'write' ? s : 'off'; };

const BRANDS: readonly Brand[] = ['SP', 'CPC'];
export const SEEN_MAX = 20_000;
/** deleting stored lines Amazon no longer lists: more than STALE_MIN lines AND more than STALE_SHARE of the store = refused (looks like a cut list) */
export const STALE_MIN = 20;
export const STALE_SHARE = 0.6;
export const RUN_BUDGET_MS = 7 * 60_000;          // a task is cut at 9 minutes
export const CALL_TIMEOUT_MS = 60_000;
export const STORE_TIMEOUT_MS = 120_000;

export interface InvShipmentsDeps {
  /** the inventory tables, or a way to get them per run (the real one needs the database) */
  store: InventoryStore | ((ctx: JobCtx) => InventoryStore);
  /** tests; otherwise INV_SHIPMENTS_JOB is read at every run */
  mode?: InvMode;
  log?: (line: object) => void;
  budgetMs?: number;
  callTimeoutMs?: number;
  storeTimeoutMs?: number;
}

export interface ShipBrandReport {
  brand: Brand; ms: number;
  classic?: number; awd?: number; lines?: number; rows?: number;
  settingsFrom?: 'stored' | 'defaults';
  compare?: Omit<Compare<ShipmentRow>, 'toWrite'>;
  refused?: string; wrote?: number; deleted?: number; deleteRefused?: string; seenSaved?: number; warnings?: string[]; error?: string;
}

/** The task's own arguments, checked: only {} or nothing. */
export function checkShipArgs(raw: unknown): void {
  if (raw === undefined) return;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('args must be an object');
  const k = Object.keys(raw as object);
  if (k.length) throw new Error(`unknown arg "${k[0].slice(0, 40)}"`);
}

const msg = (e: unknown): string => String((e as Error)?.message || e).slice(0, 300);
/** what the store's rows already say about "first seen" (used when the map has lost an id) */
function heldSeenMs(held: readonly ShipmentRow[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of held) {
    if (r.date_from !== 'first seen' || !r.ship_date || m.has(r.fba_id)) continue;
    const t = Date.parse(r.ship_date);
    if (Number.isFinite(t) && t > 0) m.set(r.fba_id, t);
  }
  return m;
}

/** Keep the map from growing without end: the newest SEEN_MAX entries. */
export function trimSeen(seen: SeenMap, max = SEEN_MAX): SeenMap {
  const e = Object.entries(seen);
  if (e.length <= max) return seen;
  return Object.fromEntries(e.sort((a, b) => b[1] - a[1]).slice(0, max));
}

export function makeInvShipmentsJob(d: InvShipmentsDeps): JobDef {
  let busy = false;
  const budget = d.budgetMs ?? RUN_BUDGET_MS, callMs = d.callTimeoutMs ?? CALL_TIMEOUT_MS, storeMs = d.storeTimeoutMs ?? STORE_TIMEOUT_MS;

  async function brandRun(brand: Brand, mode: 'dry' | 'write', store: InventoryStore, gw: AmazonGateway, ctx: JobCtx, deadline: number): Promise<ShipBrandReport> {
    const t0 = ctx.now(), rep: ShipBrandReport = { brand, ms: 0 };
    const warnings: string[] = [];
    try {
      const rawSet = await withTimeout(() => store.getMeta(SETTINGS_KEY), storeMs, 'reading the settings');
      const set: ShipSettings = parseSettings(rawSet);
      rep.settingsFrom = rawSet === null || rawSet === undefined ? 'defaults' : 'stored';
      const held = await withTimeout(() => store.getShipments(brand), storeMs, 'reading the stored shipments');
      if (!Array.isArray(held)) throw new Error('the stored shipments were not a list');
      const seen: SeenMap = checkSeen(await withTimeout(() => store.getMeta(seenKey(brand)), storeMs, 'reading the first-seen map'));
      const seenBefore = JSON.stringify(seen);
      const heldMs = heldSeenMs(held);

      const f: FetchEnv = { gw, brand, marketplace: marketplaceId(ctx.env, brand), now: ctx.now, deadline, callMs, job: 'inv-shipments', warnings };
      const lines: ShipLine[] = [];
      const classic = await listClassic(f);
      for (const head of classic) {
        const { items } = await classicItems(f, head.id);
        lines.push(...classicLines(head, items, set, seen, heldMs.get(head.id), ctx.now()));
      }
      const awd = await listAwd(f);
      for (const head of awd.list) {
        const det = await awdDetail(f, head.id);
        if (det) lines.push(...awdLines(head, det, set, seen, heldMs.get(head.id), ctx.now()));
      }
      const rows = linesToRows(lines);
      rep.classic = classic.length; rep.awd = awd.list.length; rep.lines = lines.length; rep.rows = rows.length;

      const cmp = compareShipments(rows, held);
      const { toWrite, ...facts } = cmp;
      rep.compare = facts;
      if (mode === 'write') {
        if (!rows.length && held.length) rep.refused = `Amazon gave no shipment lines at all, but the store holds ${held.length}; nothing written`;
        else {
          if (toWrite.length) rep.wrote = await withTimeout(() => store.upsertShipments(brand, toWrite), storeMs, 'writing the shipments');
          else rep.wrote = 0;
          // Lines Amazon no longer lists (Delivered, or older than the 5 months kept) go, as the old step replaced the whole set.
          // Safe because the fetch above is complete or the run stopped. A very large cut still looks wrong: refused, left for a person.
          const freshKeys = new Set(rows.map(rowKey));
          const stale = held.filter(h => !freshKeys.has(rowKey(h)));
          if (stale.length) {
            if (stale.length > STALE_MIN && stale.length > held.length * STALE_SHARE) rep.deleteRefused = `${stale.length} of ${held.length} stored lines are not listed by Amazon any more; that looks like a cut list, so none were deleted`;
            else rep.deleted = await withTimeout(() => store.deleteShipments(brand, stale.map(h => ({ fba_id: h.fba_id, sku: h.sku }))), storeMs, 'deleting the shipments Amazon no longer lists');
          }
          const after = trimSeen(seen);
          if (JSON.stringify(after) !== seenBefore) { await withTimeout(() => store.setMeta(seenKey(brand), after), storeMs, 'saving the first-seen map'); rep.seenSaved = Object.keys(after).length; }
        }
      }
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
    name: 'inv-shipments',
    async run(task: Task, ctx: JobCtx) {
      const mode = d.mode ?? invMode(ctx.env('INV_SHIPMENTS_JOB'));
      if (mode === 'off') return { rows: 0, details: { skipped: 'INV_SHIPMENTS_JOB is off' } };
      if (busy) return { rows: 0, details: { skipped: 'the last run is still going' } };
      busy = true;
      try {
        if (task?.brand !== undefined && !BRANDS.includes(task.brand)) throw new Error(`inv-shipments: the brand "${String(task.brand)}" is not SP or CPC.`);
        checkShipArgs(task?.args);
        const store = typeof d.store === 'function' ? d.store(ctx) : d.store;
        const gw = await ctx.gateway();
        const t0 = ctx.now(), deadline = t0 + budget;
        const reports: ShipBrandReport[] = [];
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
        d.log?.({ job: 'inv-shipments', ...facts });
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
