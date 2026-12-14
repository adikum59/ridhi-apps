/* ACTION · MASTER LISTS, EVERY SAVE ON THE MASTERS SCREEN (9 Dec, masters phase part 2).
 *
 * Pages: Replenish-App/src/app/masters/masters.js (mstSave, mstNextKey / mstClaimNew, fabWidthSave, fabGreigeSave, colourPrintSave, ruffleRuleSave,
 * printRuleSave) and masters-spreadsheet.js (mstSheetPlan, mstSheetRun). Every entry form is checked against these lists, so a wrong row here is
 * wrong on every screen. Today each save is written by the browser (ptPut / ptCas / ptPatch); here, as the signed-in person, in ONE transaction
 * each, under a lock on the list, every row written with compare-and-set (somebody else's change in between = nothing is written):
 *   save          add or edit one row of a code-and-name list (pt_masters/<list>/<key>): a code and a name; the code is not used by another row
 *                 (case does not matter); a list with a parent (article subtype → article type) needs its parent; retiring a row is refused while
 *                 rows still in use belong to it; the fabric list also takes a width in inches (1 to 200, empty = none). A new row's key comes
 *                 from the request (m_<id>), so a repeat finds it and writes nothing twice. createdAt/createdBy only on a new row; modifiedAt/By
 *                 on every save; fields the page does not show are kept. NOTHING IS EVER DELETED — a row is retired (active:false)
 *   fabric-width  one fabric's width box (1 to 200 inches, empty = none); the rest of the row is kept
 *   fabric-greige the name the fabric's greige is bought under; one greige name belongs to ONE fabric in use (spaces folded, case ignored)
 *   colour-print  whether a colour is ever printed (noPrint:true when not)
 *   ruffle        one ruffle rule per subtype + size (pt_masters/ruffleRule = a small list, written whole, so only with compare-and-set): the
 *                 fabric must be an active fabric of the Fabric Type master, metres more than nothing (3 places); a combination that has a
 *                 ruffle product in the master database; both empty removes the rule
 *   print-rule    one printing rule per article type + subtype (pt_masters/printRule): only the field that changed moves; the fabric is "by width"
 *                 or an active fabric; panels a piece 0 to 20; the article + subtype must be in the master database; nothing said = rule removed
 *   import        a filled spreadsheet (rows as read from the file): the same rules as the edit box per row, rows that break one are refused and
 *                 left alone, the rest are written ALL TOGETHER or not at all
 * Rights: admin for every list save, width, greige, colour and import (page: ME.admin); the two rule lists need admin or "Can edit production
 * entries" (prodEdit — the page's ptCanEdit). Never a vendor.
 * NOT HERE: the "In records" usage count (a display only — the page counts it from the registers to warn before a rename; the save never refused
 * on it); the dialogs and the on-screen numbers; the file reading (csv / xlsx) — the page sends the rows it read. Differences from the page, on purpose:
 * a parent code must exist in the parent list (the page only checked it was not empty), a state or a number that is not understood is refused
 * (the page's boxes could not send one), a missing state / width / parent in an EDIT keeps what is stored (the page's dialog always sent them),
 * new rows get an m_<id> key instead of r<N> (a repeat must find its own row; the page's next-key guess stays safe with them), and the print rule's
 * article + subtype is looked up in pt_masterDB only (the page's list also holds custom SKUs). The page's quirk is kept: a print-rule edit is checked
 * against the fabric already on the rule too, so a rule whose fabric was retired needs its fabric changed first. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf, CHANGED } from './tx-kit.ts';
import type { Tx } from './tx-kit.ts';

export const MST_NOT_ADMIN = 'Only an admin can change a master list.';
export const MST_NO_EDIT = 'Changing an entry needs permission. Ask an admin to switch on "Can edit production entries" for your account — you can still add new entries.';
export const MST_BY_WIDTH = '*';
export interface MstPerms { admin?: boolean; vendor?: boolean; prodEdit?: boolean }
export interface MstDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<MstPerms | null>;
  now: () => number;
}
export interface MstInput {
  requestId: string;
  op: 'save' | 'fabric-width' | 'fabric-greige' | 'colour-print' | 'ruffle' | 'print-rule' | 'import';
  list?: string; key?: string; values?: Record<string, any>; value?: unknown; prints?: boolean;
  subtype?: string; size?: string; fabric?: string; meters?: unknown; patch?: Record<string, any>; rows?: unknown[][];
}

const s = (v: unknown) => String(v == null ? '' : v).trim();
const nf = (n: number) => Number(n).toLocaleString('en-US');
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/* the code-and-name lists: [label, parent list] (page: MASTERS) */
const LISTS: Record<string, { label: string; parent?: string }> = {
  articleType: { label: 'Article type' }, articleSubtype: { label: 'Article subtype', parent: 'articleType' }, colour: { label: 'Colour' },
  size: { label: 'Size' }, fabricType: { label: 'Fabric type' }, packOf: { label: 'Pack of' }, employmentType: { label: 'Employment type' },
  department: { label: 'Department' },
};
const label = (k: string) => LISTS[k].label.toLowerCase();
const OPS = ['save', 'fabric-width', 'fabric-greige', 'colour-print', 'ruffle', 'print-rule', 'import'];
const RULE_OPS = ['ruffle', 'print-rule'];
const PRINT_DIRS = ['Horizontal', 'Vertical'], PRINT_ISSUE = ['running', 'cut'], PRINT_LAYS = ['width', 'length'];

