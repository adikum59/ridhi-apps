/* DEMAND: RFD FABRIC OUT (screen key fldem), ANSWERED BY THE SERVER. Read only.
 *
 * The page works out, per fabric, how many metres of ready-for-dyeing/printing cloth are on the shelf, how many are held for lines
 * already marked ready, and which waiting lines they cover (flowRfdCover, Replenish-App/src/app/flow/flow-demand.js). Here the
 * server does it with the pure port in rules-biz/rfd-cover.ts, with NO page code loaded.
 *
 * WHAT THIS FILE WORKS OUT ITSELF: the flow challans (pt_flowChallans) and the Cut-to-size records (pt_flowDemand/<line>/cutPc),
 * from the registers cache, and the cover itself (the port).
 * WHAT IT IS GIVEN (said, not hidden): two things have no pure port yet, so the caller hands them in as functions
 *   - lines(): the flow lines { r, s } as the page's flowRows() gives them (reads/flow.ts FlowReadService.current().rows does)
 *   - stock(): the stock figures the page takes from the Greige Desk and the old fabric ledger (see StockFeed)
 * Without either, query() says so in plain words; it never guesses. Never throws from query(). */

import type { RegistersCache } from '../registers-cache.ts';
import { rfdCover, rfdStock, clothOrder, lineReady, isWaiting, fabKey, R2, type CoverRow, type Cover, type StockResult } from '../rules-biz/rfd-cover.ts';

export const MAX_LIMIT = 600;            // lines in one answer
export const MAX_FABRICS = 1000;         // fabrics in one answer: a bigger set is refused, never cut off
const MAX_ROWS = 200_000;                // lines taken in at all

/** The registers this read needs in the cache. (The lines' own registers are the flow read's: reads/flow.ts flowSources.) */
export const rfdCoverPaths: string[] = ['pt_flowChallans', 'pt_flowDemand', 'pt_fabInvLedger', 'pt_gdTest', 'pt_rfdDecisions'];

/** What flowRfdStock takes from the Greige Desk and the old ledger, per fabric (keys are fabric names, any case). */
export interface StockFeed {
  /** The Greige Desk was read. false: no stock is known and every figure says so. */
  deskRead: boolean;
  /** Why the stock is not known, in words (only meaningful when deskRead is false). */
  note?: string;
  deskShelf?: Record<string, number>;                         // GD.rfdShelf(name)
  openedDay?: Record<string, string>;                         // GD.rfdOpened(name), ISO day
  ledgerMoves?: Record<string, { date: string; metres: number }[]>;   // old-ledger RFD moves, signed
  ledgerRfd?: Record<string, number>;                         // fabStockOf(name, 'RFD')
  ledgerStartDay?: Record<string, string>;                    // flowLedgerStart(name)
  ledgerFirstDay?: string;                                    // the fallback start day (first opening of any fabric)
}

export interface RfdQuery { fabric: string; order: string; offset: number; limit: number }

const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x);

/** The question as the screen asks it, or a plain reason it cannot be answered. */
export function checkQuery(x: any): { q: RfdQuery } | { error: string } {
  if (x != null && (typeof x !== 'object' || Array.isArray(x))) return { error: 'The question must be an object.' };
  for (const k of ['fabric', 'order']) {
    if (x?.[k] != null && typeof x[k] !== 'string') return { error: `${k} must be text.` };
  }
  const fabric = String(x?.fabric ?? '').trim(), order = String(x?.order ?? '').trim();
  if (fabric.length > 120) return { error: 'The fabric filter is too long.' };
  if (order.length > 60) return { error: 'The order filter is too long.' };
  const offset = Number(x?.offset ?? 0), limit = Number(x?.limit ?? MAX_LIMIT);
  if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { error: `limit must be 1 to ${MAX_LIMIT}.` };
  return { q: { fabric: fabKey(fabric), order: order.toUpperCase(), offset, limit } };
}

