/* PRINTER ALLOCATION, ANSWERED BY THE SERVER (Dec). The screen (key palloc, Replenish-App/src/app/vendors/printing/) downloads the
 * printers, the vendor master, every vendor order and the block records, then works out in the browser what each printer can do
 * in a month (palCapacity: tables x the floor's rate, or their own best month) and how the colour groups spread over them
 * (palPlan). Here the server keeps those registers (registers-cache) and runs the same rule through the pure port
 * rules-biz/printer-capacity.ts (no page code is loaded). Read only.
 *
 * WHAT IS NOT HERE: how many pieces each colour group still has to make (g.toMake, g.now). The page takes that from the order
 * book (ordLines().pendingMake), which this read does not rebuild. The screen sends it with the question (query.groups); without
 * it the answer is the printers' capacity and no plan rows.
 *
 * The month: capacity is judged "as of" a month (default: this one). This month's deliveries are scaled up to a full month as
 * the page does (and not in its first 7 days); a past month is judged as complete. A future month is refused.
 *
 * Fresh enough: worked out again when older than maxAgeMs (default 30 s); two requests at once share one refresh; a failed
 * refresh keeps answering the last good registers and says why (stale). */

import { palCapacity, palDelivered, palPlan, palNum, palRateShared, palVendorOf } from '../rules-biz/printer-capacity.ts';
import type { Printer, Vendor, VendorOrder, CapacityContext, PlanGroup, DeliveredMap } from '../rules-biz/printer-capacity.ts';
import type { RegistersCache } from '../registers-cache.ts';

/** Every register this read needs: the printers, the vendor master (inside pt_masters), vendor orders (deliveries), and the
 *  two block records (what a design needs, what a printer holds). */
export const printerAllocationPaths: string[] = ['pt_printers', 'pt_masters', 'pt_vendorOrders', 'pt_blockHave', 'pt_blockNeed'];

export const MAX_PRINTERS = 200;
export const MAX_GROUPS = 300;
const MAX_NAMES = 50, MAX_DESIGNS = 500, MAX_TEXT = 120, MAX_ANSWER_CHARS = 2_000_000, MAX_PCS = 1e9;
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

export interface PaGroupIn { name: string; toMake: number; now: string[]; designs: string[] }
export interface PaQuery { month: string; printer: string; groups: PaGroupIn[]; limit: number }
type Obj = Record<string, any>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);

/** The question as the screen asks it, or a plain reason it cannot be answered. Pure. */
export function checkQuery(x: unknown): { q: PaQuery } | { error: string } {
  if (x != null && !isObj(x)) return { error: 'The question must be a JSON object.' };
  const o: Obj = (x as Obj) || {};
  const month = o.month == null ? '' : o.month;
  if (typeof month !== 'string' || (month !== '' && !MONTH.test(month))) return { error: 'month must look like 2026-12 (or be left out for this month).' };
  const printer = o.printer == null ? '' : o.printer;
  if (typeof printer !== 'string') return { error: 'printer must be text (a printer name or key).' };
  if (printer.length > MAX_TEXT) return { error: 'The printer name is too long.' };
  const limit = o.limit == null ? MAX_PRINTERS : Number(o.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PRINTERS) return { error: `limit must be a whole number from 1 to ${MAX_PRINTERS}.` };
  const gin = o.groups == null ? [] : o.groups;
  if (!Array.isArray(gin)) return { error: 'groups must be a list.' };
  if (gin.length > MAX_GROUPS) return { error: `Too many groups (most ${MAX_GROUPS}).` };
  const seen = new Set<string>();
  const groups: PaGroupIn[] = [];
  for (let i = 0; i < gin.length; i++) {
    const g = gin[i];
    const at = `group ${i + 1}`;
    if (!isObj(g)) return { error: `${at} must be an object with a name and toMake.` };
    if (typeof g.name !== 'string' || !g.name.trim() || g.name.length > MAX_TEXT) return { error: `${at} needs a name (up to ${MAX_TEXT} letters).` };
    if (seen.has(g.name)) return { error: `${at}: the name "${g.name}" is used twice.` };
    seen.add(g.name);
    const toMake = typeof g.toMake === 'number' ? g.toMake : Number.NaN;
    if (!Number.isFinite(toMake) || toMake < 0 || toMake > MAX_PCS) return { error: `${at}: toMake must be a number from 0 to ${MAX_PCS}.` };
    const names = g.now == null ? [] : g.now, designs = g.designs == null ? [] : g.designs;
    const textList = (l: unknown, max: number) => Array.isArray(l) && l.length <= max && l.every(s => typeof s === 'string' && s.length <= MAX_TEXT);
    if (!textList(names, MAX_NAMES)) return { error: `${at}: now must be a list of printer names (at most ${MAX_NAMES}).` };
    if (!textList(designs, MAX_DESIGNS)) return { error: `${at}: designs must be a list of design keys (at most ${MAX_DESIGNS}).` };
    groups.push({ name: g.name, toMake, now: names as string[], designs: designs as string[] });
  }
  return { q: { month, printer: printer.trim().toLowerCase(), groups, limit } };
}

