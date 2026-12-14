/* ACTION · PRINTER RATES, ADD / EDIT / IMPORT A FILE (9 Dec, people-pay phase). What a vendor is PAID per metre or piece.
 *
 * Page: Replenish-App/src/app/people-pay/printer-rates.js ($('hrPrNew').onSave, prEdit's onSave, $('hrPrFile').onchange with prFromRows +
 * prPlan, and the shared prCheck / prRec / prKey / hrSavePrRate). An approved rate prices every matching vendor order line and the vendor payout,
 * so this is money. Today the page checks, stamps and writes by itself (ptPatch of one path per rate). Here, as the signed-in person, in ONE
 * transaction under the lock "printer-rates" (the same lock as approve many in printer-rates.ts):
 *   add     one rate for one or several printers: every printer is checked (prCheck) against what is stored; ONE refusal refuses all and writes
 *           nothing; the same rate twice in one save is taken once. Ids come from the request (requestKey), so a repeat writes nothing twice
 *   edit    the row is found by its key and read FRESH; the same checks, the row itself skipped in the duplicate test; the whole row is replaced by
 *           the page's record (prRec) keeping addedAt (or at); compare-and-set on that row: somebody changed it meanwhile = nothing saved
 *   import  the file's cells (sheet) are read on the SERVER with the page's own rules (prFromRows: header search, Work/unit words, vendor by code or
 *           name from the vendor master), the plan (prPlan) is recomputed here against what is stored AND against the file itself, every problem
 *           is listed (first 5 said), and ONE bad row refuses the file. Repeated identical rows are taken once and counted
 * Stamps: an approver (admin or rateApprove) saves a rate as Approved in their name; anybody else saves it Pending ("proposed", prices nothing).
 *   Editing ALWAYS re-stamps, so an edited approved rate is not the rate that was approved. A rate with no status counts as approved (prStatus).
 * Rights (the page): add / edit are open to anybody who reaches the People & pay screen ('hr'), and to approvers (rateApprove) and admins — never
 *   a vendor. The database rule says the same and adds that a non-approver may only change a row that is still Pending (rules-biz/access.ts
 *   hrPending), so editing an approved or refused rate is refused here in words, not by a database error. Import: ADMIN ONLY, as the page
 *   ("Only an admin can change a printer rate.").
 * Beyond the page (said in the notes): vendor must exist in the vendor master (the page's picker could not offer another); a rate that is not a finite
 *   number is refused; two rows of one FILE whose colour ranges overlap for the same work are refused (the page only caught identical ones);
 *   values must be text or numbers and short.
 * NOT ported: approve / refuse / approve many / delete (printer-rates.ts), the template download, the OK-prompt before an import (the page keeps it;
 *   this returns the counts it showed), the vendor-order side (prRateFor, prUsage) which only READS rates. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf, CHANGED } from './tx-kit.ts';
import { prStatus } from './printer-rates.ts';

export const NO_RATE_EDIT = 'Adding or changing a vendor rate needs the People & pay screen. Ask an admin to switch it on for your account.';
export const NO_IMPORT = 'Only an admin can change a printer rate.';
const KEY_OK = /^[A-Za-z0-9_-]{1,80}$/;
const ACTION = 'printer-rate-edit';
const CHANGED_MSG = 'This rate was changed by someone else — nothing was saved. Refresh and try again.';

export interface Perms { admin?: boolean; vendor?: boolean; rateApprove?: boolean; tabs?: string[]; replTabs?: string[] }
export interface PreDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<Perms | null>;
  now: () => number;
}
export interface PreInput {
  requestId: string; op: 'add' | 'edit' | 'import';
  /** add / edit: the form's values as the page's dialog gives them (vendor is a list of codes on add, one code on edit) */
  values?: Record<string, any>;
  /** edit: the rate's key */
  key?: string;
  /** import: the cells of the file as read (rows of cells, header somewhere in the first 12 rows) */
  sheet?: any[][];
}

/* ===================== the page's reading of words (the page's own functions, kept in the same order) ===================== */
const hrN = (x: unknown) => String(x == null ? '' : x).trim().toLowerCase();
const nf = (v: unknown) => (v == null || v === '' ? '' : Number(v).toLocaleString('en-US'));

