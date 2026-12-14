/* ACTION · THREE SMALL REPORTS SAVES: CONTRACTOR HEADCOUNT, TEAM SIZE, KARIGAR-ANALYSIS TARGETS (9 Dec).
 *
 * Pages: Replenish-App/src/app/reports/charts.js (the headcount / days / per-day / weekly-target boxes, listener on [data-rephead], line ~416),
 * production-karigar-analysis.js (paTeamSave, ~297) and day-by-day-target.js (kaTargetsSave, ~136). Today the browser writes each with ptPut.
 * All three ALREADY live in the ERP data layer (pt_* registers), not in Firestore, so the paths are the page's own paths and the pages keep
 * reading them unchanged (reports.js / meeting.js / charts.js read pt_contractorHeads, production-karigar-analysis.js reads pt_teamSize,
 * day-by-day-target.js reads pt_kaTargets). Layout:
 *   pt_contractorHeads/<week>/<key>      a PLAIN WHOLE NUMBER (what the page stores; the readers do Number(x) on it, so no { by, at } wrapper)
 *       <week>  YYYY-MM-DD, the week's first day as the page's week picker gives it
 *       <key>   the name as the page keys it (repHeadKey: lower case, . # $ [ ] / dropped, spaces -> _), or _days (working days of the week)
 *   pt_contractorHeads/_settings/perday  one karigar's pieces a day (page: box 'perDay', stored under repHeadKey = "perday"; default 50)
 *   pt_contractorHeads/_settings/target  the weekly pieces target (default 20000)
 *   pt_teamSize/<name key>               { name, sizes: [{ n, from: 'YYYY-MM-DD', by, at }] } a size counts from its date on (page: paTeamKey =
 *                                        trimmed lower case with . $ # [ ] / -> _)
 *   pt_kaTargets                         ONE record { perPerson, by: { <name key>: rupees }, at, setBy } — the page reads it as one record and saves
 *                                        it whole (every box of the dialog is sent every time), so it stays one record here
 * Ops (every one is ONE transaction under one lock, safe to repeat: a value that is already stored writes nothing):
 *   heads        one headcount box of the Reports week view. week + name + value. A week or "_settings"; a whole number, below 0 = 0, fractions
 *                rounded. _days: at most 7, 0 / empty = the default 6. _settings perDay / target: 0 / empty = the default (50 / 20000), as the page
 *                stores the default back. An empty box on a contractor = 0 (the page stores 0; readers treat 0 as "not entered").
 *   team-size    people working under one name from a date (page: paTeamSave): a whole number 1 to 500, a date YYYY-MM-DD; the same date again
 *                REPLACES that date's size, other dates are kept, the list stays in date order. A name with no record counts as one person.
 *   ka-targets   the Monthly targets dialog (page: kaTargetsSave): perPerson (rupees a month, empty = 0) and each name's own target (empty box =
 *                no own target, the name is left out); rounded to whole rupees; saved WHOLE (a name not sent loses its own target, as on the page).
 * Rights (the page's own gates): heads and team-size: admin or "Can edit production entries" — the page's ptCanEdit() = ME.admin || ME.prodEdit,
 * the right 'prodEdit' in the access record (charts.js shows the boxes only to canEdit; paTeamSave starts with ptCanEdit). ka-targets: ADMIN ONLY
 * (kaTargetsSave: "Only an admin sets the targets."; the register rule for pt_kaTargets is admin-write too). No screen section is asked; never a vendor.
 * NOT HERE: the on-screen numbers, the dialogs, the redraw.
 * Differences from the page, on purpose (page bugs NOT copied): a headcount box with text that is not a number was stored as 0 (Number(x)||0) — here it
 * is refused; a contractor name that cleans to nothing wrote to "pt_contractorHeads/<week>/" — here it is refused; a week of any text was stored — here
 * it must be a real date YYYY-MM-DD (or _settings); an unknown name under _settings was stored — here only perDay and target; a target such as
 * "Infinity", "1e9" or "0x10" passed the page's +t >= 0 test — here it must be digits (a decimal is allowed), at most 10,000,000 rupees; a team-size
 * date like 2026-13-45 passed the page's pattern — here it must be a real date; a team-size record hand-edited into an object instead of a list was
 * silently rebuilt without telling — here it is read the same way (list or object) but invalid entries are dropped as the page's reader drops them. */

import { txKit } from './tx-kit.ts';
import type { Sql } from '../../lib/pg.ts';

