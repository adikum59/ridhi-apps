/**
 * PRINTER CAPACITY - pieces a printer can do in a month, and how loaded the plan makes them.
 *
 * A pure copy of the page rule in Replenish-App/src/app/vendors/printing/printer-capacity.js
 * (palYm, palMonthPart, palVendorOf, palDelivered, palRateOf, palRateShared, palCapacity,
 * palPlan, palPrinterSave guard). Same rounding, same edge cases. Nothing here reads a clock or
 * a database: "today", the printers, vendors and vendor orders are all passed in.
 */

export const PAL_STRETCH_FROM = 7;

export interface Printer {
  key?: string;
  name?: string;
  tables?: unknown;
  pcsMonth?: unknown;
  vendorCode?: unknown;
  groups?: unknown;
  active?: unknown;
}
export interface Vendor { name?: unknown; desc?: unknown; code?: unknown }
export interface Delivery { qty?: unknown; at?: unknown; date?: unknown; on?: unknown }
export interface VendorOrder { vendorCode?: unknown; lines?: unknown }

export interface OwnRate { perTable: number; pcs: number; month: string; partMonth: boolean; months: number }
export interface Capacity {
  pcs: number;
  from: 'tables' | 'own' | 'typed';
  perTable: number;
  proven: number;
  tables: number;
  months: number;
  month?: string;
  partMonth?: boolean;
}
export type DeliveredMap = Map<string, Map<string, number>>;

/** parseFloat, or 0 when that is not a finite number (same as the page's palNum). */
export function palNum(v: unknown): number {
  const n = parseFloat(v as string);
  return Number.isFinite(n) ? n : 0;
}

/** A delivery date, ISO or day-first, as "YYYY-MM"; '' when it cannot be read. */
export function palYm(v: unknown): string {
  const t = String(v == null ? '' : v).trim();
  let m = t.match(/^(\d{4})-(\d{2})/);
  if (m) return m[1] + '-' + m[2];
  m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  return m ? m[3] + '-' + String(m[2]).padStart(2, '0') : '';
}

function validToday(today: unknown): Date {
  if (today instanceof Date && Number.isFinite(today.getTime())) return today;
  throw new Error('Printer capacity needs a valid "today" date to work out the current month.');
}

/** How much of the month "ym" has gone by "today"; 1 for any other month, never 0. */
export function palMonthPart(ym: string, today: Date): number {
  const now = validToday(today);
  const here = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
  if (ym !== here) return 1;
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return Math.max(1, now.getDate()) / days;
}

