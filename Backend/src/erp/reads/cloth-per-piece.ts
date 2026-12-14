/* MASTER DATABASE: HOW MUCH CLOTH ONE PIECE TAKES, ANSWERED BY THE SERVER (screen key pmdb, the "Cloth per piece" view). Read only.
 *
 * The page (Replenish-App/src/app/masters/master-database.js renderMdbCons, with ptConsPlan / ptCutOf / ptLayOn / ptFabricWidths of
 * masters/cloth-per-piece.js, ptPrintRuleOf of vendors/printing/printed-on-what.js and the fabric widths of vendors/orders/day-by-day.js)
 * downloads the whole master database and the masters and, for every SKU on screen, works out in the browser: the raw cut (the size plus
 * two inches of stitching margin each way), the roll it comes off (the one that wastes least across its width, or the fabric a
 * printing rule names), how many pieces across, the waste, the panels a piece takes, the metres of cloth a piece takes, and how that
 * compares with the figure stored on the SKU today; then the cards (worked out / cannot be worked out / no figure stored / would change /
 * at 0% waste). Here the server keeps the master database and the masters (registers-cache) and works out the same.
 *
 * EXACTLY THE PAGE'S (ported line by line in rules-biz/master-data.ts): the size rule (one number = a round, cut from a square of
 * that size plus the margin; two = a rectangle; three or more = refused with the reason), the roll widths (the master's typed width,
 * else the two or three digits at the end of the fabric's name; a fabric with neither is left out), the lay (width / length / either
 * way, least cloth wins and a tie goes to the piece not turned), the roll choice (least waste, then the narrower roll), a printing
 * rule that names a fabric decides the cloth (and the plan says what it would have chosen), panels, metres to 3 places, the filters
 * (pmdbApply, including its quirk that "cutting required" is a plain true/false test, so a row that does not say counts as No), the
 * sort by SKU, the cards and the 0.005 m / quarter-of-stored thresholds.
 *
 * NOT SERVED: the "Apply" write that stores the worked-out figures on the SKUs (a write, stays on the page); the other views of the
 * Master Database (the plain list, custom SKUs, recipe, fabric catalogue, base codes) show stored fields only.
 * Refused rather than guessed: a failed or incomplete register read (never answered from an older copy), text or numbers out of
 * range, any figure of the answer that is not a finite number. */

import type { RegistersCache } from '../registers-cache.ts';
import { type Obj, ptCi, fillValues, boundedText } from '../rules-biz/page-basics.ts';
import { masterRows, mdbIsReady, fabricWidths, printRuleMap, printRuleOf, consPlan, PT_MARGIN_IN, type ConsPlan } from '../rules-biz/master-data.ts';

export const clothPerPiecePaths: string[] = ['pt_masterDB', 'pt_masters'];

export const MAX_LIMIT = 2000;
export const DEFAULT_LIMIT = 600;
const MAX_OPTIONS = 5000;

export interface ClothQuery { brand: string; art: string; sub: string; col: string; sz: string; cut: '' | 'y' | 'n'; maker: '' | 'ridhi' | 'ready'; q: string; offset: number; limit: number }

export function checkClothQuery(x: unknown): { q: ClothQuery } | { error: string } {
  if (x == null) x = {};
  if (typeof x !== 'object' || Array.isArray(x)) return { error: 'The question must be an object.' };
  const o = x as Obj;
  try {
    const cut = o.cut == null ? '' : String(o.cut).trim().toLowerCase();
    if (cut !== '' && cut !== 'y' && cut !== 'n') return { error: 'cut must be empty, "y" or "n".' };
    const maker = o.maker == null ? '' : String(o.maker).trim().toLowerCase();
    if (maker !== '' && maker !== 'ridhi' && maker !== 'ready') return { error: 'maker must be empty, "ridhi" or "ready".' };
    const offset = Number(o.offset ?? 0), limit = Number(o.limit ?? DEFAULT_LIMIT);
    if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { error: `limit must be 1 to ${MAX_LIMIT}.` };
    return { q: { brand: boundedText(o, 'brand'), art: boundedText(o, 'art'), sub: boundedText(o, 'sub'), col: boundedText(o, 'col'), sz: boundedText(o, 'sz'),
      cut: cut as ClothQuery['cut'], maker: maker as ClothQuery['maker'], q: boundedText(o, 'q').trim().toLowerCase(), offset, limit } };
  } catch (e: any) { return { error: String(e?.message || e) }; }
}

export interface ClothRegs { mdb: Obj[]; masters: Obj }
export function clothRegisters(data: Record<string, unknown>): ClothRegs {
  const m = data.pt_masters;
  return { mdb: masterRows(data.pt_masterDB), masters: m && typeof m === 'object' && !Array.isArray(m) ? m as Obj : {} };
}