const PR_SERVICES: { key: string; kinds: string[]; fill?: boolean }[] = [
  { key: 'Block print', kinds: ['running', 'cut'] },
  { key: 'Digital print', kinds: ['running', 'cut'] },
  { key: 'Screen print', kinds: ['running', 'cut'] },
  { key: 'Marble print', kinds: ['running', 'cut'] },
  { key: 'Embroidery', kinds: ['cut'] },
  { key: 'Cutting', kinds: ['cut'] },
  { key: 'Stitching', kinds: ['cut'] },
  { key: 'Filling', kinds: ['cut'], fill: true },
];
const prSvc = (k: unknown) => PR_SERVICES.find(s => hrN(s.key) === hrN(k)) || null;
const PR_SVC_ALIAS: Record<string, string> = {
  'printer': 'Block print', 'block printer': 'Block print', 'hand block printer': 'Block print',
  'block printing': 'Block print', 'printing': 'Block print',
  'digital printer': 'Digital print', 'digital printing': 'Digital print',
  'screen printer': 'Screen print', 'screen printing': 'Screen print',
  'marble printer': 'Marble print', 'marble printing': 'Marble print',
};
const PR_SVC_AMBIGUOUS: Record<string, string[]> = { 'fabricator': ['Cutting', 'Stitching'], 'fabrication': ['Cutting', 'Stitching'] };
const prSvcKey = (t: unknown) => { const s = prSvc(t); return s ? s.key : (PR_SVC_ALIAS[hrN(t)] || ''); };

function prIsRunning(r: any): boolean {
  const s = prSvc(r && r.service);
  if (s && s.kinds.length === 1) return s.kinds[0] === 'running';
  return String(r && r.kind) === 'running';
}
const prIsFill = (r: any) => { const s = prSvc(r && r.service); return !!(s && s.fill); };
const prIsPrinting = (svc: unknown) => /print$/i.test(String(((prSvc(svc) || {}) as any).key || svc || '').trim());
const PR_SPELL = [['rectangular', 'rectangle']];

function prNorm(v: unknown): string {
  return hrN(v).replace(new RegExp(String.fromCharCode(0x2033) + '|"|' + String.fromCharCode(0x2032) + "|'", 'g'), '')
    .replace(/\binch(es)?\b/g, '')
    .replace(new RegExp(String.fromCharCode(0x00D7) + '|\\*', 'g'), 'x')
    .replace(/\s+/g, ' ').trim();
}
function prNameKey(v: unknown): string {
  let t = prNorm(v);
  PR_SPELL.forEach(([a, b]) => { t = t.split(a).join(b); });
  return t;
}
function prSizeKey(v: unknown): string {
  const t = prNorm(v).replace(/\s*\b(round|rd)$/, '').trim();
  const p = t.match(/^(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)$/);
  if (p) return [parseFloat(p[1]), parseFloat(p[2])].sort((a, b) => a - b).join('x');
  return t;
}

function prColSpec(v: unknown): { from: number; to: number } | null {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (!s) return null;
  if (/^(\d+)\s*(\+|or more|or above|and above|and more|up|onwards|–|-)?\s*(more|above)?$/.test(s)
      && /(\+|more|above|up|onwards)/.test(s)) {
    const n = parseInt(s, 10);
    return isFinite(n) && n > 0 ? { from: n, to: Infinity } : null;
  }
  const m = s.match(/^(\d+)\s*(?:to|-|–|—|\s)\s*(\d+)$/);
  if (m) {
    const a = parseInt(m[1], 10), b = parseInt(m[2], 10);
    if (a > 0 && b >= a) return { from: a, to: b };
    return null;
  }
  const one = s.match(/^(\d+)$/);
  if (one) { const n = parseInt(one[1], 10); return n > 0 ? { from: n, to: n } : null; }
  return null;
}
const PR_COL_ANY = ['all', 'any', 'all colours', 'all colors', 'any colours', 'any colors', 'na', 'n/a', '-'];
const prColLabel = (v: unknown): string => {
  const t = String(v == null ? '' : v).trim();
  if (PR_COL_ANY.indexOf(t.toLowerCase()) >= 0) return '';      // "All" means what a blank means
  return (!t || /\d/.test(t)) ? '' : t;                          // a label has no digits; a number that cannot be read is refused by prCheck
};
const prCols = (r: any): string => {
  const sp = prColSpec(r && r.colours);
  if (!sp) return hrN(prColLabel(r && r.colours));
  if (sp.to === Infinity) return sp.from + '+';
  return sp.from === sp.to ? String(sp.from) : sp.from + '-' + sp.to;
};
function prColOverlap(a: any, b: any): boolean {
  const la = prColLabel(a && a.colours), lb = prColLabel(b && b.colours);
  if (la || lb) return hrN(la) === hrN(lb);
  const x = prColSpec(a && a.colours), y = prColSpec(b && b.colours);
  if (!x || !y) return true;
  return x.from <= y.to && y.from <= x.to;
}
const prKey = (r: any) => [r.vendor, hrN(r.service), prIsRunning(r) ? 'running' : 'piece',
  prNameKey(r.fabric), prNameKey(r.print), prNameKey(r.articleType), prNameKey(r.subtype),
  prSizeKey(r.size), prNameKey(r.filler), hrN(r.weight), prCols(r)].join('|');