/* ---- Cut to size: flowCpActive, without the page. A line whose cloth is already off the shelf for cutting. ---- */
export function cpActiveOf(key: string, demand: unknown, challans: unknown, lineCut: (key: string) => boolean): boolean {
  const rec = isObj(demand) && isObj(demand[key]) ? demand[key].cutPc : null;
  if (!isObj(rec)) return false;
  if (rec.noPrint && (rec.status === 'cut' || lineCut(key))) return false;
  const chs: any[] = Array.isArray(challans) ? challans : isObj(challans) ? Object.values(challans) : [];
  if (rec.status === 'sending') {
    const written = chs.some(c => isObj(c) && !c.cancelled && c.fromCut === rec.no && String(c.at || '') >= String(rec.sendingAt || '')
      && Array.isArray(c.lines) && c.lines.some((l: any) => l && l.key === key));
    if (written) return false;
    return true;                                     // still sending, or 'cut' again after ten minutes: either way still in Cut to size
  }
  if (rec.status !== 'sent') return true;
  const ch = isObj(challans) ? challans[rec.challan] : chs.find(c => isObj(c) && (c.id === rec.challan || c.no === rec.challan));
  return !!(ch && ch.cancelled);                      // sent and the challan stands: gone from Cut to size
}

export interface LineOut { key: string; orderNo: string; orderDate: string; sku: string; name: string; need: number; avail: number; short: number; ready: boolean }
export interface FabricOut { name: string; stock: number; known: boolean; held: number; need: number; lines: number; free: number; short: number }
export interface CoverInput { rows: unknown; challans: unknown; demand: unknown; stock: unknown }
export type CoverAnswer =
  | { ok: true; stockKnown: boolean; stockNote?: string; skipped: number; totals: { fabrics: number; lines: number; shortLines: number; shortMetres: number };
      fabrics: FabricOut[]; total: number; offset: number; lines: LineOut[] }
  | { ok: false; error: string };

const lookup = <T,>(m: Record<string, T> | undefined, name: string): T | undefined => {
  if (!isObj(m)) return undefined;
  const k = fabKey(name);
  for (const [key, v] of Object.entries(m)) if (fabKey(key) === k) return v;
  return undefined;
};

/** The answer from plain registers. No cache, no page. A bad shape is { ok: false, error }, never a half answer. */
export function buildRfdCover(input: CoverInput, q: RfdQuery): CoverAnswer {
  try {
    if (!isObj(input)) return { ok: false, error: 'No registers were given.' };
    if (!Array.isArray(input.rows)) return { ok: false, error: 'The order lines are not a list, so the cover cannot be worked out.' };
    if (input.rows.length > MAX_ROWS) return { ok: false, error: 'There are too many order lines to work out at once.' };
    for (const [what, v] of [['challans', input.challans], ['Cut to size records', input.demand]] as const) {
      if (v != null && typeof v !== 'object') return { ok: false, error: `The ${what} register has a shape this read does not know.` };
    }
    const st = input.stock as StockFeed | null | undefined;
    if (!isObj(st) || typeof st.deskRead !== 'boolean') return { ok: false, error: 'The stock figures are missing or in a shape this read does not know.' };
    for (const k of ['deskShelf', 'openedDay', 'ledgerMoves', 'ledgerRfd', 'ledgerStartDay'] as const) {
      if (st[k] != null && !isObj(st[k])) return { ok: false, error: `The stock figures (${k}) are in a shape this read does not know.` };
    }

    const lineCutOf = new Map<string, boolean>();
    let skipped = 0;
    const rows: CoverRow[] = [];
    for (const x of input.rows as any[]) {
      if (!isObj(x) || !isObj(x.s) || typeof x.s.key !== 'string' || !x.s.key) { skipped++; continue; }
      lineCutOf.set(x.s.key, !!x.s.cut);
      rows.push({ r: isObj(x.r) ? x.r : {}, s: x.s as any });
    }
    for (const row of rows) row.cpActive = cpActiveOf(row.s.key, input.demand, input.challans, k => !!lineCutOf.get(k));

    const stockOf = (name: string): StockResult => rfdStock({
      name, deskRead: st.deskRead, deskShelf: lookup(st.deskShelf, name), openedDay: lookup(st.openedDay, name),
      ledgerMoves: lookup(st.ledgerMoves, name), ledgerRfd: lookup(st.ledgerRfd, name),
      ledgerStartDay: lookup(st.ledgerStartDay, name) ?? st.ledgerFirstDay, challans: input.challans,
    });
    const cover: Cover = rfdCover(rows, stockOf);

    const waiting = rows.filter(isWaiting).sort((a, b) => clothOrder(a.r, b.r));
    const wantF = q.fabric, wantO = q.order;
    const lines: LineOut[] = [];
    for (const { r, s } of waiting) {
      const c = cover.line[s.key]; if (!c) continue;
      const orderNo = String(r.orderNo ?? '');
      if (wantO && !orderNo.toUpperCase().includes(wantO)) continue;
      if (wantF && !fabKey(c.name).includes(wantF)) continue;
      lines.push({ key: s.key, orderNo, orderDate: String(r.orderDate ?? ''), sku: String(r.sku ?? ''), name: c.name, need: c.need, avail: c.avail, short: c.short, ready: lineReady(c) });
    }
    const named = new Set(lines.map(l => fabKey(l.name)));
    const fabrics: FabricOut[] = Object.entries(cover.fab)
      .filter(([k]) => (!wantF || k.includes(wantF)) && (!wantO || named.has(k)))
      .map(([, f]) => ({ name: f.name, stock: f.stock, known: f.known, held: R2(f.held), need: f.need, lines: f.lines, free: f.free, short: f.short }))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (fabrics.length > MAX_FABRICS) return { ok: false, error: `More than ${MAX_FABRICS} fabrics match; narrow it with the fabric filter.` };

    // refuse a broken result: every figure must be a real number
    for (const f of fabrics) for (const n of [f.stock, f.held, f.need, f.free, f.short]) if (!Number.isFinite(n)) return { ok: false, error: `The cover for ${f.name} did not come out as numbers, so it is not shown.` };
    for (const l of lines) for (const n of [l.need, l.avail, l.short]) if (!Number.isFinite(n)) return { ok: false, error: `The cover for line ${l.key} did not come out as numbers, so it is not shown.` };

    const shortLines = lines.filter(l => !l.ready);
    return { ok: true, stockKnown: st.deskRead, stockNote: st.deskRead ? undefined : (typeof st.note === 'string' ? st.note.slice(0, 300) : undefined), skipped,
      totals: { fabrics: fabrics.length, lines: lines.length, shortLines: shortLines.length, shortMetres: R2(shortLines.reduce((a, l) => a + l.short, 0)) },
      fabrics, total: lines.length, offset: q.offset, lines: lines.slice(q.offset, q.offset + q.limit) };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e).slice(0, 300) };
  }
}

