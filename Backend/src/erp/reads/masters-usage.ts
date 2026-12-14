/* MASTERS: "IN RECORDS" AND THE RUFFLE RULE LIST, ANSWERED BY THE SERVER (screen key mst). Read only.
 *
 * The page (Replenish-App/src/app/masters/masters.js, renderMst / mstUsageIx / mstUsage / ruffleCombos / renderRuffleRules) downloads the
 * masters, the master database, Base Data (Job Work), Cutting and Press, and works out in the browser:
 *   - for every row of a master list (colour, size, article type, ...), HOW MANY existing records still say its text: the count of
 *     master-database rows, Job Work, Cutting and Press records that carry it ("would keep the old text if this row were renamed");
 *   - the cards (rows in use / retired) and the list itself (filter, sort, the parent of a subtype, the width note of a fabric);
 *   - the ruffle rule list: every subtype and size the master database has, with the rule for each.
 * Here the server keeps those registers (registers-cache) and works out the same things.
 *
 * EXACTLY THE PAGE'S: the count (the text trimmed and lower-cased; a record is counted once per field it carries: the master database
 * fields articleType, subtype, color, size, fabric, packOf; Job Work, Cutting and Press: articleType, articleSubtype, color, size;
 * Job Work again for the employment type), the list filter and sort, the parent lookup, the fabric width note, the ruffle combos.
 *
 * NOT SERVED, said plainly: the Printing rule list (printCombos) - its "to make" figure comes from the Order Console's order lines
 * (ordLines), which are page code. `lists` marks it served: false. The edit forms and saves are writes and stay on the page.
 * Refused rather than guessed: a failed or incomplete register read (never answered from an older copy), a master list the page does
 * not have, text or numbers out of range, a count that is not a finite number. */

import type { RegistersCache } from '../registers-cache.ts';
import { mergeBase } from '../order-alerts.ts';
import { type Obj, ptList, boundedText } from '../rules-biz/page-basics.ts';
import { masterRows, ptIsRuffle, ptRufKey, fabWidthMap, voFabWidthM } from '../rules-biz/master-data.ts';

export const mastersUsagePaths: string[] = ['pt_masters', 'pt_masterDB', 'pt_baseData', 'pt_baseDone', 'pt_cuttingData', 'pt_pressInventory'];

export const MAX_LIMIT = 2000;
export const DEFAULT_LIMIT = 500;

/** The page's MASTERS: key, label, parent list. */
export const MASTER_LISTS: readonly { key: string; label: string; parent?: string; served: boolean }[] = [
  { key: 'articleType', label: 'Article type', served: true },
  { key: 'articleSubtype', label: 'Article subtype', parent: 'articleType', served: true },
  { key: 'colour', label: 'Colour', served: true },
  { key: 'size', label: 'Size', served: true },
  { key: 'fabricType', label: 'Fabric type', served: true },
  { key: 'packOf', label: 'Pack of', served: true },
  { key: 'employmentType', label: 'Employment type', served: true },
  { key: 'department', label: 'Department', served: true },
  { key: 'ruffleRule', label: 'Ruffle fabric', served: true },
  { key: 'printRule', label: 'Printing rule', served: false },
];

export interface MastersUsageQuery { list: string; q: string; showOff: boolean; offset: number; limit: number }

export function checkMastersUsageQuery(x: unknown): { q: MastersUsageQuery } | { error: string } {
  if (x == null) x = {};
  if (typeof x !== 'object' || Array.isArray(x)) return { error: 'The question must be an object.' };
  const o = x as Obj;
  try {
    const list = o.list == null || o.list === '' ? 'colour' : String(o.list).trim();
    const def = MASTER_LISTS.find(m => m.key === list);
    if (!def) return { error: 'list must be one of: ' + MASTER_LISTS.map(m => m.key).join(', ') + '.' };
    if (!def.served) return { error: `The ${def.label} list is not worked out by the server (it needs the Order Console's order lines); the page still draws it.` };
    if (o.showOff != null && typeof o.showOff !== 'boolean') return { error: 'showOff must be true or false.' };
    const offset = Number(o.offset ?? 0), limit = Number(o.limit ?? DEFAULT_LIMIT);
    if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { error: `limit must be 1 to ${MAX_LIMIT}.` };
    return { q: { list, q: boundedText(o, 'q').trim().toLowerCase(), showOff: o.showOff === true, offset, limit } };
  } catch (e: any) { return { error: String(e?.message || e) }; }
}