function prWhat(r: any): string {
  const what = prIsRunning(r)
    ? [r.fabric, r.print].filter(Boolean).join(' · ')
    : [r.articleType, r.subtype, r.size].filter(Boolean).join(' · ');
  if (prIsFill(r)) return [what, r.filler, (r.weight ? r.weight + ' kg' : '')].filter(Boolean).join(' · ');
  const c = prCols(r);
  return c ? what + ' · ' + c + ' colour' + (c === '1' ? '' : 's') : what;
}

/** The record a rate is stored as (page: prRec). The stamp says who saved it and whether it is approved yet. */
export function prRec(v: any, email: string, nowIso: string, approver: boolean): any {
  const svc = prSvc(v.service) || PR_SERVICES[0];
  const run = svc.kinds.length === 1 ? svc.kinds[0] === 'running' : String(v.kind) === 'running';
  return { vendor: String(v.vendor).trim(), service: svc.key, kind: run ? 'running' : 'cut',
    fabric: run ? String(v.fabric || '').trim() : '',
    print: run ? String(v.print || '').trim() : '',
    articleType: run ? '' : String(v.at || '').trim(),
    subtype: run ? '' : String(v.sub || '').trim(),
    size: run ? '' : String(v.size || '').trim(),
    filler: svc.fill ? String(v.filler || '').trim() : '',
    weight: svc.fill ? String(v.weight || '').trim() : '',
    colours: prIsPrinting(svc.key) ? (prColLabel(v.colours) || prCols({ colours: v.colours })) : '',
    rate: parseFloat(v.rate) || 0, notes: String(v.notes || '').trim(),
    at: nowIso, by: email,
    ...(approver ? { status: 'Approved', approvedBy: email, approvedAt: nowIso } : { status: 'Pending', approvedBy: '', approvedAt: '' }) };
}

/* ===================== what the server looks up ===================== */
interface Ctx { rows: any[]; vendors: any[]; allowed: Set<string> }
const vendorName = (c: Ctx, code: unknown) => {
  const m = c.vendors.find(v => String(v.code) === String(code));
  return (m && String(m.desc || m.name || '').trim()) || String(code || '') || '(no vendor)';
};
/** A printer named the way a person would name one: by code, or by name (page: prVendorCode). '' when nothing. */
function prVendorCode(c: Ctx, txt: unknown): string {
  const s = String(txt == null ? '' : txt).trim();
  if (!s) return '';
  const byCode = c.vendors.find(v => hrN(v.code) === hrN(s));
  if (byCode) return String(byCode.code);
  const byName = c.vendors.find(v => hrN(v.desc || v.name) === hrN(s));
  return byName ? String(byName.code) : '';
}
/** The list in whatever shape the node is in: an array keeps each row's index as its key; an object has its own keys (page: prRowsOf). */
function rowsOf(raw: any): any[] {
  const rows = Array.isArray(raw)
    ? raw.map((v, i) => (v && typeof v === 'object' ? { _key: String(i), ...v } : null))
    : (raw && typeof raw === 'object' ? Object.entries(raw).map(([k, v]) => (v && typeof v === 'object' ? { _key: k, ...(v as object) } : null)) : []);
  return rows.filter((x: any) => x && x.vendor);
}
function vendorsOf(raw: any): any[] {
  return valuesOf(raw).filter((v: any) => v && typeof v === 'object' && v.code != null && String(v.code).trim() !== '' && v.active !== false)
    .sort((a: any, b: any) => String(a.category || '').localeCompare(String(b.category || ''))
      || String(a.desc || a.name || a.code || '').toLowerCase().localeCompare(String(b.desc || b.name || b.code || '').toLowerCase()));
}
const bareOf = (r: any) => { const o = { ...r }; delete o._key; return o; };
const path = (key: string) => 'pt_printerRates/' + key;