/** The registers as plain lists, or a plain reason one has a shape that cannot be read. */
export interface PaRegisters {
  printers: Printer[];
  vendors: Vendor[];
  orders: VendorOrder[];
  have: Record<string, Record<string, unknown>>;
  need: Record<string, unknown>;
}

const listOf = (x: unknown): unknown[] => (Array.isArray(x) ? x : isObj(x) ? Object.values(x) : []);

/** Shape check of the five registers (null/missing = empty). Pure; throws an Error with a plain sentence. */
export function readRegisters(data: Record<string, unknown>): PaRegisters {
  const bad = (name: string, why: string): never => { throw new Error(`${name} cannot be read: ${why}`); };
  const printersRaw = data.pt_printers ?? null;
  if (printersRaw != null && !isObj(printersRaw)) bad('pt_printers', 'expected a record of printers');
  const printers: Printer[] = [];
  for (const [key, v] of Object.entries((printersRaw as Obj) || {})) {
    if (v == null) continue;
    if (!isObj(v)) bad('pt_printers', `printer ${key} is not a record`);
    printers.push(Object.assign({ key }, v) as Printer);   // as the page: a "key" inside the record wins
  }
  printers.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));

  const masters = data.pt_masters ?? null;
  if (masters != null && !isObj(masters)) bad('pt_masters', 'expected a record of masters');
  const vraw = (masters as Obj | null)?.vendor ?? null;
  if (vraw != null && typeof vraw !== 'object') bad('pt_masters', 'the vendor list is not a list');
  const vendors = listOf(vraw).filter((v): v is Obj => isObj(v) && v.active !== false) as Vendor[];

  const ordersRaw = data.pt_vendorOrders ?? null;
  if (ordersRaw != null && !isObj(ordersRaw)) bad('pt_vendorOrders', 'expected vendor code, then orders');
  const orders: VendorOrder[] = [];
  for (const [code, list] of Object.entries((ordersRaw as Obj) || {})) {
    if (list == null) continue;
    if (typeof list !== 'object') bad('pt_vendorOrders', `vendor ${code} has no orders list`);
    for (const o of Object.values(list as Obj)) if (isObj(o)) orders.push(Object.assign({ vendorCode: code }, o) as VendorOrder);
  }

  const haveRaw = data.pt_blockHave ?? null;
  if (haveRaw != null && !isObj(haveRaw)) bad('pt_blockHave', 'expected printer, then design');
  const have: Record<string, Record<string, unknown>> = {};
  for (const [k, m] of Object.entries((haveRaw as Obj) || {})) if (isObj(m)) have[k] = m;

  const needRaw = data.pt_blockNeed ?? null;
  if (needRaw != null && !isObj(needRaw)) bad('pt_blockNeed', 'expected a record with a map of designs');
  const nmap = (needRaw as Obj | null)?.map ?? null;
  if (nmap != null && !isObj(nmap)) bad('pt_blockNeed', 'the map of designs is not a record');
  return { printers, vendors, orders, have, need: (nmap as Obj) || {} };
}

const monthOf = (d: Date) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
const dayOf = (d: Date) => monthOf(d) + '-' + String(d.getDate()).padStart(2, '0');

