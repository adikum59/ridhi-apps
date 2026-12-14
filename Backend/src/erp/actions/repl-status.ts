/* ACTION · REPLENISHMENT PER-SKU NOTES AND SWITCHES (9 Dec, Replenishment data moves from Firestore into the ERP data layer).
 *
 * Pages: Replenish-App/src/app/replenishment/replenishment.js (status override, ~470), article-review.js (priority 188, required qty 206, remark 213),
 * top-asin.js (remark 268, production log 303), minutes-of-meeting.js (MOM log 59), priority.js (hidden list 218). Today every one of them writes ONE FIELD
 * of ONE Firestore document (repl/prodstatus: a map of SKU -> value, merged by the browser). Here each former field is a REGISTER of its own, one
 * keyed row per SKU, written by the server as the signed-in person in ONE transaction:
 *
 *   register                   was (repl/prodstatus field)   row  rp_<field>/<SKU>
 *   rp_statusOverride/<SKU>    statusOverride                { value: 'Listed' | 'Need Listing' | 'Discontinue' | 'Use In Mix', by, at }
 *   rp_prioOverride/<SKU>      prioOverride                  { value: 'P1' | 'P2' | 'P3' | 'P4' | 'Excess', by, at }
 *   rp_reqQty/<SKU>            reqQty                        { value: whole number 0 or more, by, at }
 *   rp_remark/<SKU>            remark                        { value: text up to 400 characters, by, at }
 *   rp_prodlog/<SKU>           prodlog                       { log: [{ id, d: 'YYYY-MM-DD', note (400), by, at }, newest first], by, at }
 *   rp_momlog/<SKU>            momlog                        { log: [{ id, d: 'YYYY-MM-DD HH:MM', note (600), by, at }, newest first], by, at }
 *   rp_hidden/<SKU>            hidden                        { value: true, by, at }
 * <SKU> is the page's skuKey: trimmed and UPPER CASE (the key may not contain "/"). A set writes ONE row; clearing (blank / null) DELETES the row —
 * so two people changing two SKUs, or the same SKU at different times, can no longer wipe each other's map (the lost-update risk of one big map).
 * The two logs are append-only: each entry has an id taken from the request (e_<requestKey>), so a repeat finds its own entry and writes nothing twice.
 *
 *   status       set / clear the manual Production Status of a SKU (blank = back to Auto, the India status)     value: one of the four names
 *   priority     set / clear a SKU's priority by hand (P1-P4 or Excess; "1" = P1, "excess" = Excess)
 *   req-qty      set / clear the Req. Qty typed for a SKU (whole units only; blank = use the projection)
 *   remark       set / clear a SKU's remark (the same remark on Article Review and Top ASIN Status)
 *   prod-log     add a dated note to a SKU's production log (Top ASIN Status "+ Log"); never edits or removes an entry
 *   mom-log      add a dated, timed, signed note to a SKU's minutes of meeting (Article Review "+ MOM"); append only
 *   hide         hide SKUs from every Replenishment view (the pasted list, any number up to 1000); a SKU already hidden is left as it is
 *   unhide       bring named SKUs back
 *   unhide-all   bring every hidden SKU back
 * Rights: the page's gate is the Firestore rule canRepl (perms.repl, or admin) with the three screens' sections from replTabs. Here: admin, or the
 * section of the screen that writes it in replTabs/tabs — 'repl' (status, hide, unhide), 'article' (priority, req-qty, remark, mom-log),
 * 'top' (remark, prod-log) — and a person with the old "whole ERP" switch (perms.repl true) and no sections chosen. Never a vendor.
 * NOT HERE (page bugs / quirks not copied): the remark was saved under the SKU AS TYPED (not upper case) while every other map used the upper-case
 * key, so one SKU could hold two remarks — here it is always the upper-case key (a copy of old data must fold them); the page saved the WHOLE log array
 * of a SKU (a second person's note could be lost) — here a note is one append inside the transaction, refused when the log would pass 500 notes;
 * the page cut a too-long remark / note to 400 / 600 characters silently — kept (cut, and the answer says "cut"); a log note was dated by the
 * browser's own clock — here by the India clock (UTC+5:30) of the server; the old "map" field of prodlog (plain strings, date "—") is migration,
 * not a save; the monthly projection override (repl/projoverride) is another group. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey } from './tx-kit.ts';
import type { Tx } from './tx-kit.ts';

export const RPL_NO_RIGHT = 'Changing Replenishment notes needs access to this screen. Ask an admin to switch on the section for your account.';
export const RPL_STATUSES = ['Listed', 'Need Listing', 'Discontinue', 'Use In Mix'];
export const RPL_PRIOS = ['P1', 'P2', 'P3', 'P4', 'Excess'];
export const RPL_LOG_MAX = 500;
export const RPL_HIDE_MAX = 1000;
export interface ReplPerms { admin?: boolean; vendor?: boolean; repl?: boolean; tabs?: string[]; replTabs?: string[] }
export interface ReplDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<ReplPerms | null>;
  now: () => number;
}
export type ReplOp = 'status' | 'priority' | 'req-qty' | 'remark' | 'prod-log' | 'mom-log' | 'hide' | 'unhide' | 'unhide-all';
export interface ReplInput { requestId: string; op: ReplOp; sku?: string; value?: unknown; note?: string; skus?: string[] }

const OPS: ReplOp[] = ['status', 'priority', 'req-qty', 'remark', 'prod-log', 'mom-log', 'hide', 'unhide', 'unhide-all'];
/** the screen sections (replTabs keys) that may write each op; any one of them is enough */
const SECTIONS: Record<ReplOp, string[]> = {
  status: ['repl'], priority: ['article'], 'req-qty': ['article'], remark: ['article', 'top'], 'prod-log': ['top'], 'mom-log': ['article'],
  hide: ['repl'], unhide: ['repl'], 'unhide-all': ['repl'],
};
const REG: Partial<Record<ReplOp, string>> = {
  status: 'rp_statusOverride', priority: 'rp_prioOverride', 'req-qty': 'rp_reqQty', remark: 'rp_remark', 'prod-log': 'rp_prodlog', 'mom-log': 'rp_momlog',
  hide: 'rp_hidden', unhide: 'rp_hidden', 'unhide-all': 'rp_hidden',
};

