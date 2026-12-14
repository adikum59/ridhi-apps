/* PRINTER ALLOCATION: THE COLOUR GROUPS, WORKED OUT BY THE SERVER (Dec). The screen (Replenish-App/src/app/vendors/printing/
 * printer-allocation.js) builds the groups the plan spreads over the printers like this:
 *
 *   palDesigns()  one row per brand|colour: pieces still to make (the Order Console's own `pendingMake`, summed over every line of
 *                 that colour; zero when the colour was taken off the list), who prints it now (printer on a line that still has
 *                 pieces to make), which group it is in (pt_colorGroups.map), blocks one printer needs (pt_blockNeed.map)
 *   palGroups()   the designs gathered by group name ("<brand> - ungrouped" when none was decided), biggest first
 *
 * `pendingMake` comes from the page's own ordLines(), which is page code (about 3,000 lines of order-book rules) and is NOT
 * ported. So this file does it in two honest halves:
 *   - groupsFromLines()      pure TS port of palDesigns + palGroups, over the lines ordLines() gave (nothing here reads a page);
 *   - groupsFromRegisters()  puts the registers into a loaded page (the same sources the Order Console read uses), takes its
 *                            ordLines(), and runs the port. Needs a PageApp (page-code.ts loadPage).
 *   - PrinterGroupsService   keeps that fresh (registers-cache + loader pattern of order-lines.ts) and is the optional
 *                            `groups` provider of PrinterAllocationService.
 *
 * NOT PORTED (left to the page): the sales columns (l90/l30) come from a replenishment snapshot the page reads per session; the
 * server has none. They never change a group's toMake, now or blocks, but a colour that exists ONLY in a sales snapshot (no master
 * row, no order line) is a design the page lists and this does not, so its blocks are missing from that group's need/have.
 * Read only. */

import { statSync } from 'node:fs';
import { loadPage, type PageApp } from '../page-code.ts';
import { SOURCES, CONSOLE_SOURCES, mergeBase } from '../order-alerts.ts';
import { palNum } from '../rules-biz/printer-capacity.ts';
import type { PaGroupIn } from './printer-allocation.ts';
import type { RegistersCache } from '../registers-cache.ts';

type Obj = Record<string, any>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);

/** Everything the groups need beyond the Order Console's own registers: the colour groups (pt_colorGroups: map + live) and
 *  the blocks per design (pt_blockNeed: map). Add this list to the registers cache. */
export const printerAllocationGroupPaths: string[] = [...new Set([...SOURCES, ...CONSOLE_SOURCES].map(s => s.path)
  .concat('pt_baseDone', 'pt_colorGroups', 'pt_blockNeed'))];

/* ---- the page's small helpers, as written (core/gates.js obUC; printer-allocation.js palBrandOf, palKey) ---- */
const obUC = (s: unknown): string => String(s == null ? '' : s).trim().toUpperCase();
const brandOf = (b: unknown): string => obUC(b).replace('RIDHI', 'RBP') || '?';
const keyOf = (brand: unknown, color: unknown): string => brandOf(brand) + '|' + String(color || '').trim();

export interface GroupInputs {
  /** ordLines() as the page works them out (qty, pendingMake, printer, sku, color) */
  lines: readonly Obj[];
  /** PTG.mdb: the master rows (brand, color) */
  mdb: readonly Obj[];
  /** the page's mdbOf(sku) */
  mdbOf: (sku: unknown) => Obj | null | undefined;
  /** pt_colorGroups as stored: { map: { 'CPC|Agate Green': 'CPC Green' }, live: { 'CPC|Agate Green': false } } */
  colorGroups: unknown;
  /** pt_blockNeed as stored: { map: { designKey: blocks } } */
  blockNeed: unknown;
}

interface Design { key: string; brand: string; skus: number; toMake: number; now: Map<string, number>; group: string; blocks: number }