/** "Today" for capacity as of a month: now for this month, the month's last day for a past month, a refusal for a future one. */
export function todayFor(month: string, now: Date): Date | string {
  const here = monthOf(now);
  if (!month || month === here) return now;
  if (month > here) return 'month cannot be in the future (this month is ' + here + ').';
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(y, m, 0, 12);          // last day of that month
}

export type PaAnswer = { ok: true; [k: string]: unknown } | { ok: false; error: string };

/** The answer from plain registers: printers with capacity (and how it is known), the plan over the groups sent, totals.
 *  No cache, no clock of its own: "now" is passed in. Pure; never throws. */
export function buildPrinterAllocation(regs: PaRegisters, q: PaQuery, now: Date): PaAnswer {
  try {
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return { ok: false, error: 'The server clock gave no date.' };
    const today = todayFor(q.month, now);
    if (typeof today === 'string') return { ok: false, error: today };
    const month = q.month || monthOf(today);
    const delivered: DeliveredMap = palDelivered(regs.orders);
    const ctx: CapacityContext = { printers: regs.printers, vendors: regs.vendors, delivered, today };
    const shared = palRateShared(ctx);

    const designsOf = new Map(q.groups.map(g => [g.name, g.designs] as [string, string[]]));
    const blocksHave = (key: string, group: string): number =>
      (designsOf.get(group) || []).reduce((s, d) => s + palNum((regs.have[key] || {})[d]), 0);
    const groups: PlanGroup[] = q.groups.map(g => ({ name: g.name, toMake: g.toMake, now: g.now }));
    const plan = palPlan(groups, ctx, blocksHave);

    const rows = regs.printers.map(p => {
      const key = String(p.key ?? '');
      const cap = plan.cap.get(key) || palCapacity(p, ctx, shared);
      const code = palVendorOf(p, regs.vendors);
      const free = plan.free.get(key), load = plan.load.get(key);
      return { key, name: String(p.name || ''), active: p.active !== false, tables: palNum(p.tables), vendorCode: code,
        groups: Array.isArray(p.groups) ? (p.groups as unknown[]).map(String) : [],
        cap, deliveredMonth: Math.round(palNum(code ? delivered.get(code)?.get(month) : 0)),
        load: load ?? null, free: free ?? null,
        loadPct: load != null && cap.pcs > 0 ? Math.round((load / cap.pcs) * 100) : null };
    });

    /* A broken result is refused, never shown: every number finite, nothing planned beyond capacity, every group's pieces
     * either placed or short. */
    for (const r of rows) {
      if (!Number.isFinite(r.cap.pcs) || r.cap.pcs < 0) throw new Error(`the capacity of ${r.name || r.key} came out as ${r.cap.pcs}`);
      if (r.load != null && r.load > r.cap.pcs + 1e-6) throw new Error(`${r.name || r.key} was given more than it can do`);
    }
    const planRows = plan.rows.map(r => ({ group: r.group, short: r.short, unassigned: r.unassigned,
      picks: r.picks.map(pk => {
        const ds = designsOf.get(r.group) || [];
        const have = blocksHave(pk.key, r.group), need = ds.reduce((s, d) => s + palNum(regs.need[d]), 0);
        return { key: pk.key, name: pk.name, pcs: pk.pcs, need, have, gap: Math.max(0, need - have) };
      }) }));
    q.groups.forEach((g, i) => {
      const r = planRows[i];
      const placed = (r?.picks || []).reduce((s, pk) => s + pk.pcs, 0);
      if (!r || Math.abs(placed + r.short - Math.round(g.toMake)) > 1e-6) throw new Error(`group ${g.name}: pieces placed and short do not add up`);
    });

    const shown = (q.printer ? rows.filter(r => r.key.toLowerCase() === q.printer || r.name.toLowerCase() === q.printer) : rows).slice(0, q.limit);
    if (q.printer && !shown.length) return { ok: false, error: `No printer called "${q.printer}".` };
    const shownKeys = new Set(shown.map(r => r.key));
    const planShown = q.printer ? planRows.filter(r => r.picks.some(pk => shownKeys.has(pk.key))) : planRows;
    const act = rows.filter(r => r.active);
    const out = { ok: true as const, month, today: dayOf(today), sharedPerTable: Math.round(shared),
      totals: { printers: rows.length, active: act.length, capacity: act.reduce((s, r) => s + r.cap.pcs, 0),
        load: act.reduce((s, r) => s + (r.load || 0), 0), short: planRows.reduce((s, r) => s + r.short, 0) },
      printers: shown, truncated: !q.printer && rows.length > shown.length, plan: planShown };
    if (JSON.stringify(out).length > MAX_ANSWER_CHARS) return { ok: false, error: 'The answer is too large; ask for one printer or fewer groups.' };
    return out;
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message || e).slice(0, 300) };
  }
}

