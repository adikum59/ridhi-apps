/* ACTION · PROJECTION OVERRIDES, NEW-LAUNCH TEMPLATES AND REVENUE TARGETS (Replenishment data moving from Firestore into the ERP data layer, 9 Dec).
 *
 * Pages: Replenish-App/src/app/replenishment/replenishment.js (saveProjOvr, the projection modal's upload and "clear month"), new-launch.js
 * (nlAct 'tpl' and 'proj') and revenue-target.js (the article box, the month-target box, tgClear). Today the browser writes ONE big map per
 * Firestore document (repl/projoverride, repl/launchtpl, repl/revtarget) with merge. Here each former map is a REGISTER of keyed rows, so one
 * cell is one row and two people typing different cells never overwrite each other. Registers (paths in the ERP tree):
 *   rp_projOverride/<SKU>|<monthkey>   { value, by, at }     the typed projection of one SKU in one month (SKU upper case, monthkey YYYY-MM)
 *   rp_launchTpl/<article>             { sizes: {size: qty}, by, at }   the new-launch template of one article (page: NL_TPL[article])
 *   rp_revTarget/<brand>|<ARTICLE>|<monthkey>   { value, by, at }   one article's revenue target in a month (page: tgKey; brand SP or CPC)
 *   rp_revTargetTotal/<pick>|<monthkey>         { value, by, at }   the month target of the brand pick (SP, CPC or ALL: page tgTotKey)
 * Clearing (null) DELETES the row; the page's "empty box" meant the same. Every op is ONE transaction under one lock, safe to repeat (a value
 * that is already stored writes nothing).
 *   set-cell        one projection cell (page: saveProjOvr): a number, rounded to a whole piece, below 0 = 0; empty / null clears the cell
 *   set-many        a whole upload or the new-launch plan (page: pjFile.onchange / nlAct 'proj'): cells [{sku, month, value}], whole pieces only
 *                   (a fraction is refused, as the page does), below 0 = 0, up to 5000 cells; ALL OR NOTHING with a list of the bad lines
 *   clear-month     remove every typed projection of one month (page: pjClear)
 *   launch-template save (sizes {size: qty}) or clear (sizes null / empty) one article's template; quantities whole pieces, below 0 = 0
 *   target          one article's revenue target (page: tgIn change): digits only (a decimal is allowed), rounded to whole money, below 0 = 0; null clears
 *   target-total    the month target of the brand pick: same number rule; null clears
 *   target-clear    the page's Clear: the month's article targets of the brand(s) of the pick (ALL = SP and CPC) and the pick's month target
 * Rights: admin or "Change monthly projections" (replProj in the access record; the page's ME.projEdit is d.replProj === true, admin = all).
 * The page gates only the projection ops (saveProjOvr, the upload, nlAct 'proj'); the launch template save and the revenue-target boxes have no
 * gate in the page (Firestore rules were the gate), so here they ask for the same: admin or replProj. Never a vendor.
 * NOT HERE: the on-screen numbers, the confirm boxes, the csv reading (the page sends the cells it read), the forecast cache.
 * Differences from the page, on purpose (page bugs NOT copied): a projection box holding text that is not a number cleared the cell (page: not
 * finite = null) — here it is refused; the same SKU twice in one upload was silently "last wins" — here it is a bad line; a month key of any
 * shape was stored — here it must be YYYY-MM; a SKU / article / size with "/" or "|" in it could not be told apart in a key — refused; the
 * page's merge write could never remove a launch template or tell two people's edits apart — here a row has its own writer (by, at). */

import { txKit } from './tx-kit.ts';
import type { Sql } from '../../lib/pg.ts';

export const PO_NO_RIGHT = 'Changing projections and targets needs permission. Ask an admin to switch on "Change monthly projections" for your account.';
export interface PoPerms { admin?: boolean; vendor?: boolean; replProj?: boolean }
export interface PoDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<PoPerms | null>;
  now: () => number;
}
export interface PoCell { sku: string; month: string; value: unknown }
export interface PoInput {
  requestId: string;
  op: 'set-cell' | 'set-many' | 'clear-month' | 'launch-template' | 'target' | 'target-total' | 'target-clear';
  sku?: string; month?: string; value?: unknown; cells?: PoCell[];
  article?: string; sizes?: Record<string, unknown> | null;
  brand?: string; sub?: string; pick?: string;
}

export const PO_MAX_CELLS = 5000;
const OPS = ['set-cell', 'set-many', 'clear-month', 'launch-template', 'target', 'target-total', 'target-clear'];
const BRANDS = ['SP', 'CPC'], PICKS = ['SP', 'CPC', 'ALL'];
const REG_OVR = 'rp_projOverride', REG_TPL = 'rp_launchTpl', REG_TGT = 'rp_revTarget', REG_TOT = 'rp_revTargetTotal';