const s = (v: unknown) => String(v == null ? '' : v).trim();
const nf = (n: number) => Number(n).toLocaleString('en-US');
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** the page's skuKey */
const skuKey = (v: unknown) => s(v).toUpperCase();
const skuOk = (k: string) => k.length >= 1 && k.length <= 100 && !k.includes('/');
const isoIndia = (now: number) => new Date(now + 330 * 60000).toISOString();     // India clock written as if it were UTC

export function checkReplStatus(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!OPS.includes(x.op)) return 'Say what to do: status, priority, required quantity, remark, production log, minutes of meeting, hide or unhide.';
  if (x.op === 'unhide-all') return '';
  if (x.op === 'hide' || x.op === 'unhide') {
    if (!Array.isArray(x.skus) || !x.skus.length) return 'Nothing pasted.';
    if (x.skus.length > RPL_HIDE_MAX) return `Too many SKUs in one go — ${nf(RPL_HIDE_MAX)} at most.`;
    if (x.skus.some((k: unknown) => typeof k !== 'string')) return 'A SKU is not text.';
    const keys = x.skus.map(skuKey).filter(Boolean);
    if (!keys.length) return 'Nothing pasted.';
    if (keys.some((k: string) => !skuOk(k))) return 'A SKU is not valid (up to 100 characters, no "/").';
    return '';
  }
  if (typeof x.sku !== 'string' || !skuOk(skuKey(x.sku))) return 'Which SKU? (up to 100 characters, no "/")';
  if (x.op === 'prod-log' || x.op === 'mom-log') {
    if (typeof x.note !== 'string') return 'Write the note.';
    if (!s(x.note)) return 'Write the note.';
    return '';
  }
  if (x.value != null && typeof x.value === 'object') return 'That value is not valid.';
  if (typeof x.value === 'string' && x.value.length > 5000) return 'That value is too long.';
  return '';
}

/** one cleared-or-valid value per op, in the page's own words; null = clear */
function cleanValue(op: ReplOp, raw: unknown): { value: string | number | null; cut?: boolean } {
  const txt = s(raw);
  if (op === 'status') {
    if (!txt) return { value: null };
    const hit = RPL_STATUSES.find(o => o.toLowerCase() === txt.toLowerCase());
    if (!hit) throw new Error(`"${txt}" is not a status — use ${RPL_STATUSES.join(', ')}, or leave it blank for Auto.`);
    return { value: hit };
  }
  if (op === 'priority') {
    const v = txt.toUpperCase().replace(/^P?([1-4])$/, 'P$1');
    if (!v) return { value: null };
    if (!['P1', 'P2', 'P3', 'P4', 'EXCESS'].includes(v)) throw new Error(`"${txt}" is not a priority — use P1…P4 or Excess, or leave it blank.`);
    return { value: v === 'EXCESS' ? 'Excess' : v };
  }
  if (op === 'req-qty') {
    if (txt === '') return { value: null };
    if (!/^\d+$/.test(txt) || txt.length > 9) throw new Error(`"${txt}" is not a quantity — whole units only, or leave it blank for the projection.`);
    return { value: Number(txt) };
  }
  /* remark */
  if (!txt) return { value: null };
  return txt.length > 400 ? { value: txt.slice(0, 400), cut: true } : { value: txt };
}

