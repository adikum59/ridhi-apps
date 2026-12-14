/* FBA DISPATCH SCREEN (tab key fba), ANSWERED BY THE SERVER. Read only. Suggested route name: fba-dispatch; env switch READ_FBA_DISPATCH.
 *
 * The page (Replenish-App/src/app/inventory/fba-dispatch.js, fba-dispatch-view.js, fba-lists-view.js, fba-ship-excel.js) downloads the
 * whole Finished Goods ledger, the Master Database, the sales orders and the settings that hold the FBA lists, then works out in the
 * browser: the state of every dispatch (waiting / accepted / shipped / returned / from the sheet), the tiles, the filtered list, the
 * one-line-per-article table with its totals, the Air / Sea / AWD of each dispatch, the age and account chips of the accepted pieces,
 * the "why does my search find nothing" line and the FBA lists panel. Here the server keeps those registers (registers-cache) and
 * works out the same, one page at a time, with the rules-biz port (rules-biz/fba-dispatch.ts). No page code is loaded.
 *
 * Assumes switch storeAlloc ON (the shipped default: brand / account / age filters, lanes, article view, chips). `extended: false`
 * gives the plain screen: those filters and the lane are not applied.
 * NOT here: the buttons (Accept, Ship, Return, Undo depend on who is signed in and write data), the orders behind a figure (page
 * ordLines), Ship from Excel, the packing dialogs. The screen keeps doing those.
 * Refused rather than guessed: a failed or incomplete register read (a failed refresh never answers with an older copy), a
 * ledger that is not a list, more FBA movements than MAX_FBA_ROWS.
 * Never throws from query(): a problem is { ok: false, error } in plain words. */

import type { RegistersCache } from '../registers-cache.ts';
import {
  type Row, type Ctx, type Item, type Filters, FBA_LIST_LIMIT, FBA_OLD_DAYS, FBA_STALE_DAYS, FBL_CLAIM_MS, STATUSES, AGE_KEYS, NO_ACCOUNT,
  LANE_NAMES, STORE_OF, FIGURES, ptList, fbaAll, fbaRows, fbaStale, kpis, brandList, accountOf, ageOf, lanesOf, dispatchParts,
  articles, articleLanes, columnsOf, ageChips, accountChips, searchNote, masterIndex, salesIndex, dTodayIndia, waitingLists, recentlyShipped,
  packable, shippable, listClaimLive, rowId,
} from '../rules-biz/fba-dispatch.ts';

/** The registers this read needs (add them to the registers cache). */
export const fbaDispatchPaths: string[] = ['pt_fgiLedger', 'pt_masterDB', 'pt_salesOrders', 'pt_fgiSettings'];

export const MAX_LIMIT = FBA_LIST_LIMIT;
export const MAX_FBA_ROWS = 400_000;
const MAX_OPEN = 20;
const MAX_LISTS = 200;
const REFRESH_MS = 90_000;
const DAY_OK = /^\d{4}-\d{2}-\d{2}$/;
const ACCOUNT_OK = new Set(['', ...Object.values(STORE_OF), NO_ACCOUNT]);

export interface FbaQuery extends Filters { view: 'dispatch' | 'article'; open: string[]; offset: number; limit: number }

const validDay = (s: string): boolean => DAY_OK.test(s) && !isNaN(Date.parse(s + 'T00:00:00+05:30'));

/** The question as the screen asks it, or a plain reason it cannot be answered. */
export function checkFbaQuery(x: unknown): { q: FbaQuery } | { error: string } {
  if (x != null && (typeof x !== 'object' || Array.isArray(x))) return { error: 'The question must be an object.' };
  const o: Record<string, any> = (x as any) || {};
  const src: Record<string, any> = o.filters && typeof o.filters === 'object' && !Array.isArray(o.filters) ? o.filters : o;
  const s = (k: string) => (src[k] == null ? '' : String(src[k]));
  for (const k of ['q', 'brand']) if (s(k).length > 200) return { error: `The ${k} filter is too long.` };
  const status = s('status');
  if (!STATUSES.includes(status)) return { error: 'status must be one of: todo, waiting, accepted, shipped, returned, sheet (or empty for all).' };
  const account = s('account');
  if (!ACCOUNT_OK.has(account)) return { error: 'account must be SP, CPC or none (or empty for all).' };
  const age = s('age');
  if (age && !AGE_KEYS.includes(age)) return { error: `age must be one of: ${AGE_KEYS.join(', ')}.` };
  const d1 = s('d1'), d2 = s('d2');
  for (const [k, v] of [['d1', d1], ['d2', d2]] as [string, string][]) if (v && !validDay(v)) return { error: `${k} must be a real date like 2026-11-30.` };
  const view = s('view') || 'dispatch';
  if (view !== 'dispatch' && view !== 'article') return { error: 'view must be "dispatch" or "article".' };
  const ext = src.extended;
  if (ext != null && typeof ext !== 'boolean') return { error: 'extended must be true or false.' };
  const open = o.open == null ? [] : o.open;
  if (!Array.isArray(open) || open.length > MAX_OPEN || open.some((v: unknown) => typeof v !== 'string' || v.length > 100))
    return { error: `open must be a list of up to ${MAX_OPEN} SKUs.` };
  const offset = Number(o.offset ?? 0), limit = Number(o.limit ?? MAX_LIMIT);
  if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { error: `limit must be 1 to ${MAX_LIMIT}.` };
  return { q: { status, q: s('q'), d1, d2, brand: s('brand').trim(), account, age, extended: ext !== false, view, open: open.map((v: string) => v.trim().toUpperCase()), offset, limit } };
}