const rowsOf = (v: any): [string, any][] => (v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v) : []).filter(([, r]) => r && typeof r === 'object' && !Array.isArray(r)) as [string, any][];
const rufKey = (sub: unknown, size: unknown) => s(sub).toLowerCase() + '|' + s(size).toLowerCase().replace(/\s+/g, '');
const printKey = (at: unknown, sub: unknown) => s(at).toLowerCase() + '|' + s(sub).toLowerCase();
const isRuffle = (m: any) => !!(m && (m.isRuffle === true || /ruffle/i.test(s(m.subtype))));
/** a width or metres: a plain number, not text with a number in it */
const plain = (t: string): number | null => { if (t === '' || !/^-?\d+(\.\d+)?$/.test(t)) return null; const n = Number(t); return isFinite(n) ? n : null; };

export function checkMasterLists(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!OPS.includes(x.op)) return 'Say what to do: save a row, a width, a greige name, a colour print setting, a ruffle rule, a print rule or an import.';
  const long = (o: any) => Object.values(o || {}).some(f => typeof f === 'string' && f.length > 200);
  if (x.op === 'save' || x.op === 'import') if (typeof x.list !== 'string' || !LISTS[x.list]) return 'Pick a list — that one is not a code-and-name master list.';
  if (x.op === 'save') {
    if (!x.values || typeof x.values !== 'object' || Array.isArray(x.values)) return 'The form values are missing.';
    if (long(x.values)) return 'A box is too long.';
  }
  if (['save', 'fabric-width', 'fabric-greige', 'colour-print'].includes(x.op) && x.key != null && (s(x.key).includes('/') || s(x.key).length > 100)) return 'That row key is not valid.';
  if (['fabric-width', 'fabric-greige', 'colour-print'].includes(x.op) && !s(x.key)) return 'Which row? (key)';
  if (x.op === 'fabric-width' || x.op === 'fabric-greige') if (x.value != null && (typeof x.value === 'object' || String(x.value).length > 200)) return 'That value is not valid.';
  if (x.op === 'colour-print' && typeof x.prints !== 'boolean') return 'Say whether the colour is printed (yes or no).';
  if (x.op === 'ruffle') {
    if (!s(x.subtype) || !s(x.size)) return 'Which subtype and size?';
    if (long({ a: x.subtype, b: x.size, c: x.fabric, d: String(x.meters ?? '') })) return 'A box is too long.';
  }
  if (x.op === 'print-rule') {
    if (!s(x.key) || s(x.key).length > 300) return 'Which article and subtype? (key)';
    if (!x.patch || typeof x.patch !== 'object' || Array.isArray(x.patch)) return 'Nothing to change.';
    const bad = Object.keys(x.patch).filter(k => !['print', 'fabric', 'dir', 'issueAs', 'panels', 'lay'].includes(k));
    if (bad.length) return `The printing rule has no field "${bad[0]}".`;
    if (long(x.patch)) return 'A box is too long.';
  }
  if (x.op === 'import') {
    if (!Array.isArray(x.rows) || x.rows.length < 2) return 'That file has no rows.';
    if (x.rows.length > 5000) return 'That file has too many rows — split it.';
    if (x.rows.some((r: unknown) => !Array.isArray(r) || r.length > 40)) return 'That file is not a table of rows and columns.';
    if (x.rows.some((r: any[]) => r.some(c => c != null && String(c).length > 300))) return 'A cell in that file is too long.';
  }
  return '';
}