/** palDesigns + palGroups, in the page's own order, reduced to what the plan needs. Pure; throws only on a shape that cannot be read. */
export function groupsFromLines(inp: GroupInputs): PaGroupIn[] {
  const cg = inp.colorGroups ?? null, bn = inp.blockNeed ?? null;
  if (cg != null && !isObj(cg)) throw new Error('pt_colorGroups cannot be read: expected a record with a map and a live list');
  if (bn != null && !isObj(bn)) throw new Error('pt_blockNeed cannot be read: expected a record with a map of designs');
  const gmap: Obj = (cg && cg.map) || {}, live: Obj = (cg && cg.live) || {}, nmap: Obj = (bn && bn.map) || {};
  if (!isObj(gmap) || !isObj(live) || !isObj(nmap)) throw new Error('pt_colorGroups / pt_blockNeed: map or live list is not a record');
  if (!Array.isArray(inp.lines)) throw new Error('the page code gave no order lines');

  // palDesigns
  const out = new Map<string, Design & { open: number }>();
  const touch = (brand: unknown, color: string) => {
    const k = keyOf(brand, color);
    if (!out.has(k)) out.set(k, { key: k, brand: brandOf(brand), skus: 0, toMake: 0, open: 0, now: new Map(), group: '', blocks: 0 });
    return out.get(k)!;
  };
  for (const r of inp.mdb || []) { const c = String((r && r.color) || '').trim(); if (c) touch(r.brand, c).skus++; }
  for (const l of inp.lines) {
    const m = inp.mdbOf(l.sku) || {};
    const color = String(m.color || l.color || '').trim();
    if (!color) continue;
    const e = touch(m.brand || '?', color);
    const left = palNum(l.pendingMake);
    e.toMake += left;
    if (l.printer && left > 0 && typeof l.printer === 'string') e.now.set(l.printer, (e.now.get(l.printer) || 0) + left);
  }
  const designs: Design[] = [...out.values()].map(d => {
    const isLive = live[d.key] !== false;                                   // palLiveOf: only an explicit false stops a design
    const saved = gmap[d.key];
    return Object.assign(d, { toMake: isLive ? d.toMake : 0,
      group: saved != null && String(saved).trim() ? String(saved).trim() : '', blocks: palNum(nmap[d.key]) });
  }).sort((a, b) => b.toMake - a.toMake || b.skus - a.skus);

  // palGroups
  const g = new Map<string, { name: string; designs: string[]; toMake: number; now: Map<string, number> }>();
  for (const d of designs) {
    const name = d.group || `${d.brand} — ungrouped`;
    if (!g.has(name)) g.set(name, { name, designs: [], toMake: 0, now: new Map() });
    const e = g.get(name)!;
    e.designs.push(d.key);
    e.toMake += d.toMake;
    d.now.forEach((pcs, who) => e.now.set(who, (e.now.get(who) || 0) + pcs));
  }
  return [...g.values()].sort((a, b) => b.toMake - a.toMake)
    .map(e => ({ name: e.name, toMake: e.toMake, now: [...e.now.keys()], designs: e.designs }));
}

/** The registers (plain map, as registers-cache holds them) put into a loaded page, then the groups. The page is changed (its
 *  PTG/PT/... lists), as in the Order Console read; give it its own page instance. */
export function groupsFromRegisters(data: Record<string, unknown>, app: PageApp): PaGroupIn[] {
  const d: Record<string, unknown> = { ...data };
  d.pt_baseData = mergeBase(d.pt_baseData, d.pt_baseDone);
  for (const s of SOURCES) s.put(app, d[s.path] ?? null);
  for (const s of CONSOLE_SOURCES) if (s.path in d) s.put(app, d[s.path] ?? null);
  if (!app.has('mdbOf')) throw new Error('the page code has no mdbOf');
  const lines = app.call<unknown>('ordLines');
  if (!Array.isArray(lines)) throw new Error('the page code gave no order lines');
  const ptg = app.get('PTG') || {};
  return groupsFromLines({ lines, mdb: Array.isArray(ptg.mdb) ? ptg.mdb : [], mdbOf: sku => app.call('mdbOf', sku),
    colorGroups: d.pt_colorGroups ?? null, blockNeed: d.pt_blockNeed ?? null });
}

export interface GroupsDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  page: () => { path: string; sha?: string };
  storage?: Record<string, string>;
  maxAgeMs?: number;
  now?: () => number;
}

/** Keeps the groups fresh (older than maxAgeMs, 30 s default, are worked out again; two callers at once share one refresh).
 *  A failed refresh THROWS (never half old, half new): PrinterAllocationService then answers capacity only and says why. */
export class PrinterGroupsService {
  private d: GroupsDeps;
  private app: { app: PageApp; key: string } | null = null;
  private groups: PaGroupIn[] | null = null;
  private at = 0;
  private running: Promise<void> | null = null;
  private error = '';
  constructor(d: GroupsDeps) { this.d = d; }

  private pageNow(): PageApp {
    const src = this.d.page();
    const key = src.path + '|' + statSync(src.path).mtimeMs;
    if (!this.app || this.app.key !== key) this.app = { app: loadPage(src.path, { storage: this.d.storage || {} }), key };
    return this.app.app;
  }

  private async refresh(): Promise<void> {
    const failed = await this.d.cache.refresh();
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    this.groups = groupsFromRegisters({ ...this.d.cache.data }, this.pageNow());
    this.at = (this.d.now || Date.now)();
  }

  /** The groups for the plan; arrow-bound so it can be handed over as the provider. */
  provide = async (): Promise<PaGroupIn[]> => {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.groups || now - this.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.error = ''; }, e => { this.error = String(e?.message || e).slice(0, 200); this.groups = null; })
        .finally(() => { this.running = null; });
      await this.running;
    }
    if (!this.groups) throw new Error('groups not worked out: ' + (this.error || 'still reading'));
    return this.groups;
  };
}