/** The page's prCheck, with the lists it reads passed in. '' when the rate is fine. skipKey = the row being edited. */
export function prCheck(v: any, skipKey: string | null, c: Ctx, email = '', nowIso = ''): string {
  if (Array.isArray(v.vendor)) return v.vendor.length ? '' : 'Tick at least one vendor.';
  if (!String(v.vendor || '').trim()) return 'Pick the vendor.';
  if (!c.allowed.has(String(v.vendor).trim())) return `"${String(v.vendor).trim()}" is not in the vendor master.`;
  const svc = prSvc(v.service);
  if (!svc) return 'Pick what the work is — ' + PR_SERVICES.map(s => s.key).join(', ') + '.';
  const isRun = svc.kinds.length === 1 ? svc.kinds[0] === 'running' : String(v.kind) === 'running';
  if (isRun) {
    if (!String(v.fabric || '').trim()) return svc.key + ' is priced by fabric — name it.';
    if (!String(v.print || '').trim()) return 'Name the print direction.';
  } else {
    if (!String(v.at || '').trim()) return svc.key + ' is priced by article type — name it.';
    if (!String(v.sub || '').trim()) return 'Name the subtype.';
    if (!String(v.size || '').trim()) return 'Name the size — a 60X60 rate is not a 70X108 rate.';
  }
  if (svc.fill) {
    if (!String(v.filler || '').trim()) return 'Filling is priced by what goes inside — name the filler material.';
    const w = parseFloat(v.weight);
    if (!(w > 0) || !isFinite(w)) return 'Name the weight in kg — 1 kg of cotton is not 1.75 kg of it.';
  }
  if (String(v.colours || '').trim() && !prColSpec(v.colours) && !prColLabel(v.colours)
      && PR_COL_ANY.indexOf(String(v.colours).trim().toLowerCase()) < 0)
    return `"${String(v.colours).trim()}" is not a number of colours. Write 1-4, or 5+, or a single `
      + 'number — or a name with no digits in it, like Gadd, to tell two rates for the same cloth apart.';
  const rate = parseFloat(v.rate);
  if (!(rate > 0) || !isFinite(rate)) return 'The rate must be more than zero.';
  const rec = prRec(v, email, nowIso, false);
  const bare = prKey({ ...rec, colours: '' });
  const other = c.rows.find(x => x._key !== skipKey && prStatus(x) !== 'Refused'
    && prKey({ ...x, colours: '' }) === bare && prColOverlap(x, rec));
  if (other) {
    return `${vendorName(c, v.vendor)} already has a${prStatus(other) === 'Pending' ? ' proposed' : 'n approved'} `
      + `rate for ${prWhat(rec)}.`;
  }
  return '';
}

/* ===================== the file ===================== */
export const PR_COLS = ['Vendor', 'Work', 'Fabric', 'Print direction', 'Article type', 'Subtype', 'Size',
  'Colours', 'Filler material', 'Weight kg', 'Rate', 'Notes'];

