/* ACTION · REPORT SAVES B: ARTICLE LEVELS, MEETING NOTES AND THE FREIGHT SHEET (9 Dec). Door name: 'report-saves-b'.
 *
 * Pages: Replenish-App/src/app/reports/day-by-day-target.js (kaLevelsSave, "Set easy / hard"), reports/meeting.js (mtgSaveNote, mtgFreightPlan +
 * mtgFreightSave) and reports/meeting-slides.js (the slides' note box writes the same pt_meeting/<week>/notes). Today the browser writes these
 * with ptPatch / ptPut. All three live ALREADY in the ERP data tree under pt_ paths (not in Firestore), so the paths stay as they are and no rp_
 * register is made; the rows are keyed, never one big map:
 *   pt_articleLevel/<key>             { articleType, subtype, level: easy|mid|hard, by, at }   one article's level. key = (article type lower case
 *                                     + "__" + subtype lower case, both trimmed), with . $ # [ ] / each replaced by "_" (page: kaLevelKey)
 *   pt_meeting/<week>/notes/<key>     "the note text"                                          one box of one week's meeting (a plain string, as the
 *                                     page writes it). <week> = YYYY-MM-DD, the week's first day; <key> = the box (page: section keys such as prod)
 *   pt_freight/<id>                   { id, date, no, mode, carrier, cartons, kg, pcs, amount, cur, notes, by, at }   one line of the freight sheet.
 *                                     id = "fr_" + (date + "_" + no) with every run of other characters as "_", first 80 characters (page: same)
 * Ops (every one is ONE transaction under a lock, safe to repeat: what is already stored writes nothing):
 *   article-levels  picks [{articleType, subtype, level}] (level easy | mid | hard, or "" to take the level off). Only what changed is written, in
 *                   one go; ALL OR NOTHING with a list of the bad lines; up to 1000 picks. Taking off a level that is not set writes nothing.
 *   meeting-note    week, key, text: save one note box; empty text (or only spaces) REMOVES the row (the page stored "" and read "" and a missing
 *                   row the same way, so the meaning is the same). Up to 4000 characters.
 *   freight-sheet   rows = the sheet as read from the file, header line first (the page sends what it read; the server does the checking). The
 *                   header needs Date, Order / Shipment No, Mode and Freight (the page's alternative column names are kept). A line with no order
 *                   number and no freight is skipped as empty. Mode Sea / Air / Shop / LC Air (Shopify = Shop, LC = LC Air). The same date + number
 *                   again REPLACES that line. ALL OR NOTHING: one bad line refuses the whole upload with a list of the bad lines; up to 2000 lines.
 * Rights: admin or "Can edit production entries" (prodEdit in the access record; page: ptCanEdit() = ME.admin || ME.prodEdit, and mtgCanWrite()
 * for the meeting, which is the same). No section is needed (the page checks none for these three saves). Never a vendor.
 * NOT HERE: the meeting's action points, the freeze, and the karigar groups (not asked for; the minutes-of-meeting log is another action); the
 * on-screen numbers; the file reading (csv / xlsx) - the page sends the rows it read.
 * Differences from the page, on purpose (page bugs NOT copied): the freight amount was read with parseFloat, so "12abc" saved as 12 and cartons /
 * kg / pieces that were text saved as 0 - here a figure that is not a plain number is a bad line (blank cartons, kg, pieces = 0); a date like
 * 31-02-2026 rolled over into March - here it is a bad line; two lines of one sheet with the same date + number (or two numbers that become the
 * same id) silently kept only the last - here it is a bad line; a stored line with a different number under the same id was overwritten without a
 * word - here it is a bad line; a currency of any text was kept - here three letters; a note longer than 4000 characters was cut silently - here
 * it is refused; a note key or week of any shape could be written (a week of "_groups" would have landed in the groups' store) - here the week
 * must be a real date and the key short letters / digits; a level pick for no article (no type and no subtype) is refused instead of ignored. */

import { txKit } from './tx-kit.ts';
import type { Sql } from '../../lib/pg.ts';

export const RSB_NO_RIGHT = 'Changing an entry needs permission. Ask an admin to switch on "Can edit production entries" for your account.';
export interface RsbPerms { admin?: boolean; vendor?: boolean; prodEdit?: boolean }
export interface RsbDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<RsbPerms | null>;
  now: () => number;
}
export interface RsbPick { articleType?: unknown; subtype?: unknown; level?: unknown }
export interface RsbInput {
  requestId: string;
  op: 'article-levels' | 'meeting-note' | 'freight-sheet';
  picks?: RsbPick[];
  week?: string; key?: string; text?: unknown;
  rows?: unknown[][];
}