/* ---------- the spreadsheet plan (page: mstSheetPlan) ---------- */
export interface SheetItem { k: string; row: any; isNew: boolean; changes: string[] }
export function mstSheetPlan(list: string, rows: unknown[][], cur: [string, any][], parents: [string, any][] | null,
  kidsOf: (code: string) => number, email: string, nowIso: string, newKey: (n: number) => string): { err?: string; set?: SheetItem[]; skip?: { row: number; why: string }[] } {
  const def = LISTS[list];
  if (!rows || rows.length < 2) return { err: 'That file has no rows.' };
  const head = (rows[0] || []).map(h => s(h).toLowerCase());
  const at = (names: string[]) => { for (const n of names) { const i = head.indexOf(n); if (i >= 0) return i; } return -1; };
  const iC = at(['code']), iN = at(['name', 'desc', 'description']);
  if (iC < 0 || iN < 0) return { err: 'The file needs Code and Name columns. Download the template to see them.' };
  const iP = at(['belongs to', 'parent', 'parent code']), iW = at(['width (inches)', 'width', 'width in']), iG = at(['greige name', 'greige']);
  const iPr = at(['printed', 'printed?']), iS = at(['state', 'status', 'active']);
  const byCode = new Map<string, [string, any]>(cur.map(([k, r]) => [s(r.code).toLowerCase(), [k, r]]));
  const set: SheetItem[] = [], skip: { row: number; why: string }[] = [], seen = new Map<string, number>(), greigeTaken = new Map<string, string>();
  if (list === 'fabricType') cur.forEach(([, r]) => { if (s(r.greige)) greigeTaken.set(s(r.greige).toLowerCase(), s(r.code).toLowerCase()); });
  for (let i = 1; i < rows.length; i++) {
    const cell = (j: number) => (j >= 0 && rows[i][j] != null ? s(rows[i][j]) : '');
    const code = cell(iC), desc = cell(iN), line = i + 1;
    if (!code && !desc) continue;
    if (!code) { skip.push({ row: line, why: 'no code.' }); continue; }
    const ck = code.toLowerCase();
    if (seen.has(ck)) { skip.push({ row: line, why: `code ${code} is also on row ${seen.get(ck)}.` }); continue; }
    seen.set(ck, line);
    if (!desc) { skip.push({ row: line, why: `${code} has no name.` }); continue; }
    const found = byCode.get(ck), r = found ? found[1] : null;
    /* the code is how the row is FOUND — matched without regard to case, and kept as it was written */
    const row: any = Object.assign({}, r || { createdAt: nowIso, createdBy: email }, { code: r ? r.code : code, desc });
    const changes: string[] = [];
    if (r && s(r.desc) !== desc) changes.push(`name ${r.desc || '—'} → ${desc}`);
    if (def.parent && iP >= 0) {
      const pc = cell(iP);
      const p = pc && (parents || []).map(([, x]) => x).find(x => s(x.code).toLowerCase() === pc.toLowerCase() && x.active !== false);
      if (!p) { skip.push({ row: line, why: `${code}: "${pc || 'nothing'}" is not a ${label(def.parent)} in use.` }); continue; }
      if (s(r ? r.parentCode : '') !== s(p.code)) changes.push(`belongs to ${p.code}`);
      row.parentCode = p.code;
    } else if (def.parent && !r) { skip.push({ row: line, why: `${code}: say which ${label(def.parent)} it belongs to.` }); continue; }
    if (list === 'fabricType' && iW >= 0) {
      const t = cell(iW), w = plain(t);
      if (t && !(w != null && w > 0 && w <= 200)) { skip.push({ row: line, why: `${code}: width "${t}" is not inches between 1 and 200.` }); continue; }
      const before = r && r.widthIn != null ? r.widthIn : '';
      if (t) row.widthIn = w; else delete row.widthIn;
      if (String(before) !== String(t ? w : '')) changes.push(t ? `width ${w}"` : 'width removed');
    }
    if (list === 'fabricType' && iG >= 0) {
      const g = cell(iG).replace(/\s+/g, ' ');
      const owner = g && greigeTaken.get(g.toLowerCase());
      if (owner && owner !== ck) { skip.push({ row: line, why: `${code}: greige "${g}" already belongs to ${owner.toUpperCase()}.` }); continue; }
      if (r && r.greige && s(r.greige).toLowerCase() !== g.toLowerCase()) greigeTaken.delete(s(r.greige).toLowerCase());
      if (g) greigeTaken.set(g.toLowerCase(), ck);
      if (s(r && r.greige) !== g) changes.push(g ? `greige ${g}` : 'greige removed');
      if (g) row.greige = g; else delete row.greige;
    }
    if (list === 'colour' && iPr >= 0 && cell(iPr)) {
      const t = cell(iPr).toLowerCase();
      const yes = /^(y|yes|printed|true|1)$/.test(t), no = /^(n|no|no printing|false|0)$/.test(t);
      if (!yes && !no) { skip.push({ row: line, why: `${code}: Printed has to be yes or no, not "${cell(iPr)}".` }); continue; }
      if ((!!r && r.noPrint === true) !== no) changes.push(no ? 'not printed' : 'printed');
      if (no) row.noPrint = true; else delete row.noPrint;
    }
    if (iS >= 0 && cell(iS)) {
      const t = cell(iS).toLowerCase();
      const off = /^(retired|no|inactive|off)$/.test(t), on = /^(in use|yes|active|on)$/.test(t);
      if (!off && !on) { skip.push({ row: line, why: `${code}: State has to be "in use" or "retired", not "${cell(iS)}".` }); continue; }
      if (off && r && r.active !== false) {
        const kids = kidsOf(s(r.code));
        if (kids) { skip.push({ row: line, why: `${code}: ${nf(kids)} row(s) still belong to it — retire those first.` }); continue; }
      }
      if (r && (r.active !== false) !== on) changes.push(on ? 'back in use' : 'retired');
      row.active = on;
    } else if (!r) row.active = true;
    if (r && !changes.length) continue;                      // says what the screen already says
    row.modifiedAt = nowIso; row.modifiedBy = email;
    set.push({ k: found ? found[0] : newKey(set.length), row, isNew: !r, changes: r ? changes : ['new'] });
  }
  return { set, skip };
}

