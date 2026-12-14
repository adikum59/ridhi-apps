/* JOB · REPLENISH SNAPSHOT (12 Dec 2026). Port of Pricing-API/ReplSnap.gs, step `repl` of InvSync.
 *
 *   REPL_SNAP_JOB unset / 'off'   the job does nothing (the default)
 *   REPL_SNAP_JOB = 'dry'         builds the snapshot and compares it, row by row, with what ERP data holds now (read through the
 *                                 server's own reader, erp/reads/repl-feed.ts); reports the differences; WRITES NOTHING
 *   REPL_SNAP_JOB = 'write'       also writes it (needs Umesh's yes before it is ever set anywhere)
 *   anything else counts as 'off' — never as 'write'.
 *
 * Task: { job: 'repl-snap', brand?: 'SP'|'CPC', args?: { force?: true } }. No brand = both, one after the other.
 *
 * Every run, per brand: load the inputs (timeout) → build the rows (rules-biz/repl-snap.ts) → in 'write' only: refuse an implausible
 * snapshot → write ALL OR NOTHING in the page's order: the rows chunks first (replrows, replslimrows, replshoprows), the headers
 * last (repl, replslim, replshop) — the reader refuses a header whose row count differs, so a half-written snapshot is never read
 * as whole; chunks a smaller snapshot no longer uses are deleted after the headers. One run at a time; a time budget for the run.
 *
 * THE PLAUSIBILITY RULE (code: implausible() in rules-biz/repl-snap.ts): nothing is written when the new snapshot is empty, or has
 * fewer than 80% of the rows of the current one — unless the task carries args.force === true (which lifts the 80% rule only). When
 * the current snapshot cannot be read the check cannot be made, so nothing is written either (again unless forced).
 *
 * WHAT THE LATER InvSync PORT MUST PROVIDE: `SnapshotInputs.forBrand(brand)` (see BrandInputs in rules-biz/repl-snap.ts), i.e. what
 * InvSync.gs keeps in the fabricrush-inventory project and ReplSnap read with invReadSet_/invGet_:
 *   inv    = { cols: idx/inv_<B>.cols (the sheet header row, text), rows: inv/<B>_<i> rows concatenated, at: idx/inv_<B>.at (ms) };
 *            null when idx/inv_<B> has no chunks.   Needed headers: SKU, Image, ASIN, Parent ASIN, Color, Size, Sub-Category,
 *            Total Stock, Warehouse, Fulfillable, Unsellable, Reserved_Orders, Inbound_Receiving, AWD Available, AWD Transit,
 *            Last 7/14/30/90 Days, Last 90 Days $, Air DOS/Qty, Sea DOS/Qty, and one "<Mon> '<yy> Rec." column per month.
 *   ships  = ship/<B>_<i> rows (INV_SHIP_COLS order: Ship Date ms, ETA ms, Selling Month, FBA ID, SKU, Qty, Mode, Status, Transit Days,
 *            Shipment Name, Date From); [] when none.
 *   cat    = cat/<B>_<i> rows (column 0 = SKU); [] when none.
 *   orders = { at: idx/ord_<B>.at, months: Object.keys(idx/ord_<B>.months), read(ym) → ord/<B>_<ym> rows concatenated }
 *            (INV_ORD_COLS order: Order ID, Purchase Date/Time, Date, SKU, ASIN, Units, Revenue, Order Status, Sales Channel, MCF).
 * Until InvSync is ported, the real provider can read the Firestore project fabricrush-inventory (a later piece). */

import type { JobDef, Task } from '../lib/tasks.ts';
import type { DocSink, SinkDoc } from '../lib/doc-sink.ts';
import { REPL, buildBrandSnapshot, diffRows, implausible, snapshotDocs, staleChunkPaths, type Brand, type Row, type SnapshotDiff, type SnapshotInputs } from '../erp/rules-biz/repl-snap.ts';

export type ReplSnapMode = 'off' | 'dry' | 'write';
export const replSnapMode = (v: string | undefined): ReplSnapMode => { const s = String(v ?? '').trim().toLowerCase(); return s === 'dry' || s === 'write' ? s : 'off'; };

/** What ERP data holds now, per brand (null = that brand has no snapshot). The default reads it through replFeedProvider. */
export type CurrentSnapshots = Partial<Record<Brand, { rows: readonly Row[] } | null>>;
export const NO_SNAPSHOT = /^There is no replenishment snapshot/;

/** Adapter: the server's reader (replFeedProvider(...)) → the current rows per brand. "No snapshot at all" is an answer (both null). */
export function currentFromFeed(feed: () => Promise<{ snapshot: unknown }>): () => Promise<CurrentSnapshots> {
  return async () => {
    try {
      const s = (await feed()).snapshot as Record<string, { rows: readonly Row[] } | null | undefined>;
      return { SP: s?.SP ?? null, CPC: s?.CPC ?? null };
    } catch (e) {
      if (NO_SNAPSHOT.test(String((e as Error)?.message))) return { SP: null, CPC: null };
      throw e;
    }
  };
}