const s = (v: unknown) => String(v == null ? '' : v).trim();
const nf = (n: number) => Number(n).toLocaleString('en-US');
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
/** a part of a key: not empty, short, and nothing that would split a path or a key */
const partOk = (t: string) => t !== '' && t.length <= 100 && !/[\/|]/.test(t);
/** a number typed or uploaded as text or number: "1,200" and "1 200" as the page read them; text with a number in it is not a number */
function numOf(v: unknown): number | null {
  if (typeof v === 'number') return isFinite(v) ? v : null;
  const t = s(v).replace(/[, ]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t); return isFinite(n) ? n : null;
}
const whole = (n: number) => Math.max(0, Math.round(n));
const rowsOf = (v: any): [string, any][] => (v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v) : []).filter(([, r]) => r && typeof r === 'object' && !Array.isArray(r)) as [string, any][];

export function checkProjOverrides(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!OPS.includes(x.op)) return 'Say what to do: a projection cell, many cells, clear a month, a launch template or a revenue target.';
  if (x.op === 'set-cell') {
    if (!partOk(s(x.sku).toUpperCase())) return 'Which SKU? (no / or | in it)';
    if (!MONTH.test(s(x.month))) return 'The month has to look like 2026-12.';
    if (x.value != null && s(x.value) !== '' && numOf(x.value) == null) return 'A projection is a number of pieces — or leave it empty to go back to the calculated figure.';
  }
  if (x.op === 'set-many') {
    if (!Array.isArray(x.cells) || !x.cells.length) return 'No usable SKU/QTY rows found.';
    if (x.cells.length > PO_MAX_CELLS) return `That is too many cells (${nf(x.cells.length)}) — send at most ${nf(PO_MAX_CELLS)} at a time.`;
  }
  if (x.op === 'clear-month' && !MONTH.test(s(x.month))) return 'The month has to look like 2026-12.';
  if (x.op === 'launch-template') {
    if (!partOk(s(x.article))) return 'Which article? (no / or | in it)';
    if (x.sizes != null && (typeof x.sizes !== 'object' || Array.isArray(x.sizes))) return 'The template sizes are missing.';
    if (x.sizes && Object.keys(x.sizes).length > 100) return 'That template has too many sizes.';
  }
  if (x.op === 'target') {
    if (!BRANDS.includes(s(x.brand))) return 'The brand is SP or CPC.';
    if (!partOk(s(x.sub).toUpperCase())) return 'Which article? (no / or | in it)';
    if (!MONTH.test(s(x.month))) return 'The month has to look like 2026-12.';
  }
  if (x.op === 'target-total' || x.op === 'target-clear') {
    if (!PICKS.includes(s(x.pick))) return 'The brand pick is SP, CPC or ALL.';
    if (!MONTH.test(s(x.month))) return 'The month has to look like 2026-12.';
  }
  if (x.op === 'target' || x.op === 'target-total') {
    const v = x.value;
    if (v != null && s(v) !== '' && !(typeof v === 'number' ? isFinite(v) && v >= 0 : /^\d+(\.\d+)?$/.test(s(v)))) return `"${s(v)}" is not an amount — digits only, or leave it blank.`;
  }
  return '';
}