const lost = 'was changed by someone else just now — nothing was saved. Press Refresh and try again.';
async function write(t: Tx, path: string, expect: unknown, next: unknown, what: string) {
  if ((await t.cas(path, expect ?? null, next)) === CHANGED) throw new Error(`${what} ${lost}`);
}

/** The active fabrics a rule may name (page: cutFabrics): description before code, case-folded duplicates once. */
async function activeFabrics(t: Tx): Promise<string[]> {
  const seen = new Set<string>(), out: string[] = [];
  for (const [, f] of rowsOf(await t.get('pt_masters/fabricType'))) {
    if (f.active === false) continue;
    const name = s(f.desc || f.code), k = name.toLowerCase();
    if (!name || seen.has(k)) continue;
    seen.add(k); out.push(name);
  }
  return out;
}

export async function masterLists(email: string, x: MstInput, d: MstDeps): Promise<any> {
  const bad = checkMasterLists(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  const ruleOp = RULE_OPS.includes(x.op);
  if (!p || p.vendor) throw new Error(ruleOp ? MST_NO_EDIT : MST_NOT_ADMIN);
  if (p.admin !== true && !(ruleOp && p.prodEdit === true)) throw new Error(ruleOp ? MST_NO_EDIT : MST_NOT_ADMIN);
  const nowIso = new Date(d.now()).toISOString();
  const rk = requestKey(email, 'master-lists', x.requestId);

  return d.tx(async sql => {
    const t = txKit(sql);
    const listRows = async (l: string) => rowsOf(await t.get('pt_masters/' + l));
    const kidsOf = async (l: string) => {                                    // rows in use that belong to a row of list l, by the parent's code
      const kidLists = Object.keys(LISTS).filter(k => LISTS[k].parent === l);
      const all: any[] = []; for (const k of kidLists) for (const [, r] of await listRows(k)) if (r.active !== false) all.push(r);
      return { kidLists, all };
    };

    /* ---------- add / edit one row (page: mstSave) ---------- */
    if (x.op === 'save') {
      const list = x.list!, def = LISTS[list], v = x.values!;
      const code = s(v.code), desc = s(v.desc);
      if (!code) throw new Error('Give it a code.');
      if (!desc) throw new Error('Give it a name.');
      await t.lock('master-list:' + list);
      const rows = await listRows(list);
      const rkey = s(x.key);
      const newKey = 'm_' + rk;
      if (!rkey && rows.some(([k]) => k === newKey)) return { ok: true, repeat: true, list, key: newKey, message: `"${desc}" is already added.` };
      const existing = rkey ? (rows.find(([k]) => k === rkey) || [])[1] || null : null;
      if (rkey && !existing) throw new Error('That row is not on the list any more — press Refresh.');
      const clash = rows.find(([k, r]) => k !== rkey && s(r.code).toLowerCase() === code.toLowerCase());
      if (clash) throw new Error(`The code "${code}" is already used by "${clash[1].desc || clash[1].code}".`);
      if (v.active != null && !['in use', 'retired'].includes(s(v.active))) throw new Error('State has to be "in use" or "retired".');
      const active = v.active == null ? (existing ? existing.active !== false : true) : s(v.active) !== 'retired';
      let parentCode: string | undefined;
      if (def.parent) {
        const pc = s(v.parentCode ?? (existing && existing.parentCode));
        if (!pc) throw new Error(`Pick which ${label(def.parent)} this belongs to.`);
        const parent = (await listRows(def.parent)).map(([, r]) => r).find(r => s(r.code) === pc);
        if (!parent) throw new Error(`"${pc}" is not on the ${label(def.parent)} list.`);
        if (parent.active === false && s(existing && existing.parentCode) !== pc) throw new Error(`"${parent.desc || parent.code}" is retired — pick a ${label(def.parent)} that is in use.`);
        parentCode = pc;
      }
      /* retiring a parent would leave its children pointing at something no form will offer */
      if (existing && !active && existing.active !== false) {
        const { kidLists, all } = await kidsOf(list);
        const kids = all.filter(r => s(r.parentCode) === s(existing.code));
        if (kids.length) throw new Error(`${nf(kids.length)} ${label(kidLists[0])}(s) still belong to "${existing.desc || existing.code}": ${kids.slice(0, 4).map(k => k.desc || k.code).join(', ')}`
          + `${kids.length > 4 ? ` and ${kids.length - 4} more` : ''}. Retire those first.`);
      }
      const row: any = Object.assign({}, existing || { createdAt: nowIso, createdBy: email }, { code, desc, active, modifiedAt: nowIso, modifiedBy: email });
      if (parentCode !== undefined) row.parentCode = parentCode;
      if (list === 'fabricType' && v.widthIn !== undefined) {
        const txt = s(v.widthIn), w = plain(txt);
        if (txt && !(w != null && w > 0 && w <= 200)) throw new Error('A width is in inches — something between 1 and 200, or leave it empty.');
        if (txt) row.widthIn = w; else delete row.widthIn;
      }
      const key = rkey || newKey;
      await write(t, `pt_masters/${list}/${key}`, existing, row, 'This row');
      return { ok: true, repeat: false, list, key, row,
        message: existing ? `"${desc}" saved.` + (row.active ? '' : ' It is retired, so no form will offer it any more — records that already use it are untouched.')
          : `"${desc}" added to ${def.label.toLowerCase()}. Every entry form will accept it from now on.` };
    }

    /* ---------- one field of one row: width, greige name, printed ---------- */
    if (x.op === 'fabric-width' || x.op === 'fabric-greige' || x.op === 'colour-print') {
      const list = x.op === 'colour-print' ? 'colour' : 'fabricType', key = s(x.key);
      await t.lock('master-list:' + list);
      const rows = await listRows(list);
      const found = rows.find(([k]) => k === key);
      if (!found) throw new Error(list === 'colour' ? 'That colour is not on the list any more.' : 'That fabric is not on the list any more.');
      const r = found[1], name = r.desc || r.code;
      const row: any = Object.assign({}, r, { modifiedAt: nowIso, modifiedBy: email });
      let message = '';
      if (x.op === 'fabric-width') {
        const txt = s(x.value), w = plain(txt);
        if (txt && !(w != null && w > 0 && w <= 200)) throw new Error('A width is in inches — something between 1 and 200, or empty for none.');
        if (txt) row.widthIn = w; else delete row.widthIn;
        message = txt ? `${name} is ${nf(w!)} inches wide. Every square-metre figure now counts its cloth.` : `${name} has no width again — its cloth will not be counted.`;
      } else if (x.op === 'fabric-greige') {
        const txt = s(x.value).replace(/\s+/g, ' ');
        const clash = txt && rows.find(([k, o]) => k !== key && o.active !== false && s(o.greige).toLowerCase() === txt.toLowerCase());
        if (clash) throw new Error(`${txt} is already the greige of ${clash[1].desc || clash[1].code}. One greige name, one fabric.`);
        if (txt) row.greige = txt; else delete row.greige;
        message = txt ? `${name} is bought as ${txt}.` : `${name} has no greige name — it cannot go on a greige PO.`;
      } else {
        if (x.prints) delete row.noPrint; else row.noPrint = true;
        message = x.prints ? `${name} is printed again — its pieces count towards the printers.` : `${name} is never printed. Its pieces leave the printer requirement.`;
      }
      const unchanged = same({ ...r, modifiedAt: 0, modifiedBy: 0 }, { ...row, modifiedAt: 0, modifiedBy: 0 });
      if (unchanged) return { ok: true, repeat: true, list, key, row: r, message };    // says what it already says: nothing to stamp
      await write(t, `pt_masters/${list}/${key}`, r, row, 'This row');
      return { ok: true, repeat: false, list, key, row, message };
    }

    /* ---------- the ruffle rule list (page: ruffleRuleSave) ---------- */
    if (x.op === 'ruffle') {
      const path = 'pt_masters/ruffleRule';
      const f = s(x.fabric), mt = s(x.meters);
      if (f && !(await activeFabrics(t)).includes(f)) throw new Error(`"${f}" is not in the Fabric Type master.`);
      const mn = plain(mt);
      if (mt !== '' && !(mn != null && mn > 0)) throw new Error('The metres a piece takes must be more than nothing.');
      const k = rufKey(x.subtype, x.size);
      const inMaster = rowsOf(await t.get('pt_masterDB')).some(([, m]) => isRuffle(m) && rufKey(m.subtype, m.size) === k);
      if (!inMaster) throw new Error(`${s(x.subtype)} ${s(x.size)} has no ruffle product in the master database.`);
      await t.lock('master-list:ruffleRule');
      const raw = await t.get(path), rules = valuesOf(raw);
      const mine = rules.filter(r => rufKey(r.subtype, r.size) === k);
      const rest = rules.filter(r => rufKey(r.subtype, r.size) !== k);
      const meters = mt === '' ? '' : Math.round(Number(mt) * 1000) / 1000;
      const want = (f || mt !== '') ? { subtype: s(x.subtype), size: s(x.size), fabric: f, meters, by: email, at: nowIso } : null;
      const message = `${s(x.subtype)} ${s(x.size)}: ${f || '—'}${mt !== '' ? ', ' + meters + ' m a piece' : ''}. Saved.`;
      const already = want ? mine.length === 1 && s(mine[0].fabric) === f && s(mine[0].meters) === s(meters) : mine.length === 0;
      if (already) return { ok: true, repeat: true, message };
      const next = want ? rest.concat([want]) : rest;
      await write(t, path, raw, next.length ? next : null, 'The ruffle rule list');
      return { ok: true, repeat: false, rule: want, message };
    }

    /* ---------- the printing rule list (page: printRuleSave) ---------- */
    if (x.op === 'print-rule') {
      const path = 'pt_masters/printRule', key = s(x.key).toLowerCase();
      const patch: any = {};
      for (const [k, val] of Object.entries(x.patch!)) patch[k] = typeof val === 'string' ? val.trim() : val;
      if ('print' in patch && !['', true, false].includes(patch.print)) throw new Error('Printed has to be yes, no or not said.');
      if (patch.dir && !PRINT_DIRS.includes(patch.dir)) throw new Error('Direction is Horizontal or Vertical.');
      if (patch.issueAs && !PRINT_ISSUE.includes(patch.issueAs)) throw new Error('The printer is given running cloth or cut pieces.');
      if (patch.lay && !PRINT_LAYS.includes(patch.lay)) throw new Error('The way it is laid is width or length.');
      let combo: any = null;
      for (const [, m] of rowsOf(await t.get('pt_masterDB'))) if (!combo && (s(m.articleType) || s(m.subtype)) && printKey(m.articleType, m.subtype) === key) combo = m;
      if (!combo) throw new Error('That article is not in the master database any more.');
      await t.lock('master-list:printRule');
      const raw = await t.get(path), rules = valuesOf(raw);
      const mine = rules.filter(r => printKey(r.articleType, r.subtype) === key), cur = mine[0] || null;
      const f = s(patch.fabric !== undefined ? patch.fabric : (cur && cur.fabric));
      if (f && f !== MST_BY_WIDTH && !(await activeFabrics(t)).includes(f)) throw new Error(`"${f}" is not in the Fabric Type master.`);
      const row: any = Object.assign({ articleType: s(combo.articleType), subtype: s(combo.subtype) }, cur || {}, patch, { by: email, at: nowIso });
      /* an empty box means "nothing said", which is not the same as a rule that says nothing */
      ['fabric', 'dir', 'issueAs', 'lay'].forEach(k => { if (s(row[k]) === '') delete row[k]; });
      if (row.print === '') delete row.print;
      if (row.panels !== undefined) {
        if (s(row.panels) === '') delete row.panels;
        else { const pn = plain(s(row.panels)); if (!(pn != null && pn > 0 && pn <= 20)) throw new Error('Panels a piece is how many rectangles one piece takes — 1 for a tablecloth, 2 for a quilt.'); row.panels = pn; }
      }
      const said = row.print !== undefined || row.fabric || row.dir || row.issueAs || row.panels || row.lay;
      const message = said ? 'Saved.' : 'The rule is empty, so it is removed.';
      const strip = (r: any) => { const o = { ...r }; delete o.by; delete o.at; return o; };
      const already = said ? mine.length === 1 && same(strip(cur), strip(row)) : mine.length === 0;
      if (already) return { ok: true, repeat: true, message };
      const rest = rules.filter(r => printKey(r.articleType, r.subtype) !== key);
      const next = said ? rest.concat([row]) : rest;
      await write(t, path, raw, next.length ? next : null, 'The printing rule list');
      return { ok: true, repeat: false, rule: said ? row : null, message };
    }

    /* ---------- a filled spreadsheet (page: mstSheetPlan + mstSheetRun) ---------- */
    const list = x.list!, def = LISTS[list];
    await t.lock('master-list:' + list);
    const cur = await listRows(list);
    const parents = def.parent ? await listRows(def.parent) : null;
    const { all: kidRows } = await kidsOf(list);
    const plan = mstSheetPlan(list, x.rows!, cur, parents, code => kidRows.filter(r => s(r.parentCode) === code).length, email, nowIso, n => `m_${rk}_${n}`);
    if (plan.err) throw new Error(plan.err);
    const set = plan.set!, skip = plan.skip!;
    if (!set.length) {
      if (skip.length) throw new Error(`${nf(skip.length)} row(s) refused, nothing written: ` + skip.slice(0, 3).map(r => 'row ' + r.row + ': ' + r.why).join(' · '));
      return { ok: true, repeat: true, written: 0, added: 0, changed: 0, skipped: [], message: 'Every row in that file already says what the list says.' };
    }
    const was = new Map(cur);
    for (const it of set) await write(t, `pt_masters/${list}/${it.k}`, was.get(it.k) ?? null, it.row, `Row ${it.row.code}`);
    const added = set.filter(i => i.isNew).length;
    return { ok: true, repeat: false, written: set.length, added, changed: set.length - added, skipped: skip.slice(0, 50), skippedCount: skip.length,
      message: `${nf(set.length)} row(s) written to ${def.label.toLowerCase()}.` + (skip.length ? ` ${nf(skip.length)} refused and left alone.` : '') };
  }, email);
}