export const RSA_NO_EDIT = 'Changing an entry needs permission. Ask an admin to switch on "Can edit production entries" for your account — you can still add new entries.';
export const RSA_NOT_ADMIN = 'Only an admin sets the targets.';
export interface RsaPerms { admin?: boolean; vendor?: boolean; prodEdit?: boolean }
export interface RsaDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<RsaPerms | null>;
  now: () => number;
}
export interface RsaInput {
  requestId: string;
  op: 'heads' | 'team-size' | 'ka-targets';
  week?: string; name?: string; value?: unknown;          // heads
  n?: unknown; from?: string;                              // team-size (name above)
  perPerson?: unknown; by?: Record<string, unknown> | null; // ka-targets
}

export const RSA_DEFAULT_DAYS = 6, RSA_DEFAULT_PER_DAY = 50, RSA_DEFAULT_TARGET = 20000;
export const RSA_MAX_HEAD = 1000000, RSA_MAX_RUPEES = 10000000, RSA_MAX_NAMES = 2000;
const OPS = ['heads', 'team-size', 'ka-targets'];
const REG_HEADS = 'pt_contractorHeads', REG_TEAM = 'pt_teamSize', REG_KA = 'pt_kaTargets';

const s = (v: unknown) => String(v == null ? '' : v).trim();
const nf = (n: number) => Number(n).toLocaleString('en-US');
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** a real calendar day, not just the shape of one */
const realDay = (t: string) => { if (!DATE.test(t)) return false; const [y, m, d] = t.split('-').map(Number); const x = new Date(Date.UTC(y, m - 1, d)); return x.getUTCFullYear() === y && x.getUTCMonth() === m - 1 && x.getUTCDate() === d; };
/** the page's repHeadKey */
const headKey = (n: unknown) => s(n).toLowerCase().replace(/[.#$\[\]\/]/g, '').replace(/\s+/g, '_');
/** the page's paTeamKey (paN = trim + lower case) */
const teamKey = (n: unknown) => s(n).toLowerCase().replace(/[.$#\[\]\/]/g, '_');
/** a number typed as text or number; text with a number in it is not a number */
function numOf(v: unknown): number | null {
  if (typeof v === 'number') return isFinite(v) ? v : null;
  const t = s(v).replace(/,/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t); return isFinite(n) ? n : null;
}
/** rupees: digits with an optional decimal, nothing else */
function rupees(v: unknown): number | null {
  const t = typeof v === 'number' ? (isFinite(v) ? String(v) : 'x') : s(v);
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t); return isFinite(n) && n <= RSA_MAX_RUPEES ? n : null;
}

export function checkReportSavesA(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!OPS.includes(x.op)) return 'Say what to do: a headcount box, a team size or the monthly targets.';
  if (x.op === 'heads') {
    const week = s(x.week), key = headKey(x.name);
    if (week !== '_settings' && !realDay(week)) return 'Which week? It has to look like 2026-12-07.';
    if (!key || key.length > 100) return 'Which name? (a box for the week needs a name)';
    if (week === '_settings' && key !== 'perday' && key !== 'target') return 'The settings are the pieces a day (perDay) and the weekly target (target).';
    if (x.value != null && s(x.value) !== '') {
      const n = numOf(x.value);
      if (n == null) return `"${s(x.value)}" is not a number — type digits, or leave the box empty.`;
      if (n > RSA_MAX_HEAD) return `That number is too big (the most is ${nf(RSA_MAX_HEAD)}).`;
    }
  }
  if (x.op === 'team-size') {
    const key = teamKey(x.name);
    if (!key || key.length > 100) return 'Which name?';
    const people = parseInt(s(x.n), 10);
    if (!(people >= 1 && people <= 500) || String(people) !== s(x.n)) return 'How many people work under this name? A whole number, 1 or more (up to 500).';
    if (!realDay(s(x.from))) return 'From which date does this apply? It has to look like 2026-12-07.';
  }
  if (x.op === 'ka-targets') {
    if (x.by != null && (typeof x.by !== 'object' || Array.isArray(x.by))) return 'The names with their own target are missing.';
    if (Object.keys(x.by || {}).length > RSA_MAX_NAMES) return 'That is too many names.';
    if (s(x.perPerson) !== '' && rupees(x.perPerson) == null) return 'The per-person target is rupees a month — a number, or leave it empty.';
    for (const [k, v] of Object.entries(x.by || {})) {
      const key = s(k).toLowerCase();
      if (!key || key.length > 100 || key.includes('/')) return `"${s(k)}" is not a name that can be saved.`;
      if (s(v) !== '' && rupees(v) == null) return `"${s(v)}" is not an amount in rupees.`;
    }
  }
  return '';
}

/** a stored size list read the way the page reads it (a list, or an object of entries); only valid entries, in date order */
function sizesOf(rec: any): { n: number; from: string; by?: string; at?: string }[] {
  const raw = rec ? (Array.isArray(rec.sizes) ? rec.sizes : Object.values(rec.sizes || {})) : [];
  return (raw as any[]).filter(e => e && DATE.test(s(e.from)) && parseInt(e.n, 10) > 0)
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
}

export async function reportSavesA(email: string, x: RsaInput, d: RsaDeps): Promise<any> {
  const bad = checkReportSavesA(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (x.op === 'ka-targets') { if (!p || p.vendor || p.admin !== true) throw new Error(RSA_NOT_ADMIN); }
  else if (!p || p.vendor || !(p.admin === true || p.prodEdit === true)) throw new Error(RSA_NO_EDIT);
  const nowIso = new Date(d.now()).toISOString();

  return d.tx(async sql => {
    const t = txKit(sql);
    const put = (path: string, v: unknown) => ({ k: 'put', p: path, v, t: nowIso });
    const done = async (changes: object[], screen: string, what: string, extra: object = {}) => {
      if (!changes.length) return { ok: true, repeat: true, written: 0, message: `${what} — nothing to change, it already says that.`, ...extra };
      await t.save(changes, 'server · ' + screen);
      return { ok: true, repeat: false, written: changes.length, message: `${what}.`, ...extra };
    };

    /* ---------- one headcount / days / per-day / target box (page: the [data-rephead] listener) ---------- */
    if (x.op === 'heads') {
      const week = s(x.week), key = headKey(x.name), path = `${REG_HEADS}/${week}/${key}`;
      let n = Math.max(0, Math.round(numOf(x.value == null || s(x.value) === '' ? 0 : x.value)!));
      if (key === '_days') n = Math.min(7, n) || RSA_DEFAULT_DAYS;
      if (week === '_settings' && key === 'perday') n = n || RSA_DEFAULT_PER_DAY;
      if (week === '_settings' && key === 'target') n = n || RSA_DEFAULT_TARGET;
      await t.lock('report-saves-a:heads');
      const cur = await t.get(path);
      const label = week === '_settings' ? (key === 'perday' ? 'Pieces a day' : 'Weekly target') : key === '_days' ? `Days worked, week of ${week}` : `${key}, week of ${week}`;
      return done(cur === n ? [] : [put(path, n)], 'report headcount', `${label} set to ${nf(n)}`, { path, value: n });
    }

    /* ---------- people working under one name, from a date (page: paTeamSave) ---------- */
    if (x.op === 'team-size') {
      const key = teamKey(x.name), path = `${REG_TEAM}/${key}`, from = s(x.from), people = parseInt(s(x.n), 10);
      await t.lock('report-saves-a:team');
      const cur = await t.get(path), list = sizesOf(cur);
      const mine = list.find(e => e.from === from);
      const message = `${s(x.name)}: ${nf(people)} ${people === 1 ? 'person' : 'people'} from ${from}`;
      if (mine && parseInt(String(mine.n), 10) === people) return done([], 'team size', message, { key });
      const sizes = list.filter(e => e.from !== from).concat([{ n: people, from, by: email, at: nowIso }]).sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
      return done([put(path, { name: s(x.name), sizes })], 'team size', message, { key, sizes });
    }

    /* ---------- the Monthly targets dialog (page: kaTargetsSave) ---------- */
    const per = s(x.perPerson), clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(x.by || {})) { if (s(v) === '') continue; clean[s(k).toLowerCase()] = Math.round(rupees(v)!); }
    const rec = { perPerson: per ? Math.round(rupees(per)!) : 0, by: clean, at: nowIso, setBy: email };
    await t.lock('report-saves-a:ka-targets');
    const cur = await t.get(REG_KA);
    const strip = (r: any) => (r && typeof r === 'object' ? { perPerson: Number(r.perPerson) || 0, by: Object.entries(r.by && typeof r.by === 'object' ? r.by : {}).sort(([a], [b]) => (a < b ? -1 : 1)) } : null);
    const unchanged = !!cur && same(strip(cur), strip(rec));
    return done(unchanged ? [] : [put(REG_KA, rec)], 'karigar targets', `Targets saved: ${nf(rec.perPerson)} a person, ${nf(Object.keys(clean).length)} own target(s)`, { record: rec });
  }, email);
}