const norm = (x: unknown): string => String(x || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');

/** The vendor code of a printer: the linked code, else the first vendor whose name/desc/code matches. */
export function palVendorOf(p: Printer | null | undefined, vendors: readonly Vendor[] = []): string {
  if (!p) return '';
  const code = String(p.vendorCode || '').trim().toUpperCase();
  if (code) return code;
  const want = norm(p.name);
  if (!want) return '';
  const list: readonly Vendor[] = Array.isArray(vendors) ? vendors : [];
  const hit = list.find(v => !!v && (norm(v.name) === want || norm(v.desc) === want || norm(v.code) === want));
  return hit ? String(hit.code || '').toUpperCase() : '';
}

/** Array, or the values of an object, or nothing (the page's voLines / voDels shape). */
function listOf(x: unknown): unknown[] {
  if (Array.isArray(x)) return x;
  if (x && typeof x === 'object') return Object.values(x as Record<string, unknown>);
  return [];
}

/** Vendor code -> month -> pieces the printer said they delivered (raw qty). */
export function palDelivered(orders: readonly VendorOrder[] | null | undefined): DeliveredMap {
  const map: DeliveredMap = new Map();
  const src: readonly VendorOrder[] = Array.isArray(orders) ? orders : [];
  src.forEach(o => {
    const code = String((o && o.vendorCode) || '').toUpperCase();
    if (!code) return;
    listOf(o.lines).forEach(l => {
      const line = (l || {}) as { deliveries?: unknown };
      listOf(line.deliveries).forEach(dRaw => {
        const d = dRaw as Delivery | null;
        const q = palNum(d && d.qty);
        if (!(q > 0) || !d) return;
        const k = palYm(d.at || d.date || d.on);
        if (!k) return;
        let m = map.get(code);
        if (!m) { m = new Map(); map.set(code, m); }
        m.set(k, palNum(m.get(k)) + q);
      });
    });
  });
  return map;
}

export interface CapacityContext {
  printers: readonly Printer[];
  vendors?: readonly Vendor[];
  delivered: DeliveredMap;
  today: Date;
}

/** The printer's own best month, per table. null when it cannot be measured. */
export function palRateOf(p: Printer | null | undefined, ctx: CapacityContext): OwnRate | null {
  const today = validToday(ctx.today);
  const tables = palNum(p && p.tables);
  const code = palVendorOf(p, ctx.vendors);
  const months = code ? ctx.delivered.get(code) : undefined;
  if (!tables || !months || !months.size) return null;
  let best = 0, bestMonth = '', part = false;
  const early = today.getDate() < PAL_STRETCH_FROM;
  months.forEach((pcs, ym) => {
    const share = palMonthPart(ym, today);
    const full = share < 1 && early ? pcs : pcs / share;
    if (full > best) { best = full; bestMonth = ym; part = share < 1; }
  });
  if (!(best > 0)) return null;
  return { perTable: best / tables, month: bestMonth, partMonth: part, months: months.size, pcs: best };
}

/** Median per-table rate over ALL printers (inactive too); upper middle on an even count; 0 if none. */
export function palRateShared(ctx: CapacityContext): number {
  const list: readonly Printer[] = Array.isArray(ctx.printers) ? ctx.printers : [];
  const all: number[] = list.map(p => palRateOf(p, ctx)).filter((r): r is OwnRate => !!r)
    .map(r => r.perTable).sort((a, b) => a - b);
  if (!all.length) return 0;
  return all[Math.floor(all.length / 2)] as number;
}

/** What this printer can do in a month and how we know. "shared" may be passed in to save work. */
export function palCapacity(p: Printer | null | undefined, ctx: CapacityContext, shared?: number): Capacity {
  const tables = palNum(p && p.tables);
  const own = palRateOf(p, ctx);
  const sh = typeof shared === 'number' && Number.isFinite(shared) ? shared : palRateShared(ctx);
  const byTables = tables > 0 && sh > 0 ? tables * sh : 0;
  const proven = own ? own.pcs : 0;
  if (byTables || proven) {
    return {
      pcs: Math.round(Math.max(byTables, proven)), from: byTables >= proven ? 'tables' : 'own',
      perTable: sh, proven: Math.round(proven), tables,
      months: own ? own.months : 0, month: own ? own.month : '', partMonth: !!(own && own.partMonth),
    };
  }
  return { pcs: Math.round(palNum(p && p.pcsMonth)), from: 'typed', perTable: 0, proven: 0, tables, months: 0 };
}

/* ---------------- load and free (palPlan) ---------------- */

export interface PlanGroup { name: string; toMake: unknown; now?: readonly string[] }
export interface PlanPick { key: string; name: string; pcs: number }
export interface PlanRow { group: string; picks: PlanPick[]; short: number; unassigned: boolean }
export interface PlanResult {
  rows: PlanRow[];
  free: Map<string, number>;
  load: Map<string, number>;
  cap: Map<string, Capacity>;
}

const takesGroup = (p: Printer, g: PlanGroup): boolean =>
  (Array.isArray(p.groups) ? (p.groups as unknown[]) : []).indexOf(g.name) >= 0;

/**
 * Spread each group's pieces over the active printers given that group. Groups are taken in the
 * order passed (the page's palGroups order). blocksHave(printerKey, groupName) > 0 adds 2 to the score.
 */
export function palPlan(
  groups: readonly PlanGroup[],
  ctx: CapacityContext,
  blocksHave: (key: string, group: string) => number = () => 0,
): PlanResult {
  const all: readonly Printer[] = Array.isArray(ctx.printers) ? ctx.printers : [];
  const printers = all.filter(p => !!p && p.active !== false);
  const shared = palRateShared(ctx);
  const keyOf = (p: Printer): string => String(p.key ?? '');
  const cap = new Map<string, Capacity>(printers.map(p => [keyOf(p), palCapacity(p, ctx, shared)] as [string, Capacity]));
  const free = new Map<string, number>(printers.map(p => [keyOf(p), palNum((cap.get(keyOf(p)) as Capacity).pcs)] as [string, number]));
  const score = (p: Printer, g: PlanGroup): number =>
    ((g.now || []).indexOf(String(p.name)) >= 0 ? 4 : 0) + (palNum(blocksHave(keyOf(p), g.name)) > 0 ? 2 : 0);
  const rows: PlanRow[] = (Array.isArray(groups) ? groups : []).map(g => {
    let left = Math.round(palNum(g.toMake));
    const picks: PlanPick[] = [];
    const mine = printers.filter(p => takesGroup(p, g));
    if (left > 0 && mine.length) {
      const order = mine.slice().sort((a, b) =>
        (score(b, g) - score(a, g))
        || (palNum(free.get(keyOf(b))) - palNum(free.get(keyOf(a))))
        || String(a.name || '').localeCompare(String(b.name || '')));
      for (const p of order) {
        if (left <= 0) break;
        const can = Math.max(0, palNum(free.get(keyOf(p))));
        if (can <= 0) continue;
        const take = Math.min(can, left);
        picks.push({ key: keyOf(p), name: String(p.name || ''), pcs: take });
        free.set(keyOf(p), can - take);
        left -= take;
      }
    }
    return { group: g.name, picks, short: left, unassigned: !printers.some(p => takesGroup(p, g)) };
  });
  const load = new Map<string, number>(printers.map(p => [keyOf(p), 0] as [string, number]));
  rows.forEach(r => r.picks.forEach(pk => load.set(pk.key, palNum(load.get(pk.key)) + pk.pcs)));
  return { rows, free, load, cap };
}

/* ---------------- save guard (palPrinterSave) ---------------- */

export type SaveCheck = { ok: true; tables: number; pcsMonth: number } | { ok: false; error: string };

export function palPrinterSaveCheck(tablesIn: unknown, pcsMonthIn: unknown): SaveCheck {
  const tables = Math.max(0, Math.round(palNum(tablesIn)));
  const pcsMonth = Math.max(0, Math.round(palNum(pcsMonthIn)));
  if (!tables && !pcsMonth) {
    return { ok: false, error: 'Put in how many tables this printer has — the capacity is worked out from that and what '
      + 'they have delivered. If they have never delivered anything, type a capacity instead.' };
  }
  return { ok: true, tables, pcsMonth };
}