export interface MastersRegs { masters: Obj; mdb: Obj[]; base: Obj[]; cut: Obj[]; press: Obj[] }
export function mastersRegisters(data: Record<string, unknown>): MastersRegs {
  const m = data.pt_masters;
  return { masters: m && typeof m === 'object' && !Array.isArray(m) ? m as Obj : {}, mdb: masterRows(data.pt_masterDB),
    base: ptList(mergeBase(data.pt_baseData, data.pt_baseDone)), cut: ptList(data.pt_cuttingData), press: ptList(data.pt_pressInventory) };
}

/** mstUsageIx: "<list>|<text, trimmed, lower case>" -> how many records carry it. */
export function usageIndex(regs: Pick<MastersRegs, 'mdb' | 'base' | 'cut' | 'press'>): Map<string, number> {
  const map = new Map<string, number>();
  const add = (key: string, v: unknown) => { const t = String(v || '').trim().toLowerCase(); if (!t) return; const k = key + '|' + t; map.set(k, (map.get(k) || 0) + 1); };
  regs.mdb.forEach(r => { if (!r) return; add('articleType', r.articleType); add('articleSubtype', r.subtype); add('colour', r.color);
    add('size', r.size); add('fabricType', r.fabric); add('packOf', r.packOf); });
  [regs.base, regs.cut, regs.press].forEach(list => list.forEach(r => { if (!r) return;
    add('articleType', r.articleType); add('articleSubtype', r.articleSubtype); add('colour', r.color); add('size', r.size); }));
  regs.base.forEach(r => { if (r) add('employmentType', r.empType); });
  return map;
}
export const usageOf = (ix: Map<string, number>, key: string, value: unknown): number => {
  const v = String(value || '').trim().toLowerCase();
  return v ? ix.get(key + '|' + v) || 0 : 0;
};