export interface PrinterAllocationDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  now?: () => number;
  maxAgeMs?: number;
  /** Optional: the colour groups worked out by the server (printer-allocation-groups.ts), used only when the question sends none.
   *  Without it the old behaviour stays: no groups sent = capacity only. */
  groups?: () => Promise<PaGroupIn[]>;
}

/** Shape check of groups the server worked out (not typed by a person, so the page-sized limits of checkQuery do not apply). */
export function checkProvidedGroups(g: unknown): string {
  if (!Array.isArray(g)) return 'the groups are not a list';
  if (g.length > MAX_GROUPS) return `too many groups (${g.length}, most ${MAX_GROUPS})`;
  const seen = new Set<string>();
  for (const x of g) {
    if (!isObj(x) || typeof x.name !== 'string' || !x.name.trim() || seen.has(x.name)) return 'a group has no name, or a name used twice';
    seen.add(x.name);
    if (typeof x.toMake !== 'number' || !Number.isFinite(x.toMake) || x.toMake < 0 || x.toMake > MAX_PCS) return `group ${x.name}: toMake is not a number from 0 to ${MAX_PCS}`;
    const text = (l: unknown) => Array.isArray(l) && l.every(s => typeof s === 'string');
    if (!text(x.now) || !text(x.designs)) return `group ${x.name}: now/designs must be lists of text`;
  }
  return '';
}

export class PrinterAllocationService {
  private d: PrinterAllocationDeps;
  private regs: PaRegisters | null = null;
  private at = 0;
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: PrinterAllocationDeps) { this.d = d; }

  private async refresh(): Promise<void> {
    const failed = await this.d.cache.refresh();
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    this.regs = readRegisters({ ...this.d.cache.data });
    this.at = (this.d.now || Date.now)();
  }

  /** The registers, read again when older than maxAgeMs (30 s). Throws only when there are no good registers at all. */
  private async current() {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.regs || now - this.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 200); })
        .finally(() => { this.running = null; });
      await this.running;
    }
    if (!this.regs) throw new Error('Printer Allocation is not ready yet: ' + (this.lastError || 'still reading'));
    return { regs: this.regs, at: this.at, stale: this.lastError };
  }

  /** Never throws: a failure is { ok: false, error }. A failed refresh after a good one answers the last good registers, marked stale. */
  async query(raw: unknown): Promise<PaAnswer> {
    try {
      const chk = checkQuery(raw);
      if ('error' in chk) return { ok: false, error: chk.error };
      const cur = await this.current();
      let q = chk.q, groupsFrom: 'query' | 'server' | 'none' = q.groups.length ? 'query' : 'none', groupsError: string | undefined;
      if (!q.groups.length && this.d.groups) {      // the page sent none: the server works them out; if it cannot, capacity only and say why
        try {
          const g = await this.d.groups();
          const bad = checkProvidedGroups(g);
          if (bad) throw new Error(bad);
          q = { ...q, groups: g }; groupsFrom = 'server';
        } catch (e: any) { groupsError = String(e?.message || e).slice(0, 200); }
      }
      const ans = buildPrinterAllocation(cur.regs, q, new Date((this.d.now || Date.now)()));
      if (!ans.ok) {
        if (groupsFrom !== 'server') return ans;
        // the server's own groups made a broken or too large answer: fall back to capacity only rather than refuse the whole question
        const cap = buildPrinterAllocation(cur.regs, { ...q, groups: [] }, new Date((this.d.now || Date.now)()));
        if (!cap.ok) return cap;
        return { ...cap, at: new Date(cur.at).toISOString(), stale: cur.stale || undefined, groupsFrom: 'none', groupsError: ans.error };
      }
      return { ...ans, at: new Date(cur.at).toISOString(), stale: cur.stale || undefined, groupsFrom, groupsError };
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