export const RSB_MAX_PICKS = 1000, RSB_MAX_FREIGHT_ROWS = 2000, RSB_MAX_NOTE = 4000;
const OPS = ['article-levels', 'meeting-note', 'freight-sheet'];
const REG_LEVEL = 'pt_articleLevel', REG_MEET = 'pt_meeting', REG_FREIGHT = 'pt_freight';
const LEVELS = ['easy', 'mid', 'hard'];
const MODES = ['Sea', 'Air', 'Shop', 'LC Air'];

const s = (v: unknown) => String(v == null ? '' : v).trim();
const nf = (n: number) => Number(n).toLocaleString('en-US');
const rowsOf = (v: any): [string, any][] => (v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v) : []).filter(([, r]) => r && typeof r === 'object' && !Array.isArray(r)) as [string, any][];
const NOTE_KEY = /^[A-Za-z0-9_-]{1,60}$/;

/** the page's key of one article (kaLevelKey): lower case, "__" between, characters the tree refuses become "_" */
export const levelKey = (at: unknown, sub: unknown) => (s(at).toLowerCase() + '__' + s(sub).toLowerCase()).replace(/[.$#\[\]\/]/g, '_') || '__';
/** a calendar day written YYYY-MM-DD, DD-MM-YYYY or DD/MM/YYYY (two-digit year = 20xx); the YYYY-MM-DD it is, or null when it is no real day */
export function dayOf(v: unknown): string | null {
  const t = s(v); let y: number, m: number, d: number, g: RegExpMatchArray | null;
  if ((g = t.match(/^(\d{4})-(\d{2})-(\d{2})(?!\d)/))) { y = +g[1]; m = +g[2]; d = +g[3]; }
  else if ((g = t.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4}|\d{2})(?!\d)/))) { d = +g[1]; m = +g[2]; y = +g[3] < 100 ? 2000 + +g[3] : +g[3]; }
  else return null;
  const u = new Date(Date.UTC(y, m - 1, d));
  if (y < 2000 || y > 2100 || u.getUTCFullYear() !== y || u.getUTCMonth() !== m - 1 || u.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
/** the page's mode words */
export function freightMode(v: unknown): string {
  const t = s(v).toLowerCase().replace(/\s+/g, ' ');
  return t === 'lc air' || t === 'lcair' || t === 'lc' ? 'LC Air' : t === 'sea' ? 'Sea' : t === 'air' ? 'Air' : t === 'shop' || t === 'shopify' ? 'Shop' : '';
}
/** a plain number: "1,200" and "1 200" as the page read them; text with a number in it is not a number */
function plainNum(v: unknown): number | null {
  const t = s(v).replace(/[, ]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t); return isFinite(n) ? n : null;
}
const badError = (what: string, bad: { line: number; why: string }[]) => {
  const e: any = new Error(`${nf(bad.length)} ${what}(s) refused, nothing saved: ` + bad.slice(0, 6).map(b => `${b.line > 0 ? 'line ' + b.line + ': ' : ''}${b.why}`).join(' · ') + (bad.length > 6 ? ` and ${bad.length - 6} more` : ''));
  e.bad = bad.slice(0, 50); return e;
};

export function checkReportSavesB(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!OPS.includes(x.op)) return 'Say what to do: set article levels, save a meeting note or upload the freight sheet.';
  if (x.op === 'article-levels') {
    if (!Array.isArray(x.picks) || !x.picks.length) return 'No article levels were sent.';
    if (x.picks.length > RSB_MAX_PICKS) return `That is too many articles (${nf(x.picks.length)}) - send at most ${nf(RSB_MAX_PICKS)} at a time.`;
  }
  if (x.op === 'meeting-note') {
    if (dayOf(x.week) == null || s(x.week) !== dayOf(x.week)) return 'The week has to be the first day of the week, written like 2026-12-06.';
    if (!NOTE_KEY.test(s(x.key))) return 'Which note box? (letters, digits, _ or - only, up to 60)';
    if (x.text != null && typeof x.text !== 'string') return 'The note has to be text.';
    if (String(x.text || '').length > RSB_MAX_NOTE) return `That note is too long (${nf(String(x.text).length)} characters) - the most is ${nf(RSB_MAX_NOTE)}.`;
  }
  if (x.op === 'freight-sheet') {
    if (!Array.isArray(x.rows) || x.rows.length < 2) return 'That file has no rows.';
    if (x.rows.length - 1 > RSB_MAX_FREIGHT_ROWS) return `That sheet has too many lines (${nf(x.rows.length - 1)}) - send at most ${nf(RSB_MAX_FREIGHT_ROWS)} at a time.`;
    if (!Array.isArray(x.rows[0])) return 'The first line of the sheet has to be the column names.';
  }
  return '';
}