/** ruffleCombos: every ruffle subtype and size the master database has, with the rule set for it (or blank). */
export function ruffleCombos(regs: Pick<MastersRegs, 'mdb' | 'masters'>) {
  const by = new Map<string, { key: string; subtype: string; size: string; skus: number; own: number }>();
  regs.mdb.forEach(m => {
    if (!ptIsRuffle(m)) return;
    const k = ptRufKey(m.subtype, m.size);
    let g = by.get(k);
    if (!g) { g = { key: k, subtype: String(m.subtype || '').trim(), size: String(m.size || '').trim(), skus: 0, own: 0 }; by.set(k, g); }
    g.skus++;
    if (String(m.ruffleFabric || '').trim() && parseFloat(m.ruffleMeters) > 0) g.own++;
  });
  const rules = ptList(regs.masters.ruffleRule).filter(Boolean);
  return [...by.values()].map(g => {
    const r = rules.find(x => ptRufKey(x.subtype, x.size) === g.key) || {};
    return Object.assign(g, { fabric: String(r.fabric || '').trim(), meters: (r.meters == null ? '' : r.meters) as unknown });
  }).sort((a, b) => a.subtype.localeCompare(b.subtype) || a.size.localeCompare(b.size, undefined, { numeric: true }));
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function buildMastersUsage(regs: MastersRegs, q: MastersUsageQuery) {
  const rowsOf = (key: string): Obj[] => ptList(regs.masters[key]);
  const lists = MASTER_LISTS.map(m => ({ key: m.key, label: m.label, served: m.served,
    count: m.key === 'ruffleRule' ? ptList(regs.masters.ruffleRule).filter(Boolean).length : m.served ? rowsOf(m.key).length : null }));

  if (q.list === 'ruffleRule') {
    const all = ruffleCombos(regs);
    const rows = all.filter(g => !q.q || (g.subtype + ' ' + g.size + ' ' + g.fabric).toLowerCase().includes(q.q));
    const set = all.filter(g => g.fabric && parseFloat(String(g.meters)) > 0);
    const kpis = { combos: all.length, set: set.length, blank: all.length - set.length, skusCovered: set.reduce((a, g) => a + g.skus, 0), skusAll: all.reduce((a, g) => a + g.skus, 0) };
    for (const v of Object.values(kpis)) if (!finite(v)) throw new Error('a ruffle figure is not a number, so nothing is shown');
    return { list: q.list, lists, kpis, total: rows.length, rows: rows.slice(q.offset, q.offset + q.limit).map(g => ({ subtype: g.subtype, size: g.size, skus: g.skus,
      fabric: g.fabric, meters: g.meters, set: !!(g.fabric && parseFloat(String(g.meters)) > 0), own: g.own })) };
  }

  const def = MASTER_LISTS.find(m => m.key === q.list)!;
  const all = rowsOf(q.list);
  const parents = def.parent ? rowsOf(def.parent) : null;
  const ix = usageIndex(regs), widths = q.list === 'fabricType' ? fabWidthMap(regs.masters) : null;
  const rows = all.filter(r => q.showOff || r.active !== false)
    .filter(r => !q.q || [r.code, r.desc].join(' ').toLowerCase().includes(q.q))
    .sort((a, b) => String(a.desc || a.code || '').localeCompare(String(b.desc || b.code || '')));
  const kpis = { inUse: all.filter(r => r.active !== false).length, retired: all.filter(r => r.active === false).length };
  const shown = rows.slice(q.offset, q.offset + q.limit).map(r => {
    const used = usageOf(ix, q.list, r.desc || r.code);
    if (!finite(used)) throw new Error('a count of records is not a number, so nothing is shown');
    const p = parents && parents.find(x => String(x.code) === String(r.parentCode));
    const out: Obj = { key: r._key, code: r.code ?? '', desc: r.desc ?? '', active: r.active !== false, used };
    if (def.parent) out.parent = p ? (p.desc || p.code) : (r.parentCode ?? '');
    if (widths) {
      out.widthIn = r.widthIn == null ? null : r.widthIn; out.greige = r.greige || '';
      out.widthNote = r.widthIn ? 'set' : (voFabWidthM(r.desc || r.code, widths) > 0 ? 'name' : 'none');
    }
    if (q.list === 'colour') out.noPrint = r.noPrint === true;
    return out;
  });
  return { list: q.list, lists, kpis, total: rows.length, rows: shown };
}

export interface MastersUsageDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  now?: () => number;
  maxAgeMs?: number;
}

export class MastersUsageService {
  private d: MastersUsageDeps;
  private regs: MastersRegs | null = null;
  private at = 0;
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: MastersUsageDeps) { this.d = d; }

  private async refresh(): Promise<void> {
    const failed = await this.d.cache.refresh();
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    this.regs = mastersRegisters({ ...this.d.cache.data });
    this.at = (this.d.now || Date.now)();
  }

  private async current(): Promise<{ regs: MastersRegs; at: number }> {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.regs || now - this.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 200); this.regs = null; })
        .finally(() => { this.running = null; });
      await this.running;
      if (this.lastError) throw new Error('The masters could not be counted because the registers could not be read just now (' + this.lastError + '). Try again in a minute.');
    }
    if (!this.regs) throw new Error('The masters are not ready yet: ' + (this.lastError || 'still reading'));
    return { regs: this.regs, at: this.at };
  }

  /** Never throws: a failure is { ok: false, error }. */
  async query(raw: unknown) {
    try {
      const chk = checkMastersUsageQuery(raw);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const cur = await this.current();
      const a = buildMastersUsage(cur.regs, chk.q);
      return { ok: true as const, at: new Date(cur.at).toISOString(), offset: chk.q.offset, ...a };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