/** Rows out of a file, in the shape prCheck and prRec understand (page: prFromRows). */
export function prFromRows(rows: any[][], c: Ctx): { err?: string; rows?: any[] } {
  let h = -1;
  for (let i = 0; i < Math.min(12, rows.length); i++) {
    const low = (Array.isArray(rows[i]) ? rows[i] : []).map(x => hrN(x));
    if (low.some(x => x === 'vendor' || x === 'vendor name' || x === 'printer')) { h = i; break; }
  }
  if (h < 0) return { err: 'That file has no "Vendor" column. Download the template to see the shape.' };
  const low = rows[h].map(x => hrN(x));
  const at = (names: string[]) => { for (const n of names) { const i = low.indexOf(n); if (i >= 0) return i; } return -1; };
  const col = { vendor: at(['vendor', 'vendor name', 'printer', 'printer name']),
    service: at(['work', 'service', 'priced by', 'kind', 'type']),
    fabric: at(['fabric', 'fabric type']), print: at(['print direction', 'print', 'direction']),
    at: at(['article type', 'article']), sub: at(['subtype', 'article subtype']),
    size: at(['size']),
    colours: at(['colours', 'colors', 'colour', 'color', 'no of colours', 'no of colors', 'colour count']),
    filler: at(['filler material', 'filler', 'filling']),
    weight: at(['weight kg', 'weight', 'kg']),
    rate: at(['rate', 'rate (rs.)', 'rs']), notes: at(['notes', 'remarks']) };
  if (col.rate < 0) return { err: 'That file has no "Rate" column.' };
  const out: any[] = [];
  rows.slice(h + 1).forEach((r0, n) => {
    const r: any[] = Array.isArray(r0) ? r0 : [];
    const g = (i: number) => (i >= 0 ? String(r[i] == null ? '' : r[i]).trim() : '');
    const vendorTxt = g(col.vendor), rate = g(col.rate);
    if (!vendorTxt && !rate && !g(col.at) && !g(col.fabric)) return;                 // a blank row is not an error
    if (vendorTxt && !rate && !g(col.at) && !g(col.fabric) && !g(col.filler)) return; // a heading line with a vendor name only
    const svcTxt = g(col.service), lw = hrN(svcTxt);
    const service = (lw === 'running' || lw === 'metre' || lw === 'meter') ? 'Block print'
      : (lw === 'cut' || lw === 'piece' || lw === '') ? 'Block print'
      : (prSvcKey(svcTxt) || svcTxt);
    const kind = (lw === 'running' || lw === 'metre' || lw === 'meter') ? 'running' : (g(col.fabric) ? 'running' : 'cut');
    out.push({ row: n + h + 2, vendorTxt, serviceTxt: svcTxt,
      vendor: prVendorCode(c, vendorTxt), service, kind,
      fabric: g(col.fabric), print: g(col.print), at: g(col.at), sub: g(col.sub), size: g(col.size),
      filler: g(col.filler), weight: g(col.weight), colours: g(col.colours), rate, notes: g(col.notes) });
  });
  return { rows: out };
}

/** A whole file against the stored rates AND against itself — every problem, not the first (page: prPlan). */
export function prPlan(list: any[], c: Ctx): { rows: any[]; errs: string[]; warns: string[] } {
  const errs: string[] = [], warns: string[] = [], seen = new Map<string, any>(), clean: any[] = [];
  (list || []).forEach(v => {
    const at = 'Row ' + v.row + ': ';
    if (!v.vendor) { errs.push(at + (v.vendorTxt ? `"${v.vendorTxt}" is not in the vendor master.` : 'no vendor named.')); return; }
    if (!prSvc(v.service)) {
      const amb = PR_SVC_AMBIGUOUS[hrN(v.serviceTxt || v.service)];
      errs.push(at + (amb
        ? `"${v.serviceTxt || v.service}" is what the FIRM is, not what the work is — they both `
          + `${amb[0].toLowerCase()} and ${amb[1].toLowerCase()}, at different rates. Write `
          + `${amb.join(' or ')} in the Work column, one row each.`
        : `"${v.serviceTxt || v.service}" is not a kind of work — use one of: `
          + PR_SERVICES.map(s => s.key).join(', ') + '.'));
      return;
    }
    const why = prCheck(v, null, c);
    if (why) { errs.push(at + why); return; }
    const rec = prRec(v, '', '', false);
    const k = prKey(rec);
    const had = seen.get(k);
    if (had) {
      const same = (parseFloat(had.rate) || 0) === (parseFloat(v.rate) || 0);
      if (!same) {
        errs.push(`${at}this is the same rate as row ${had.row}, but for ${nf(had.rate)} there and `
          + `${nf(v.rate)} here. Which one is right? Leave one of the two in the file.`);
        return;
      }
      warns.push(`Row ${v.row} repeats row ${had.row} — same rate, ${nf(v.rate)}. Taken once.`);
      return;
    }
    /* beyond the page: two rows of the file for the same work whose colour ranges overlap would both answer the same design */
    const bare = prKey({ ...rec, colours: '' });
    const clash = clean.find(o => prKey({ ...prRec(o, '', '', false), colours: '' }) === bare && prColOverlap(prRec(o, '', '', false), rec));
    if (clash) {
      errs.push(`${at}its colour range overlaps row ${clash.row} for the same work, so a design could be priced by either. Make the ranges apart, or leave one row out.`);
      return;
    }
    seen.set(k, v);
    clean.push(v);
  });
  return { rows: clean, errs, warns };
}