/** The freight sheet as the page reads it, then checked: { rows, bad }. Throws only for a sheet missing its columns. */
export function planFreight(sheet: unknown[][]): { rows: any[]; bad: { line: number; why: string }[] } {
  const head = (sheet[0] as unknown[]).map(h => s(h).toLowerCase());
  const at = (names: string[]) => { for (const n of names) { const i = head.indexOf(n); if (i >= 0) return i; } return -1; };
  const ix = { d: at(['date']), no: at(['order / shipment no', 'order no', 'order number', 'shipment no', 'shipment', 'order']), mode: at(['mode']),
    car: at(['carrier']), ctn: at(['cartons', 'boxes']), kg: at(['weight kg', 'weight', 'kg']), pcs: at(['pieces', 'pcs', 'qty']),
    amt: at(['freight', 'amount', 'freight amount']), cur: at(['currency']), note: at(['notes', 'note', 'remarks']) };
  if (ix.d < 0 || ix.no < 0 || ix.mode < 0 || ix.amt < 0) throw new Error('The sheet needs Date, Order / Shipment No, Mode and Freight columns. Download the template to see them.');
  const rows: any[] = [], bad: { line: number; why: string }[] = [], seen = new Map<string, number>();
  for (let i = 1; i < sheet.length; i++) {
    const line = i + 1, r = sheet[i];
    if (!Array.isArray(r)) { bad.push({ line, why: 'not a line of the sheet.' }); continue; }
    const c = (j: number) => (j >= 0 && r[j] != null ? s(r[j]) : '');
    if (!c(ix.no) && !c(ix.amt)) continue;
    const date = dayOf(c(ix.d)), mode = freightMode(c(ix.mode)), amt = plainNum(c(ix.amt)), no = c(ix.no);
    if (!date) { bad.push({ line, why: `the date "${c(ix.d)}" cannot be read (DD-MM-YYYY)` }); continue; }
    if (!no) { bad.push({ line, why: 'no order / shipment number' }); continue; }
    if (no.length > 100) { bad.push({ line, why: 'the order / shipment number is too long' }); continue; }
    if (!mode) { bad.push({ line, why: `mode must be ${MODES.join(', ')}, not "${c(ix.mode)}"` }); continue; }
    if (amt == null || amt < 0) { bad.push({ line, why: `the freight "${c(ix.amt)}" is not a number` }); continue; }
    const fig = (j: number, name: string): number | null => { const t = c(j); if (t === '') return 0; const n = plainNum(t); if (n == null || n < 0) { bad.push({ line, why: `${name} "${t}" is not a number` }); return null; } return n; };
    const cartons = fig(ix.ctn, 'cartons'), kg = fig(ix.kg, 'weight'), pcs = fig(ix.pcs, 'pieces');
    if (cartons == null || kg == null || pcs == null) continue;
    const cur = (c(ix.cur) || 'INR').toUpperCase();
    if (!/^[A-Z]{3}$/.test(cur)) { bad.push({ line, why: `the currency "${c(ix.cur)}" has to be three letters, like INR or USD` }); continue; }
    const carrier = c(ix.car), notes = c(ix.note);
    if (carrier.length > 100) { bad.push({ line, why: 'the carrier name is too long' }); continue; }
    if (notes.length > 500) { bad.push({ line, why: 'the notes are too long (500 characters at most)' }); continue; }
    const id = 'fr_' + (date + '_' + no).replace(/[^A-Za-z0-9]+/g, '_').slice(0, 80);
    if (seen.has(id)) { bad.push({ line, why: `${date} / ${no} is already on line ${seen.get(id)}` }); continue; }
    seen.set(id, line);
    rows.push({ id, date, no, mode, carrier, cartons, kg, pcs, amount: amt, cur, notes });
  }
  return { rows, bad };
}