const fin = (n: number): number => { if (!Number.isFinite(n)) throw new Error('a figure on the screen is not a number, so nothing is shown'); return n; };

function dispatchOut(c: Ctx, x: Item, lanes: boolean) {
  const r = x.r, m = c.master.get(String(r.sku == null ? '' : r.sku).trim().toUpperCase()) || null, days = fbaStale(r, c.now);
  return {
    id: rowId(r), date: r.date || String(r.createdAt || '').slice(0, 10), sku: String(r.sku == null ? '' : r.sku).trim().toUpperCase(),
    item: { brand: m ? String(m.brand || '').trim() : '', articleType: m?.articleType || '', subtype: m?.subtype || '', color: m?.color || '', size: m?.size || '', inMaster: !!m },
    status: x.s.st, pill: x.s.st === 'accepted' && days >= FBA_OLD_DAYS ? 'old' : x.s.st, staleDays: days, qty: fin(x.s.qty), open: fin(x.s.open), returned: fin(x.s.returned),
    issuedFor: r.issuedFor || '', account: accountOf(r), handoverTo: r.handoverTo || '', reason: r.reason || '', noOrderWhy: r.noOrderWhy || '',
    createdBy: r.createdBy || '', createdAt: r.createdAt || '', acceptedAt: r.fbaAcceptedAt || '', acceptedBy: r.fbaAcceptedBy || '',
    shipment: r.fbaShipment || '', shipDate: r.fbaShipDate || (r.fbaShippedAt ? String(r.fbaShippedAt).slice(0, 10) : ''), shippedAt: r.fbaShippedAt || '', shippedBy: r.fbaShippedBy || '',
    listId: r.fbaListId || '', lanes: lanes ? lanesOf(c, r) : null, orders: dispatchParts(r), age: ageOf(c, r),
  };
}

function listOut(id: string, l: Row, now: number) {
  const shipped = l.status === 'shipped';
  const lines = Object.values(l.lines && typeof l.lines === 'object' ? l.lines : {}).filter(v => v && typeof v === 'object').map((v: any) =>
    ({ sku: v.sku || '', qty: Number(v.qty) || 0, ...(shipped ? { shipped: Number(v.shipped) || 0 } : { packed: Number(v.packed) || 0 }) }));
  return { id, title: `${LANE_NAMES[String(l.lane)] || ''} · ${l.account || ''}`, status: l.status, account: l.account || '', lane: l.lane || '', by: l.by || '', at: l.at || '',
    shipment: l.shipment || '', shipDate: l.shipDate || '', shippedAt: l.shippedAt || '', shippedBy: l.shippedBy || '',
    packable: packable(l), shippable: shippable(l, now), claimLive: listClaimLive(l, now), lines };
}

export interface Snapshot { all: Row[]; masterRows: Row[]; master: Map<string, Row>; sales: Map<string, Row>; salesError: string; set: Row; at: number }

/** The plain registers into what the screen holds. Throws a plain-words Error on a register that cannot be read. */
export function snapshotFrom(data: Record<string, unknown>, at: number): Snapshot {
  const led = data.pt_fgiLedger;
  if (led != null && typeof led !== 'object') throw new Error('the Finished Goods ledger (pt_fgiLedger) is not a list');
  const all = fbaAll(ptList(led));
  if (all.length > MAX_FBA_ROWS) throw new Error(`the ledger holds ${all.length} FBA movements, more than the ${MAX_FBA_ROWS} this read works on`);
  const mdb = data.pt_masterDB;
  if (mdb != null && typeof mdb !== 'object') throw new Error('the Master Database (pt_masterDB) is not a list');
  const masterRows = ptList(mdb);
  let salesRows: Row[] = [], salesError = '';
  const so = data.pt_salesOrders;
  if (so === undefined) salesError = 'The sales orders were not read';
  else if (so != null && typeof so !== 'object') salesError = 'The sales orders are not a list';
  else salesRows = ptList(so);
  const set = data.pt_fgiSettings && typeof data.pt_fgiSettings === 'object' && !Array.isArray(data.pt_fgiSettings) ? data.pt_fgiSettings as Row : {};
  return { all, masterRows, master: masterIndex(masterRows), sales: salesIndex(salesRows), salesError, set, at };
}