/** pmdbApply, leaving one filter out (skip) when its own dropdown is being filled. */
export function pmdbApply(rows: readonly Obj[], f: Omit<ClothQuery, 'offset' | 'limit'>, skip = ''): Obj[] {
  return rows.filter(r => {
    if (skip !== 'brand' && f.brand && !ptCi(r.brand, f.brand)) return false;
    if (skip !== 'art' && f.art && !ptCi(r.articleType, f.art)) return false;
    if (skip !== 'sub' && f.sub && !ptCi(r.subtype, f.sub)) return false;
    if (skip !== 'col' && f.col && !ptCi(r.color, f.col)) return false;
    if (skip !== 'sz' && f.sz && !ptCi(r.size, f.sz)) return false;
    if (skip !== 'cut' && f.cut === 'y' && !r.cuttingRequired) return false;
    if (skip !== 'cut' && f.cut === 'n' && r.cuttingRequired) return false;
    if (skip !== 'maker' && f.maker === 'ridhi' && mdbIsReady(r)) return false;
    if (skip !== 'maker' && f.maker === 'ready' && !mdbIsReady(r)) return false;
    if (skip !== 'q' && f.q) {
      const hay = [r.sku, r.articleType, r.subtype, r.color, r.size, r.fabric, r.brand, r.asin, r.parentAsin, r.manufacturer, r.pipingFabric, r.packMaterial].join(' ').toLowerCase();
      if (!hay.includes(f.q)) return false;
    }
    return true;
  });
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function buildClothPerPiece(regs: ClothRegs, q: ClothQuery) {
  const all = regs.mdb;
  const widths = fabricWidths(regs.masters), rules = printRuleMap(regs.masters);
  const options = {
    brand: fillValues(pmdbApply(all, q, 'brand').map(r => r.brand)), art: fillValues(pmdbApply(all, q, 'art').map(r => r.articleType)),
    sub: fillValues(pmdbApply(all, q, 'sub').map(r => r.subtype)), col: fillValues(pmdbApply(all, q, 'col').map(r => r.color)),
    sz: fillValues(pmdbApply(all, q, 'sz').map(r => r.size)),
  };
  for (const k of Object.keys(options) as (keyof typeof options)[]) options[k] = options[k].slice(0, MAX_OPTIONS);

  const rows = pmdbApply(all, q).map(r => ({ row: r, stored: parseFloat(r.consumption) || 0, plan: consPlan(r, widths, rules) as ConsPlan }))
    .sort((a, b) => String(a.row.sku || '').localeCompare(String(b.row.sku || '')));
  const done = rows.filter(x => !x.plan.why), blocked = rows.filter(x => x.plan.why);
  const changed = done.filter(x => Math.abs(x.plan.metres! - x.stored) > 0.005);
  const kpis = { skusShown: rows.length, workedOut: done.length, cannotBeWorkedOut: blocked.length, noFigureStored: done.filter(x => !(x.stored > 0)).length,
    wouldChange: changed.length, atZeroWaste: done.filter(x => x.plan.waste! < 0.005).length,
    singleRectangleNoRule: done.filter(x => x.plan.panels === 1 && !printRuleOf(rules, x.row)).length,
    wouldChangeByOverQuarter: changed.filter(x => x.stored > 0 && Math.abs(x.plan.metres! - x.stored) > 0.25 * x.stored).length };
  for (const v of Object.values(kpis)) if (!finite(v)) throw new Error('a total of the cloth plan is not a number, so nothing is shown');

  const shown = rows.slice(q.offset, q.offset + q.limit).map(x => {
    const r = x.row, p = x.plan;
    const base = { sku: r.sku ?? '', articleType: r.articleType ?? '', subtype: r.subtype ?? '', size: r.size ?? '', stored: x.stored };
    if (p.why) return { ...base, why: p.why };
    if (![p.metres, p.waste, p.across, p.widthIn, p.panels].every(finite)) throw new Error(`the cloth for ${r.sku} came out as something that is not a number, so nothing is shown`);
    const d = p.metres! - x.stored;
    return { ...base, why: '', cut: { w: (p.cut as any).w, l: (p.cut as any).l, round: !!(p.cut as any).round }, fabric: p.fabric, widthIn: p.widthIn, across: p.across,
      turned: !!p.turned, lay: p.lay, waste: p.waste, panels: p.panels, metres: p.metres, fromRule: !!p.fromRule, namedUnfit: !!p.namedUnfit, named: p.named,
      best: p.best, change: x.stored > 0 ? d : null, bigChange: x.stored > 0 && Math.abs(d) > 0.25 * x.stored };
  });
  return { marginIn: PT_MARGIN_IN, entriesTotal: all.length, options, kpis, total: rows.length, rows: shown };
}

export interface ClothDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  now?: () => number;
  maxAgeMs?: number;
}

export class ClothPerPieceService {
  private d: ClothDeps;
  private regs: ClothRegs | null = null;
  private at = 0;
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: ClothDeps) { this.d = d; }

  private async refresh(): Promise<void> {
    const failed = await this.d.cache.refresh();
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    this.regs = clothRegisters({ ...this.d.cache.data });
    this.at = (this.d.now || Date.now)();
  }

  private async current(): Promise<{ regs: ClothRegs; at: number }> {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.regs || now - this.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 200); this.regs = null; })
        .finally(() => { this.running = null; });
      await this.running;
      if (this.lastError) throw new Error('The cloth per piece could not be worked out because the registers could not be read just now (' + this.lastError + '). Try again in a minute.');
    }
    if (!this.regs) throw new Error('The cloth per piece is not ready yet: ' + (this.lastError || 'still reading'));
    return { regs: this.regs, at: this.at };
  }

  /** Never throws: a failure is { ok: false, error }. */
  async query(raw: unknown) {
    try {
      const chk = checkClothQuery(raw);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const cur = await this.current();
      const a = buildClothPerPiece(cur.regs, chk.q);
      return { ok: true as const, at: new Date(cur.at).toISOString(), offset: chk.q.offset, ...a };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