export async function reportSavesB(email: string, x: RsbInput, d: RsbDeps): Promise<any> {
  const badInput = checkReportSavesB(x);
  if (badInput) throw new Error(badInput);
  const p = await d.perms(email);
  if (!p || p.vendor || !(p.admin === true || p.prodEdit === true)) throw new Error(RSB_NO_RIGHT);
  const nowIso = new Date(d.now()).toISOString();
  const stamp = (v: any) => ({ ...v, by: email, at: nowIso });
  /* the freight sheet is read and checked BEFORE the transaction opens: a refused sheet never takes a lock */
  let plan: { rows: any[]; bad: { line: number; why: string }[] } | null = null;
  if (x.op === 'freight-sheet') {
    plan = planFreight(x.rows!);
    if (plan.bad.length) throw badError('line', plan.bad);
    if (!plan.rows.length) throw new Error('The sheet has no freight rows.');
  }

  return d.tx(async sql => {
    const t = txKit(sql);
    const put = (path: string, v: unknown) => ({ k: 'put', p: path, v, t: nowIso });
    const done = async (changes: object[], screen: string, what: string, extra: object = {}) => {
      if (!changes.length) return { ok: true, repeat: true, written: 0, message: `${what} - nothing to change, it already says that.`, ...extra };
      await t.save(changes, 'server · ' + screen);
      return { ok: true, repeat: false, written: changes.length, message: `${what}.`, ...extra };
    };

    /* ---------- article levels (page: kaLevelsSave) ---------- */
    if (x.op === 'article-levels') {
      const bad: { line: number; why: string }[] = [], want = new Map<string, { at: string; sub: string; level: string }>();
      x.picks!.forEach((c: any, i: number) => {
        const line = i + 1;
        if (!c || typeof c !== 'object') { bad.push({ line, why: 'not an article.' }); return; }
        const at = s(c.articleType), sub = s(c.subtype), lv = s(c.level).toLowerCase();
        if (!at && !sub) { bad.push({ line, why: 'no article type and no subtype.' }); return; }
        if (at.length > 100 || sub.length > 100) { bad.push({ line, why: `${at} / ${sub}: the name is too long.` }); return; }
        if (lv !== '' && !LEVELS.includes(lv)) { bad.push({ line, why: `${at} ${sub}: the level has to be easy, mid, hard or empty, not "${s(c.level)}".` }); return; }
        const key = levelKey(at, sub);
        if (want.has(key)) { bad.push({ line, why: `${at} ${sub} is on more than one line.` }); return; }
        want.set(key, { at, sub, level: lv });
      });
      if (bad.length) throw badError('line', bad);
      await t.lock('report-saves-b:levels');
      const all = await t.get(REG_LEVEL), cur = new Map<string, any>(all && typeof all === 'object' && !Array.isArray(all) ? Object.entries(all) : []);   // an old row may be just the word
      const levelOf = (r: any) => { const l = r && (typeof r === 'object' ? r.level : r); return LEVELS.includes(l) ? l : ''; };
      const changes: object[] = [];
      for (const [key, w] of want) {
        const had = levelOf(cur.get(key));
        if (had === w.level) continue;
        changes.push(put(`${REG_LEVEL}/${key}`, w.level ? stamp({ articleType: w.at, subtype: w.sub, level: w.level }) : null));
      }
      return done(changes, 'article levels', `${nf(want.size)} article(s) checked, ${nf(changes.length)} level(s) changed`, { changed: changes.length });
    }

    /* ---------- one meeting note (page: mtgSaveNote) ---------- */
    if (x.op === 'meeting-note') {
      const week = s(x.week), key = s(x.key), path = `${REG_MEET}/${week}/notes/${key}`, text = String(x.text || '');
      await t.lock('report-saves-b:meeting:' + week);
      const cur = await t.get(path);
      if (text.trim() === '') return done(cur != null && cur !== '' ? [put(path, null)] : [], 'meeting note clear', `Note "${key}" for the week of ${week} cleared`, { week, key });
      return done(cur === text ? [] : [put(path, text)], 'meeting note', `Note "${key}" saved for the week of ${week}`, { week, key });
    }

    /* ---------- the freight sheet (page: mtgFreightSave) ---------- */
    await t.lock('report-saves-b:freight');
    const cur = new Map(rowsOf(await t.get(REG_FREIGHT)));
    const clash: { line: number; why: string }[] = [];
    const changes: object[] = [];
    for (const r of plan!.rows) {
      const old = cur.get(r.id);
      if (old && s(old.no) !== r.no) { clash.push({ line: 0, why: `${r.date} / ${r.no} would replace the stored line for "${s(old.no)}" (same id ${r.id}) - give one of them a different number.` }); continue; }
      const same = !!old && ['date', 'no', 'mode', 'carrier', 'cartons', 'kg', 'pcs', 'amount', 'cur', 'notes'].every(f => old[f] === r[f]);
      if (!same) changes.push(put(`${REG_FREIGHT}/${r.id}`, stamp(r)));
    }
    if (clash.length) throw badError('line', clash);
    return done(changes, 'freight sheet', `${nf(plan!.rows.length)} freight line(s) read, ${nf(changes.length)} saved`, { lines: plan!.rows.length, changed: changes.length });
  }, email);
}