export async function replStatus(email: string, x: ReplInput, d: ReplDeps): Promise<any> {
  const bad = checkReplStatus(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor) throw new Error(RPL_NO_RIGHT);
  const mine = ([] as string[]).concat(p.tabs || [], p.replTabs || []);
  /* sections chosen = those decide; none chosen = the old "whole ERP" switch (the page: ME.tabs = all when perms.repl and no tabs) */
  const allowed = p.admin === true || (mine.length ? SECTIONS[x.op].some(sec => mine.includes(sec)) : p.repl === true);
  if (!allowed) throw new Error(RPL_NO_RIGHT);
  const nowMs = d.now(), nowIso = new Date(nowMs).toISOString();
  const rk = requestKey(email, 'repl-status', x.requestId);
  const put = (path: string, v: unknown) => ({ k: 'put', p: path, v, t: nowIso });

  return d.tx(async sql => {
    const t: Tx = txKit(sql);

    /* ---------- hide / unhide / unhide-all (page: saveHidden) ---------- */
    if (x.op === 'hide' || x.op === 'unhide' || x.op === 'unhide-all') {
      await t.lock('repl-status:rp_hidden');
      const cur: Record<string, any> = (await t.get('rp_hidden')) || {};
      const have = (k: string) => !!cur[k] && typeof cur[k] === 'object';
      const asked = x.op === 'unhide-all' ? Object.keys(cur).filter(have) : [...new Set((x.skus as string[]).map(skuKey).filter(Boolean))];
      const dupes = x.op === 'unhide-all' ? 0 : (x.skus as string[]).map(skuKey).filter(Boolean).length - asked.length;
      const todo = asked.filter(k => (x.op === 'hide' ? !have(k) : have(k)));
      const left = asked.length - todo.length;
      if (x.op === 'hide' && Object.keys(cur).filter(have).length + todo.length > 20000) throw new Error('The hidden list would be too long (20,000 SKUs) — unhide some first.');
      if (!todo.length) {
        const message = x.op === 'hide' ? 'All of those are already hidden.' : x.op === 'unhide' ? 'None of those are hidden.' : 'Nothing is hidden.';
        return { ok: true, repeat: true, op: x.op, changed: 0, already: left, message };
      }
      const row = (k: string) => put(`rp_hidden/${k}`, x.op === 'hide' ? { value: true, by: email, at: nowIso } : null);
      await t.save(todo.map(row), 'server · replenishment hidden list');
      const message = x.op === 'hide'
        ? `Hid ${nf(todo.length)}` + (dupes ? ` · ${nf(dupes)} repeated in the paste` : '') + (left ? ` · ${nf(left)} already hidden` : '')
        : x.op === 'unhide' ? `Unhid ${nf(todo.length)}` + (left ? ` · ${nf(left)} were not hidden` : '') : 'All unhidden.';
      return { ok: true, repeat: false, op: x.op, changed: todo.length, already: left, skus: todo.slice(0, 50), message };
    }

    const sku = skuKey(x.sku), path = `${REG[x.op]}/${sku}`;
    await t.lock('repl-status:' + path);
    const cur = await t.get(path);

    /* ---------- the two logs: one dated note added, nothing ever edited or removed ---------- */
    if (x.op === 'prod-log' || x.op === 'mom-log') {
      const mom = x.op === 'mom-log', max = mom ? 600 : 400;
      const full = s(x.note), note = full.slice(0, max);
      const log: any[] = Array.isArray(cur && cur.log) ? cur.log : [];
      const id = 'e_' + rk;
      const had = log.find(e => e && e.id === id);
      if (had) return { ok: true, repeat: true, op: x.op, sku, entry: had, count: log.length, message: 'That note is already in the log.' };
      if (log.length >= RPL_LOG_MAX) throw new Error(`${sku} already has ${nf(RPL_LOG_MAX)} notes in this log — start a new log in the remark instead.`);
      const iso = isoIndia(nowMs);
      const entry = { id, d: mom ? iso.slice(0, 10) + ' ' + iso.slice(11, 16) : iso.slice(0, 10), note, by: email, at: nowIso };
      await t.save([put(path, { log: [entry, ...log], by: email, at: nowIso })], `server · replenishment ${mom ? 'minutes of meeting' : 'production log'}`);
      return { ok: true, repeat: false, op: x.op, sku, entry, count: log.length + 1, cut: full.length > max, message: 'Note added.' + (full.length > max ? ` It was cut to ${max} characters.` : '') };
    }

    /* ---------- one value of one SKU: set it, or clear it (a clear deletes the row) ---------- */
    const { value, cut } = cleanValue(x.op, x.value);
    const before = cur && typeof cur === 'object' && cur.value !== undefined ? cur.value : null;
    if (same(before, value)) return { ok: true, repeat: true, op: x.op, sku, value, message: value == null ? 'Nothing was set.' : 'Already saved.' };
    const row = value == null ? null : { value, by: email, at: nowIso };
    await t.save([put(path, row)], 'server · replenishment ' + x.op);
    return { ok: true, repeat: false, op: x.op, sku, value, cut: !!cut, message: value == null ? 'Cleared.' : 'Saved.' + (cut ? ' It was cut to 400 characters.' : '') };
  }, email);
}