export interface ReplSnapDeps {
  mode: ReplSnapMode;
  inputs: SnapshotInputs;
  /** needed in 'write' only */
  sink?: DocSink;
  current: () => Promise<CurrentSnapshots>;
  now?: () => number;
  log?: (line: object) => void;
  /** the whole run's time budget; no new brand or write starts after it (default 7 minutes; a task is cut at 9) */
  budgetMs?: number;
  /** loading one brand's inputs */
  loadTimeoutMs?: number;
}

const BRANDS: readonly Brand[] = ['SP', 'CPC'];
const within = <T>(p: Promise<T>, ms: number, what: string): Promise<T> => {
  let t: ReturnType<typeof setTimeout>;
  const guard = new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error(`${what} did not answer within ${Math.round(ms / 1000)} seconds.`)), ms); });
  return Promise.race([p, guard]).finally(() => clearTimeout(t));
};
const oldCounts = (n: number) => ({ full: Math.ceil(n / REPL.chunk) || 1, slim: Math.ceil(n / REPL.slimChunk) || 1, shop: Math.ceil(n / REPL.shopChunk) || 1 });

interface BrandReport { brand: Brand; rows?: number; stopped?: number; compare?: SnapshotDiff | { error: string }; refused?: string; wrote?: { docs: number; rows: number }; warnings?: string[]; error?: string; ms: number }

export function makeReplSnapJob(d: ReplSnapDeps): JobDef {
  const now = d.now || Date.now, budget = d.budgetMs ?? 7 * 60_000, loadMs = d.loadTimeoutMs ?? 150_000;
  let busy = false;

  return {
    name: 'repl-snap',
    async run(task: Task) {
      if (d.mode === 'off') return { rows: 0, details: { skipped: 'REPL_SNAP_JOB is off' } };
      if (busy) return { rows: 0, details: { skipped: 'the last run is still going' } };
      if (task?.brand !== undefined && !BRANDS.includes(task.brand)) throw new Error(`repl-snap: the brand "${String(task.brand)}" is not SP or CPC.`);
      if (d.mode === 'write' && !d.sink) throw new Error('repl-snap: write mode needs a document sink.');
      busy = true;
      try {
        const t0 = now(), force = task?.args?.force === true;
        const brands = task?.brand ? [task.brand] : [...BRANDS];
        let cur: CurrentSnapshots = {}, curErr = '';
        try { cur = await within(d.current(), loadMs, 'the current snapshot'); } catch (e) { curErr = String((e as Error)?.message || e).slice(0, 300); }

        const reports: BrandReport[] = [];
        let written = 0;
        for (const b of brands) {
          const tb = now(), rep: BrandReport = { brand: b, ms: 0 };
          reports.push(rep);
          try {
            if (now() - t0 > budget) throw new Error('the run is over its time budget; this brand was not started');
            const inputs = await within(Promise.resolve(d.inputs.forBrand(b)), loadMs, `${b} inputs`);
            const snap = await buildBrandSnapshot(b, inputs, now());
            rep.rows = snap.rows.length; rep.stopped = snap.stoppedN;
            const cb = cur[b] ?? null;
            if (d.mode === 'dry') {
              rep.compare = curErr ? { error: 'the current snapshot could not be read: ' + curErr } : diffRows(snap.rows, cb ? cb.rows : []);
              continue;
            }
            const why = curErr && !force ? `the current snapshot could not be read (${curErr}), so the 80% check cannot be made` : implausible(snap.rows.length, cb ? cb.rows.length : null, force);
            if (why) { rep.refused = why; continue; }
            if (now() - t0 > budget) throw new Error('the run is over its time budget; nothing was written for this brand');
            const docs = snapshotDocs(b, snap, now());
            const t = new Date(now()).toISOString();
            const put = (list: { p: string; v: Row }[]): SinkDoc[] => list.map(x => ({ k: 'put', p: x.p, v: x.v, t }));
            await d.sink!.put(put(docs.rowDocs));                 // the rows first …
            await d.sink!.put(put(docs.headerDocs));              // … the headers last: a reader never meets a header ahead of its rows
            rep.wrote = { docs: docs.rowDocs.length + docs.headerDocs.length, rows: snap.rows.length };
            written += snap.rows.length;
            const stale = cb ? staleChunkPaths(b, docs.counts, oldCounts(cb.rows.length)) : [];
            if (stale.length) {
              try { await d.sink!.put(stale.map(p => ({ k: 'delete' as const, p, v: null, t }))); }
              catch (e) { rep.warnings = ['the snapshot is written; deleting old unused chunks failed: ' + String((e as Error)?.message || e).slice(0, 200)]; }
            }
          } catch (e) { rep.error = String((e as Error)?.message || e).slice(0, 300); }
          finally { rep.ms = now() - tb; }
        }

        const facts = { mode: d.mode, force, brands: reports, currentReadError: curErr || undefined, ms: now() - t0 };
        d.log?.({ job: 'repl-snap', ...facts });
        const failed = reports.filter(r => r.error || r.refused);
        if (failed.length) {
          const msg = failed.map(r => `${r.brand}: ${r.error || 'refused to write: ' + r.refused}`).join(' · ');
          throw Object.assign(new Error(msg), { details: facts });
        }
        return { rows: written, details: facts };
      } finally { busy = false; }
    },
  };
}