/** The answer for one question (renderFba without the DOM). Throws a plain-words Error when a figure is broken. */
export function buildFbaDispatch(snap: Snapshot, q: FbaQuery, now: number) {
  const c: Ctx = { master: snap.master, masterRows: snap.masterRows, sales: snap.sales, now, today: dTodayIndia(now) };
  const f: Filters = q;
  const rows = fbaRows(c, snap.all, f);
  const k = kpis(snap.all, now);
  const lanes = q.extended;
  const sought = lanes ? searchNote(c, snap.all, q.q, rows) : '';
  const base = {
    kpis: k, brands: lanes ? brandList(c, snap.all) : [], history: k.sheet, notReturned: fin(rows.reduce((t, x) => t + x.s.open, 0)),
    sought, salesNote: lanes && snap.salesError ? `${snap.salesError}, so Air / Sea comes from the order number alone.` : '',
    chips: lanes ? { ages: ageChips(c, fbaRows(c, snap.all, f, { status: 'accepted', age: '' }), f), accounts: accountChips(fbaRows(c, snap.all, f, { status: 'accepted', account: '' }), f) } : null,
  };
  const set = snap.set;
  const lists = {
    waiting: waitingLists(set).slice(0, MAX_LISTS).map(([id, l]) => listOut(id, l, now)),
    recentlyShipped: recentlyShipped(set, now).slice(0, MAX_LISTS).map(([id, l]) => listOut(id, l, now)),
  };
  if (q.view === 'dispatch' || !lanes) {
    return { ...base, lists, total: rows.length, rows: rows.slice(q.offset, q.offset + q.limit).map(x => dispatchOut(c, x, lanes)) };
  }
  const arts = articles(rows), cols = columnsOf(arts), openSet = new Set(q.open);
  const totals: Record<string, number> = {};
  for (const [key] of cols) totals[key] = fin(arts.reduce((n, a) => n + (a as any)[key], 0));
  return { ...base, lists, view: 'article' as const, total: arts.length, columns: cols.map(([key, label]) => ({ key, label })), totals,
    articles: arts.slice(q.offset, q.offset + q.limit).map(a => {
      const m = c.master.get(a.sku) || null;
      return { sku: a.sku, brand: m ? String(m.brand || '') : '', item: m ? String(m.subtype || m.articleType || '') : '', color: m?.color || '', size: m?.size || '', inMaster: !!m,
        ...Object.fromEntries(FIGURES.map(([key]) => [key, fin((a as any)[key])])), lanes: articleLanes(c, a), dispatches: a.items.length,
        items: openSet.has(a.sku) ? a.items.slice(0, FBA_LIST_LIMIT).map(x => dispatchOut(c, x, true)) : undefined };
    }) };
}

export interface FbaDispatchDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  now?: () => number;
  maxAgeMs?: number;
  refreshMs?: number;
}

export class FbaDispatchService {
  private d: FbaDispatchDeps;
  private snap: Snapshot | null = null;
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: FbaDispatchDeps) { this.d = d; }
  private clock = () => (this.d.now || Date.now)();

  private async refresh(): Promise<void> {
    const failed = await this.d.cache.refresh();
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    this.snap = snapshotFrom({ ...this.d.cache.data }, this.clock());
  }

  /** The registers, read again when older than maxAgeMs (default 30 s). Two requests at once share one refresh; a refresh that
   *  takes longer than refreshMs is given up. A failed refresh throws: an older copy is never served. */
  private async current(): Promise<Snapshot> {
    const now = this.clock(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.snap || now - this.snap.at > max) {
      if (!this.running) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const limit = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('the registers took too long to read')), this.d.refreshMs ?? REFRESH_MS); });
        this.running = Promise.race([this.refresh(), limit]).then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 200); this.snap = null; })
          .finally(() => { clearTimeout(timer); this.running = null; });
      }
      await this.running;
      if (this.lastError) throw new Error('FBA Dispatch could not be worked out because the registers could not be read just now (' + this.lastError + '). Try again in a minute.');
    }
    if (!this.snap) throw new Error('FBA Dispatch is not ready yet: ' + (this.lastError || 'still reading'));
    return this.snap;
  }

  /** One page of the dispatch list (or article table). Never throws. The second argument (who is asking) is not used: nothing here depends on it. */
  async query(raw: unknown, _who?: unknown) {
    try {
      const chk = checkFbaQuery(raw);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const snap = await this.current();
      const a = buildFbaDispatch(snap, chk.q, this.clock());
      return { ok: true as const, at: new Date(snap.at).toISOString(), staleDays: FBA_STALE_DAYS, claimMs: FBL_CLAIM_MS, offset: chk.q.offset, ...a };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