export interface RfdCoverDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  now?: () => number;
  maxAgeMs?: number;
  /** the flow lines { r, s }, as flowRows() gives them */
  lines?: () => Promise<unknown>;
  /** the Greige Desk / old-ledger stock figures */
  stock?: () => Promise<unknown>;
}

export class RfdCoverService {
  private d: RfdCoverDeps;
  private input: CoverInput | null = null;
  private at = 0;
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: RfdCoverDeps) { this.d = d; }

  private async refresh(): Promise<void> {
    if (typeof this.d.lines !== 'function' || typeof this.d.stock !== 'function') {
      throw new Error('RFD cover is not available on the server yet: the order lines and the stock figures are not connected.');
    }
    const failed = await this.d.cache.refresh();
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    const data = (this.d.cache.data || {}) as Record<string, unknown>;
    const [rows, stock] = [await this.d.lines(), await this.d.stock()];
    const list = Array.isArray(rows) ? rows : isObj(rows) && Array.isArray((rows as any).rows) ? (rows as any).rows : null;
    if (!list) throw new Error('the order lines are not a list');
    this.input = { rows: list, challans: data.pt_flowChallans ?? null, demand: data.pt_flowDemand ?? null, stock };
    this.at = (this.d.now || Date.now)();
  }

  private async current() {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.input || now - this.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 200); })
        .finally(() => { this.running = null; });
      await this.running;
    }
    if (!this.input) throw new Error('RFD cover is not ready yet: ' + (this.lastError || 'still reading'));
    return { input: this.input, at: this.at, stale: this.lastError };
  }

  /** One page of lines plus the fabrics. Never throws: a failure is { ok: false, error }. */
  async query(raw: unknown) {
    try {
      const chk = checkQuery(raw);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const cur = await this.current();
      const ans = buildRfdCover(cur.input, chk.q);
      if (!ans.ok) return { ok: false as const, error: ans.error };
      return { ...ans, at: new Date(cur.at).toISOString(), stale: cur.stale || undefined };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