export async function projOverrides(email: string, x: PoInput, d: PoDeps): Promise<any> {
  const bad = checkProjOverrides(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor || !(p.admin === true || p.replProj === true)) throw new Error(PO_NO_RIGHT);
  const nowIso = new Date(d.now()).toISOString();
  const stamp = (v: any) => ({ ...v, by: email, at: nowIso });
  const sameVal = (r: any, v: number) => !!r && typeof r === 'object' && r.value === v;

  return d.tx(async sql => {
    const t = txKit(sql);
    const put = (path: string, v: unknown) => ({ k: 'put', p: path, v, t: nowIso });
    const done = async (changes: object[], screen: string, what: string, extra: object = {}) => {
      if (!changes.length) return { ok: true, repeat: true, written: 0, message: `${what} — nothing to change, it already says that.`, ...extra };
      await t.save(changes, 'server · ' + screen);
      return { ok: true, repeat: false, written: changes.length, message: `${what}.`, ...extra };
    };

    /* ---------- one projection cell (page: saveProjOvr) ---------- */
    if (x.op === 'set-cell') {
      const key = s(x.sku).toUpperCase() + '|' + s(x.month), path = `${REG_OVR}/${key}`;
      await t.lock('proj-overrides');
      const cur = await t.get(path);
      const n = x.value == null || s(x.value) === '' ? null : whole(numOf(x.value)!);
      if (n == null) return done(cur ? [put(path, null)] : [], 'projection cell', `${key} is back on the calculated figure`, { key, value: null });
      return done(sameVal(cur, n) ? [] : [put(path, stamp({ value: n }))], 'projection cell', `${key} set to ${nf(n)}`, { key, value: n });
    }

    /* ---------- a whole upload / the new-launch plan (page: pjFile.onchange, nlAct 'proj') ---------- */
    if (x.op === 'set-many') {
      const badLines: { line: number; why: string }[] = [], want = new Map<string, number>();
      x.cells!.forEach((c: any, i: number) => {
        const line = i + 1;
        if (!c || typeof c !== 'object') { badLines.push({ line, why: 'not a cell.' }); return; }
        const sku = s(c.sku).toUpperCase(), month = s(c.month), n = numOf(c.value);
        if (!partOk(sku)) { badLines.push({ line, why: `SKU "${s(c.sku)}" is not valid (empty, too long, or has / or | in it).` }); return; }
        if (!MONTH.test(month)) { badLines.push({ line, why: `${sku}: month "${month}" has to look like 2026-12.` }); return; }
        if (n == null) { badLines.push({ line, why: `${sku}: "${s(c.value)}" is not a number.` }); return; }
        if (!Number.isInteger(n)) { badLines.push({ line, why: `${sku}: quantities must be whole pieces, not ${s(c.value)}.` }); return; }
        const key = sku + '|' + month;
        if (want.has(key)) { badLines.push({ line, why: `${key} is on more than one line.` }); return; }
        want.set(key, whole(n));
      });
      if (badLines.length) {
        const e: any = new Error(`${nf(badLines.length)} line(s) refused, nothing saved: ` + badLines.slice(0, 6).map(b => `line ${b.line}: ${b.why}`).join(' · ') + (badLines.length > 6 ? ` and ${badLines.length - 6} more` : ''));
        e.bad = badLines.slice(0, 50); throw e;
      }
      await t.lock('proj-overrides');
      const cur = new Map(rowsOf(await t.get(REG_OVR)));
      const changes = [...want].filter(([k, n]) => !sameVal(cur.get(k), n)).map(([k, n]) => put(`${REG_OVR}/${k}`, stamp({ value: n })));
      return done(changes, 'projection upload', `${nf(want.size)} projection(s) set, ${nf(changes.length)} changed`);
    }

    /* ---------- clear one month (page: pjClear) ---------- */
    if (x.op === 'clear-month') {
      const mk = s(x.month);
      await t.lock('proj-overrides');
      const keys = rowsOf(await t.get(REG_OVR)).map(([k]) => k).filter(k => k.endsWith('|' + mk));
      return done(keys.map(k => put(`${REG_OVR}/${k}`, null)), 'projection clear month', `Cleared ${nf(keys.length)} manual projection(s) for ${mk}`, { cleared: keys.length });
    }

    /* ---------- one article's new-launch template (page: nlAct 'tpl') ---------- */
    if (x.op === 'launch-template') {
      const art = s(x.article), path = `${REG_TPL}/${art}`, sizes: Record<string, number> = {};
      for (const [k, v] of Object.entries(x.sizes || {})) {
        const size = s(k), n = numOf(v);
        if (!partOk(size)) throw new Error(`The size "${size}" is not valid (empty, too long, or has / or | in it).`);
        if (n == null) throw new Error(`The quantity for ${size} is not a number.`);
        sizes[size] = whole(n);
      }
      await t.lock('proj-overrides:tpl');
      const cur = await t.get(path);
      if (!Object.keys(sizes).length) return done(cur ? [put(path, null)] : [], 'launch template clear', `Template for ${art} removed`);
      const same = !!cur && JSON.stringify(Object.entries(cur.sizes || {}).sort()) === JSON.stringify(Object.entries(sizes).sort());
      return done(same ? [] : [put(path, stamp({ sizes }))], 'launch template', `Template saved for ${art}`);
    }

    /* ---------- revenue targets (page: revenue-target.js) ---------- */
    if (x.op === 'target' || x.op === 'target-total') {
      const mk = s(x.month);
      const reg = x.op === 'target' ? REG_TGT : REG_TOT;
      const key = x.op === 'target' ? `${s(x.brand)}|${s(x.sub).toUpperCase()}|${mk}` : `${s(x.pick)}|${mk}`;
      const path = `${reg}/${key}`;
      await t.lock('proj-overrides:target');
      const cur = await t.get(path);
      if (x.value == null || s(x.value) === '') return done(cur ? [put(path, null)] : [], 'revenue target clear', `Target ${key} removed`, { key, value: null });
      const n = whole(numOf(x.value)!);
      return done(sameVal(cur, n) ? [] : [put(path, stamp({ value: n }))], 'revenue target', `Target ${key} set to ${nf(n)}`, { key, value: n });
    }

    /* target-clear: only the brand(s) of the pick — clearing SP's month leaves CPC's article targets alone */
    const mk = s(x.month), pick = s(x.pick), brands = pick === 'ALL' ? BRANDS : [pick];
    await t.lock('proj-overrides:target');
    const keys = rowsOf(await t.get(REG_TGT)).map(([k]) => k).filter(k => k.endsWith('|' + mk) && brands.includes(k.slice(0, k.indexOf('|'))));
    const totKey = `${pick}|${mk}`, hasTot = !!(await t.get(`${REG_TOT}/${totKey}`));
    const changes = keys.map(k => put(`${REG_TGT}/${k}`, null));
    if (hasTot) changes.push(put(`${REG_TOT}/${totKey}`, null));
    return done(changes, 'revenue target clear month', `Cleared ${nf(keys.length)} article target(s)${hasTot ? ' and the month target' : ''} for ${mk}`, { cleared: keys.length, total: hasTot });
  }, email);
}