/* ===================== the input ===================== */
const FORM_KEYS = ['vendor', 'service', 'kind', 'fabric', 'print', 'at', 'sub', 'size', 'colours', 'filler', 'weight', 'rate', 'notes'];
const plainText = (x: unknown) => x == null || ((typeof x === 'string' || typeof x === 'number') && String(x).length <= 500);

export function checkRateEditInput(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!['add', 'edit', 'import'].includes(x.op)) return 'Say whether to add, edit or import rates.';
  if (x.op === 'import') {
    if (!Array.isArray(x.sheet)) return 'The file has no rows.';
    if (x.sheet.length > 5000) return 'That file is too long — split it in parts of at most 5,000 lines.';
    if (x.sheet.some((r: unknown) => !Array.isArray(r) || r.length > 60 || r.some(c => !plainText(c)))) return 'That file has a line that is not readable (a cell is too long or not text).';
    return '';
  }
  if (!x.values || typeof x.values !== 'object' || Array.isArray(x.values)) return 'The form values are missing.';
  if (x.op === 'edit' && Array.isArray(x.values.vendor)) return 'Pick the vendor.';
  for (const k of FORM_KEYS) {
    const val = x.values[k];
    if (k === 'vendor' && x.op === 'add' && Array.isArray(val)) {
      if (val.length > 60 || val.some((c: unknown) => typeof c !== 'string' || c.length > 100)) return 'Too many printers, or a printer code is wrong.';
    } else if (!plainText(val)) return 'A box is too long, or is not text.';
  }
  if (x.op === 'edit') {
    if (!KEY_OK.test(String(x.key || ''))) return 'Which rate? (key is missing)';
    if (Array.isArray(x.values.vendor)) return 'Pick the vendor.';
  }
  return '';
}

const mayUse = (p: Perms | null) => !!p && !p.vendor
  && (p.admin === true || p.rateApprove === true || ([] as string[]).concat(p.tabs || [], p.replTabs || []).includes('hr'));

export interface PreResult { ok: true; repeat: boolean; op: string; keys: string[]; count: number; status: string; message: string; printers?: number; warns?: string[] }

export async function printerRateEdit(email: string, x: PreInput, d: PreDeps): Promise<PreResult> {
  const bad = checkRateEditInput(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (x.op === 'import') { if (!p || p.vendor || p.admin !== true) throw new Error(NO_IMPORT); }
  else if (!mayUse(p)) throw new Error(NO_RATE_EDIT);
  const approver = !!p && (p.admin === true || p.rateApprove === true);
  const status = approver ? 'Approved' : 'Pending';
  const nowIso = new Date(d.now()).toISOString();
  const base = 'pr_' + requestKey(email, ACTION, x.requestId);
  const keyOf = (i: number) => base + '_' + String(i).padStart(4, '0');
  const tail = approver ? '' : ' It prices nothing until somebody who can approve rates does.';

  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('printer-rates');
    const ctxOf = async (extraAllowed: string[] = []): Promise<Ctx> => {
      const vendors = vendorsOf(await t.get('pt_masters/vendor'));
      const rows = rowsOf(await t.get('pt_printerRates'));
      return { rows, vendors, allowed: new Set(vendors.map(v => String(v.code)).concat(extraAllowed)) };
    };
    const writeNew = async (recs: any[]) => {
      for (let i = 0; i < recs.length; i++) {
        if ((await t.cas(path(keyOf(i)), null, recs[i])) === CHANGED) throw new Error(CHANGED_MSG);
      }
    };

    /* ---------- add ---------- */
    if (x.op === 'add') {
      const first: any = await t.get(path(keyOf(0)));
      if (first && first.vendor) return { ok: true as const, repeat: true, op: 'add', keys: [keyOf(0)], count: 0, status: String(first.status || status), message: 'That was already saved.' };
      const v = x.values!;
      const picked = [...new Set((Array.isArray(v.vendor) ? v.vendor : [v.vendor]).map(c => String(c == null ? '' : c).trim()).filter(Boolean))];
      if (!picked.length) throw new Error('Tick at least one printer.');
      const c = await ctxOf();
      const badOnes: string[] = [], add: any[] = [];
      picked.forEach(code => {
        const one = { ...v, vendor: code };
        const why = prCheck(one, null, c, email, nowIso);
        if (why) { badOnes.push(vendorName(c, code) + ': ' + why); return; }
        const rec = prRec(one, email, nowIso, approver);
        if (add.some(o => prKey(o) === prKey(rec))) return;       // the same printer twice in one save: once
        add.push(rec);
      });
      if (badOnes.length) throw new Error(badOnes.slice(0, 4).join(' ') + (badOnes.length > 4 ? ` …and ${nf(badOnes.length - 4)} more.` : ''));
      await writeNew(add);
      const message = (add.length === 1
        ? `Rate ${approver ? 'added' : 'proposed'} for ${vendorName(c, add[0].vendor)}.`
        : `The same rate ${approver ? 'added' : 'proposed'} for ${nf(add.length)} vendors: ${add.map(r => vendorName(c, r.vendor)).join(', ')}.`) + tail;
      return { ok: true as const, repeat: false, op: 'add', keys: add.map((_, i) => keyOf(i)), count: add.length, status, message };
    }

    /* ---------- edit ---------- */
    if (x.op === 'edit') {
      const key = String(x.key);
      const cur: any = await t.get(path(key));
      if (!cur || typeof cur !== 'object' || !cur.vendor) throw new Error('That rate is no longer in the list.');
      if (!approver && prStatus(cur) !== 'Pending') {
        throw new Error(`That rate is ${prStatus(cur).toLowerCase()}. Only a rate still waiting for approval can be changed by you — ask somebody who approves rates to change it.`);
      }
      const c = await ctxOf([String(cur.vendor)]);       // a firm switched off since still lets its own rate be edited
      const v = x.values!;
      const err = prCheck(v, key, c, email, nowIso);
      if (err) throw new Error(err);
      const rec = { ...prRec(v, email, nowIso, approver), addedAt: cur.addedAt || cur.at || undefined };
      if (rec.addedAt === undefined) delete rec.addedAt;
      /* a repeat of the same request: the row already is this record, but for the two time stamps */
      const canon = (a: any) => { const o: any = { ...a, at: '', approvedAt: '' }; return JSON.stringify(Object.keys(o).sort().map(k => [k, o[k]])); };
      const same = (a: any, b: any) => canon(a) === canon(b);
      if (same(rec, cur) && prStatus(cur) === status && String(cur.by || '') === email) {
        return { ok: true as const, repeat: true, op: 'edit', keys: [key], count: 0, status, message: 'That was already saved.' };
      }
      if ((await t.cas(path(key), bareOf(cur), rec)) === CHANGED) throw new Error(CHANGED_MSG);
      return { ok: true as const, repeat: false, op: 'edit', keys: [key], count: 1, status,
        message: `Rate changed for ${vendorName(c, rec.vendor)}.` + tail };
    }

    /* ---------- import ---------- */
    const first: any = await t.get(path(keyOf(0)));
    if (first && first.vendor) return { ok: true as const, repeat: true, op: 'import', keys: [keyOf(0)], count: 0, status, message: 'That file was already loaded.' };
    const c = await ctxOf();
    const got = prFromRows(x.sheet!, c);
    if (got.err) throw new Error(got.err);
    if (!got.rows!.length) throw new Error('That file has no rows under the header.');
    const plan = prPlan(got.rows!, c);
    if (plan.errs.length) {
      throw new Error('Nothing was loaded. ' + plan.errs.slice(0, 5).join(' ') + (plan.errs.length > 5 ? ` …and ${nf(plan.errs.length - 5)} more.` : ''));
    }
    const recs = plan.rows.map(r => prRec(r, email, nowIso, approver));
    await writeNew(recs);
    const printers = new Set(recs.map(r => r.vendor)).size;
    return { ok: true as const, repeat: false, op: 'import', keys: recs.map((_, i) => keyOf(i)), count: recs.length, status, printers, warns: plan.warns,
      message: `${nf(recs.length)} rate(s) added${approver ? '' : ', waiting for approval'}.`
        + (plan.warns.length ? ` ${nf(plan.warns.length)} repeated row(s) were taken once.` : '') };
  }, email);
}
