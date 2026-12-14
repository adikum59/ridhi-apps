/* ACTION · PACKING LISTS (Replenishment), THE WHOLE-LIST WRITE BECOMES A CHANGE UNDER A LOCK (9 Dec, replenishment phase part 1).
 *
 * Pages: Replenish-App/src/app/replenishment/packing-list-labels.js (savePkOne, savePkWt), fba-box-template.js (import ~334, edit ~556,
 * delete ~199), pack-core.js (packFbaSession ~245/~263, packFbaMarkStatus ~290), pack-scan.js (scan: pksCount / pksSaveNow ~317, new list ~1001).
 * Today every one of those writes the WHOLE list to Firestore packlist/<id>, and the scanner does it every 0.7 s from each phone, so two
 * phones scanning into one list overwrite each other's boxes. Here every call is ONE transaction, under a lock on the list, applied as a
 * CHANGE to the list as it is stored right now (a scan adds or takes pieces to one box's item count; it never sends the list back).
 *
 * WHERE THE DATA LIVES (the ERP register layer; nothing is copied or switched by this file, it is only the door to them)
 *   rp_packlist/<id>   former Firestore packlist/<id>. One record per list, the page's own shape:
 *                      { id, date 'YYYY-MM-DD', invoice, title, account, status 'draft'|'progress'|'done', pkgWt, volDiv,
 *                        boxes: [ { n, L, W, H, grossWtOverride?, items: [ { sku, desc, size, material, qty, perPcsWt } ] } ],
 *                        source?, by, src? 'scan', createdAt, updatedAt, updatedBy,
 *                        scan?: { orders[], plan[{sku,qty}], planNo, handoverTo, packed{ SKU{ orderNo: pieces } }, wrong[], ledgerIds[], done, fbaListId? },
 *                        reqs[] }   reqs = the last 300 scan request keys applied to THIS list: a scan sent again writes nothing twice.
 *                      A list packed for an FBA list has the id 'PK-' + the FBA list id (as the page makes it).
 *   rp_packwt/<SKU>    former Firestore repl/packwt: the page kept it as ONE document { m: {SKU: weight}, d: {SKU: {desc,size,subcat}} } that every
 *                      save merged into. Here it is ONE record per SKU: { sku, wt (kg per piece), desc?, size?, subcat?, by, at }.
 *
 *   op 'import'  { requestId, list: { date, invoice, title, account, source, boxes[] }, learn?: {SKU: wt}, duplicateOk?, scan?: {...}, fbaListId? }
 *                A list from a file (boxes) or a new scan list (scan, no boxes). The id comes from the request: a repeat writes nothing twice.
 *                `learn` = the page's "first file teaches the master": a weight is kept only where the master holds none.
 *   op 'edit'    { requestId, id, values?: {title, invoice, account, date, status, pkgWt, volDiv, handoverTo}, boxes?: [{ n, L, W, H, grossWtOverride }],
 *                weights?: {SKU: kg a piece}, meta?: {SKU: {desc, size}} }  only what is sent changes; box sizes are matched by box number, a weight goes to
 *                every box that carries the SKU and to the master (the page's pkSetWt), a description/size likewise.
 *   op 'status'  { requestId, id, status }  draft / progress / done. A list that is not there is not an error (the page only warns).
 *   op 'scan'    { requestId, id, box, lines: [{ code, n }] }  n > 0 puts pieces into box `box`, n < 0 takes them out (the page's Undo / minus).
 *                The server turns a code into a SKU itself (FNSKU list, then the master, then a SKU already in the weight master).
 *   op 'delete'  { requestId, id }  twice is fine.
 *   op 'weights' { requestId, weights?, meta?, onlyBlank? }  the learned per-piece weights and descriptions (page: savePkWt), merged per SKU.
 *
 * RULES COPIED FROM THE PAGE (pack-core.js PACK_CORE.apply / lines): a list packed against orders or an Amazon plan (scan.orders / scan.plan, or an
 * FBA list) takes a SKU only if some line wants it; a line takes at most min(ordered, India Store) − packed; an FBA list's plan is its own limit
 * (store = qty). Over that is REFUSED in words, with nothing saved (the page counted the part that fitted and said "short"; a retry-safe server
 * must not guess). A free list (no orders, no plan) counts every known label. A taken-out piece gives back to the newest order first.
 * A list marked Completed ('done') or finished (scan.done) takes no more scans, as the page's picker lists only open lists.
 *
 * THE WEIGHTS: kg per piece, 0 to 1000; blank weights stay 0 and the net weight just adds nothing (as on the page).
 *
 * Rights (the page's packFbaMayPack, pack-core.js ~198: ME.admin || ME.repl || ME.fgiEdit || ME.fgiEntry; the database's canPack in
 * rules-biz/access.ts is the same): admin, "Edit and delete finished goods" (fgiEdit), "Add finished-goods entries" (fgiEntry), or the
 * Replenishment section ('repl' — the account's repl flag, or 'repl' / 'pack' (Packing List) in its screens). Never a vendor.
 *
 * NOT COPIED (page bugs or things that are not this action's job):
 *   - the whole-list write itself (clobbering); the 0.7 s save timer, the phone backup and its retry (stay in the page, but now send scans)
 *   - a scan of the wrong article was saved into scan.wrong by the page and then "refused" in the same save; here it is refused and not logged
 *   - the hold of pieces kept for website orders (shpHoldOn / fgiHoldScanWhy) and the India Store figure itself come from other registers: they
 *     arrive through deps.orderLines; a list packed against orders is refused in words when that dep is not wired
 *   - the FBA list's own bookkeeping (fblBoxesChanged, fblPackSave, ledger rows at Finish) stays with fba-lists / the Finish action: deps.boxesChanged
 *   - the "very large line" confirm on import (ptNumBig) is a page question; the server only refuses an absurd quantity (over 1,000,000)
 *   - weights were saved BEFORE the list and a failed weight save was silently ignored; here both are in one transaction
 *   - the page left a weight of 0 or a negative in the master; here a negative or non-number is refused
 *   - a list with a blank title/date was saved with updatedAt in the PC's clock; here the server's clock */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf, stableId } from './tx-kit.ts';

export const PACK_NO_RIGHT = 'This account cannot save packing lists, so it cannot pack: ask an admin to give you the Packing List tab.';
export const LIST_PATH = 'rp_packlist';
export const WT_PATH = 'rp_packwt';
export interface PackPerms { admin?: boolean; vendor?: boolean; fgiEdit?: boolean; fgiEntry?: boolean; repl?: boolean; tabs?: string[]; replTabs?: string[] }
export interface OrderLine { sku: string; orderNo: string; qty: number; store: number; plan?: boolean }
export interface PackDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<PackPerms | null>;
  now: () => number;
  /** The order lines a list is packed against (Order Console lines for scan.orders, plus a typed plan with the India Store figure). Throw to say why not. */
  orderLines?: (sql: Sql, scan: any) => Promise<OrderLine[]>;
  /** The open FBA list: its account and its SKUs/pieces (null = gone, shipped or cancelled). */
  fbaPlan?: (sql: Sql, listId: string) => Promise<{ account: string; lines: { sku: string; qty: number }[] } | null>;
  /** Before the boxes of a list of an FBA list change or the list goes: the FBA list must be told (page: fblBoxesChanged). Throw to refuse. */
  boxesChanged?: (sql: Sql, listId: string, totals: Record<string, number>) => Promise<void>;
}
export type PackInput = { requestId: string; op: 'import' | 'edit' | 'status' | 'scan' | 'delete' | 'weights'; [k: string]: any };

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const nf = (n: number) => Number(n).toLocaleString('en-US');
const STATUS = ['draft', 'progress', 'done'];
const STATUS_WORD: Record<string, string> = { draft: 'Draft', progress: 'In progress', done: 'Completed' };
const REQS_KEEP = 300, MAX_BOXES = 500, MAX_ITEMS = 2000, MAX_QTY = 1_000_000, MAX_WT = 1000, MAX_SCAN = 10_000;
/** the page's pkNum: commas and spaces dropped; a thing that is not a number is 0 — used only for values already checked */
const pkNum = (v: unknown) => { const n = Number(String(v == null ? '' : v).replace(/[, ]/g, '')); return isFinite(n) ? n : 0; };
const isNum = (v: unknown) => { const t = String(v == null ? '' : v).replace(/[, ]/g, ''); return t !== '' && isFinite(Number(t)); };
const okKey = (k: string) => !!k && k.length <= 100 && !k.includes('/');

export function checkPacking(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!['import', 'edit', 'status', 'scan', 'delete', 'weights'].includes(x.op)) return 'Say whether to import, edit, set the status, scan, delete or save weights.';
  if (['edit', 'status', 'scan', 'delete'].includes(x.op) && !okKey(s(x.id))) return 'Which packing list? (id)';
  if (x.op === 'status' && !STATUS.includes(s(x.status))) return 'The status is Draft, In progress or Completed.';
  if (x.op === 'scan') {
    if (!Number.isInteger(x.box) || x.box < 1 || x.box > 10_000) return 'Which box? Put in a whole box number, 1 or more.';
    if (!Array.isArray(x.lines) || !x.lines.length) return 'Nothing is scanned yet.';
    if (x.lines.length > 500) return 'Too many scans in one go.';
    for (const l of x.lines) {
      if (!l || !uc(l.code)) return 'A scan has no code.';
      if (!Number.isInteger(l.n) || l.n === 0 || Math.abs(l.n) > MAX_SCAN) return `${uc(l.code)}: put in how many pieces (a whole number, not 0, up to ${nf(MAX_SCAN)}; a minus takes pieces out).`;
    }
  }
  if (x.op === 'import') {
    const l = x.list;
    if (!l || typeof l !== 'object' || Array.isArray(l)) return 'The packing list is missing.';
    if (s(x.fbaListId) && !okKey(s(x.fbaListId))) return 'That FBA list id is not valid.';
    if (!Array.isArray(l.boxes) && !x.scan && !s(x.fbaListId)) return 'The list has no boxes.';
    if (l.date != null && s(l.date) !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(s(l.date))) return 'The date must be a real date.';
    for (const k of ['title', 'invoice', 'account', 'source']) if (s(l[k]).length > 300) return `${k} is too long.`;
  }
  if (x.op === 'weights' && !x.weights && !x.meta) return 'No weights or descriptions were sent.';
  if (x.op === 'edit' && !x.values && !x.boxes && !x.weights && !x.meta) return 'Nothing to change.';
  return '';
}

/* ---------- the pieces ---------- */
function cleanBoxes(raw: any): any[] {
  if (!Array.isArray(raw)) throw new Error('The list has no boxes.');
  if (raw.length > MAX_BOXES) throw new Error(`A list can have at most ${MAX_BOXES} boxes.`);
  const seen = new Set<number>(), out: any[] = [];
  raw.forEach((b: any, i: number) => {
    const n = Number(b && b.n);
    if (!Number.isInteger(n) || n < 1 || n > 10_000) throw new Error(`Box ${i + 1} has no box number.`);
    if (seen.has(n)) throw new Error(`Box ${n} is in the list twice.`);
    seen.add(n);
    const box: any = { n, L: dimOf(b.L, n, 'L'), W: dimOf(b.W, n, 'W'), H: dimOf(b.H, n, 'H'), items: [] };
    const g = b.grossWtOverride;
    box.grossWtOverride = g === undefined || g === null || g === '' ? '' : wtOf(g, `Box ${n} gross weight`);
    if (!Array.isArray(b.items) || b.items.length > MAX_ITEMS) throw new Error(`Box ${n} has too many lines.`);
    const bySku = new Set<string>();
    for (const it of b.items) {
      const sku = uc(it && it.sku);
      if (!sku || !okKey(sku)) throw new Error(`Box ${n}: a line has no SKU.`);
      if (bySku.has(sku)) throw new Error(`Box ${n}: ${sku} is on two lines — put them on one.`);
      bySku.add(sku);
      const qty = Number(it.qty);
      if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) throw new Error(`Box ${n}, ${sku}: quantity ${s(it.qty)} is not whole pieces (1 to ${nf(MAX_QTY)}).`);
      const wt = it.perPcsWt === undefined || it.perPcsWt === null || it.perPcsWt === '' ? 0 : wtOf(it.perPcsWt, `${sku} weight`);
      for (const k of ['desc', 'size', 'material']) if (s(it[k]).length > 300) throw new Error(`Box ${n}, ${sku}: ${k} is too long.`);
      box.items.push({ sku, desc: s(it.desc) || sku, size: s(it.size), material: s(it.material) || '100% COTTON', qty, perPcsWt: wt });
    }
    out.push(box);
  });
  return out.sort((a, c) => a.n - c.n);
}
function dimOf(v: unknown, n: number, k: string): number | '' {
  if (v === undefined || v === null || v === '') return '';
  if (!isNum(v) || pkNum(v) < 0) throw new Error(`Box ${n}: ${k} is below 0 or not a number.`);
  return pkNum(v);
}
function wtOf(v: unknown, what: string): number {
  if (!isNum(v) || pkNum(v) < 0 || pkNum(v) > MAX_WT) throw new Error(`${what} must be a number from 0 to ${nf(MAX_WT)}.`);
  return pkNum(v);
}
/** the pieces in the boxes, per SKU (page: packBoxTotals) */
export function boxTotals(p: any): Record<string, number> {
  const out: Record<string, number> = {};
  for (const b of p.boxes || []) for (const it of b.items || []) { const k = uc(it.sku), q = Number(it.qty) || 0; if (k && q > 0) out[k] = (out[k] || 0) + q; }
  return out;
}
const sameTotals = (a: Record<string, number>, b: Record<string, number>) => { const ka = Object.keys(a), kb = Object.keys(b); return ka.length === kb.length && ka.every(k => a[k] === b[k]); };
const boxOf = (p: any, n: number) => {
  let b = (p.boxes || []).find((x: any) => +x.n === n);
  if (!b) {
    if ((p.boxes || []).length >= MAX_BOXES) throw new Error(`A list can have at most ${MAX_BOXES} boxes.`);
    b = { n, L: '', W: '', H: '', items: [] };
    p.boxes = (p.boxes || []).concat([b]).sort((a: any, c: any) => a.n - c.n);
  }
  return b;
};
const guarded = (p: any) => !!(p && p.scan && ((p.scan.orders || []).length || (p.scan.plan || []).length));

/** What the lists of a packed-against list want: per SKU the lines with what is left (page: PACK_CORE.lines) */
function linesOf(orderLines: OrderLine[], packed: any) {
  const by = new Map<string, any[]>();
  for (const o of orderLines || []) {
    const sku = uc(o && o.sku);
    if (!sku || !o.orderNo) continue;
    const got = Number(((packed || {})[sku] || {})[o.orderNo]) || 0, qty = Number(o.qty) || 0, store = Number(o.store) || 0;
    const l = { orderNo: o.orderNo, qty, store, got, left: Math.max(0, Math.min(qty, store) - got) };
    if (!by.has(sku)) by.set(sku, []);
    by.get(sku)!.push(l);
  }
  return by;
}
/** The page's PACK_CORE.apply, but all-or-nothing: the parts taken, or the words why not. */
function packApply(sku: string, orderLines: OrderLine[], packed: any, want: number, ofFba: boolean): { orderNo: string; qty: number }[] {
  const ls = linesOf(orderLines, packed).get(sku);
  if (!ls) throw new Error(`${sku} is not ${ofFba ? 'on this FBA list.' : 'on any order of this list.'} Nothing was saved.`);
  let left = want;
  const parts: { orderNo: string; qty: number }[] = [];
  for (const l of ls) { if (left <= 0) break; const q = Math.min(left, l.left); if (q > 0) { parts.push({ orderNo: l.orderNo, qty: q }); left -= q; } }
  if (!parts.length) {
    const capped = ls.some(l => l.qty - l.got > 0 && l.store - l.got <= 0);
    throw new Error(ofFba ? `Every piece of ${sku} on the FBA list is already packed. Nothing was saved.`
      : capped ? `The India Store holds no more ${sku} for these orders — receive it in Finished Goods first. Nothing was saved.`
        : `Every order line for ${sku} is already packed. Nothing was saved.`);
  }
  if (left > 0) throw new Error(`${sku}: only ${nf(want - left)} more can be packed against ${ofFba ? 'the FBA list' : 'the orders'}, and this scan asks for ${nf(want)}. Nothing was saved — scan ${nf(want - left)}.`);
  packed[sku] = packed[sku] || {};
  for (const p of parts) packed[sku][p.orderNo] = (Number(packed[sku][p.orderNo]) || 0) + p.qty;
  return parts;
}
/** Give n pieces of a SKU back to the orders, newest order first (page: pksUntakeAny). */
function packUntake(packed: any, sku: string, n: number) {
  const m = packed && packed[sku];
  if (!m) return;
  let rest = n;
  for (const [no, q] of Object.entries(m).reverse()) {
    if (rest <= 0) break;
    const t = Math.min(rest, Number(q) || 0);
    if (t <= 0) continue;
    m[no] = Math.max(0, (Number(q) || 0) - t); rest -= t;
    if (!m[no]) delete m[no];
  }
  if (!Object.keys(m).length) delete packed[sku];
}

type Kit = ReturnType<typeof txKit>;
/** A scanned code to its SKU: the FNSKU list, then the master, then a SKU the weight master already knows (page: pksResolve). '' if none. */
async function resolve(t: Kit, code: string): Promise<{ sku: string; how: string; master: any }> {
  const c = uc(code);
  const fn: any = await t.get('pt_fnskuMap');
  const list = '\n' + s(fn && fn.list);
  const at = list.indexOf('\n' + c + '\t');
  if (at >= 0) {
    const sku = uc(list.slice(at + c.length + 2).split('\n')[0]);
    if (sku) return { sku, how: 'fnsku', master: valuesOf(await t.get('pt_masterDB', 'sku', sku)).find(r => uc(r.sku) === sku) || null };
  }
  const master = valuesOf(await t.get('pt_masterDB', 'sku', c)).find(r => uc(r.sku) === c) || null;
  if (master) return { sku: c, how: 'sku', master };
  if (okKey(c)) { const w: any = await t.get(WT_PATH + '/' + c); if (w && w.sku) return { sku: c, how: 'sku', master: null }; }
  return { sku: '', how: '', master: null };
}
/** What a new line in a box starts with: the typed description/size win, then the master (page: pkLookupSku) */
async function itemInfo(t: Kit, sku: string, master: any) {
  const w: any = okKey(sku) ? await t.get(WT_PATH + '/' + sku) : null;
  const size = s(w && w.size) || s(master && master.size);
  const base = s(master && master.subtype);
  let desc = s(w && w.desc);
  if (!desc && base) { desc = 'Cotton ' + base; if (size) desc += ' ' + size; }
  return { desc: desc || sku, size, material: '100% COTTON', perPcsWt: Number(w && w.wt) || 0 };
}

/** Merge learned weights / descriptions into rp_packwt, one record per SKU. Returns the changes. */
async function weightChanges(t: Kit, email: string, nowIso: string, weights: any, meta: any, onlyBlank: boolean): Promise<{ changes: any[]; n: number }> {
  const w = weights && typeof weights === 'object' && !Array.isArray(weights) ? weights : {};
  const m = meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {};
  const skus = [...new Set([...Object.keys(w), ...Object.keys(m)].map(uc))].sort();
  if (skus.length > 500) throw new Error('Too many SKUs in one go.');
  const changes: any[] = [];
  for (const sku of skus) {
    if (!okKey(sku)) throw new Error(`"${sku}" is not a SKU the weight master can hold.`);
    await t.lock('pack-wt:' + sku);
    const cur: any = (await t.get(WT_PATH + '/' + sku)) || {};
    const rec: any = { ...cur, sku, by: email, at: nowIso };
    let touched = false;
    const key = Object.keys(w).find(k => uc(k) === sku);
    if (key !== undefined) {
      const wt = wtOf(w[key], `${sku} weight`);
      if (!(onlyBlank && Number(cur.wt) > 0) && !(onlyBlank && !wt)) { rec.wt = wt; touched = true; }
    }
    const mk = Object.keys(m).find(k => uc(k) === sku);
    if (mk !== undefined && m[mk] && typeof m[mk] === 'object') {
      for (const f of ['desc', 'size', 'subcat']) if (m[mk][f] !== undefined) { if (s(m[mk][f]).length > 300) throw new Error(`${sku}: ${f} is too long.`); rec[f] = s(m[mk][f]); touched = true; }
    }
    if (touched) changes.push({ k: 'put', p: WT_PATH + '/' + sku, v: rec, t: nowIso });
  }
  return { changes, n: changes.length };
}

export async function packingLists(email: string, x: PackInput, d: PackDeps): Promise<any> {
  const bad = checkPacking(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  const sections = ([] as string[]).concat((p && p.tabs) || [], (p && p.replTabs) || []);
  if (!p || p.vendor || !(p.admin === true || p.fgiEdit === true || p.fgiEntry === true || p.repl === true || sections.includes('repl') || sections.includes('pack'))) throw new Error(PACK_NO_RIGHT);
  const nowIso = new Date(d.now()).toISOString();
  const today = new Date(d.now() + 19_800_000).toISOString().slice(0, 10);   // the day in India
  const stamp = (rec: any) => { rec.updatedAt = nowIso; rec.updatedBy = email; return rec; };

  return d.tx(async sql => {
    const t = txKit(sql);
    const key = requestKey(email, 'packing-lists', x.requestId);

    /* ---------- the learned weights ---------- */
    if (x.op === 'weights') {
      const r = await weightChanges(t, email, nowIso, x.weights, x.meta, x.onlyBlank === true);
      await t.save(r.changes, 'server · packing list weights');
      return { ok: true, op: 'weights', saved: r.n };
    }

    /* ---------- a new list ---------- */
    if (x.op === 'import') {
      const l = x.list, fbaListId = s(x.fbaListId);
      let id = 'PK' + key.toUpperCase(), rec: any;
      if (fbaListId) id = 'PK-' + fbaListId;
      await t.lock('pack-list:' + id);
      const had: any = await t.get(`${LIST_PATH}/${id}`);
      if (had && had.id) return { ok: true, op: 'import', repeat: true, id, boxes: (had.boxes || []).length };
      const base = { id, date: s(l.date) || today, invoice: s(l.invoice), title: s(l.title), account: s(l.account), status: 'progress', pkgWt: l.pkgWt === undefined ? 1.5 : wtOf(l.pkgWt, 'Packing weight'),
        volDiv: l.volDiv === undefined ? 5000 : (pkNum(l.volDiv) > 0 ? pkNum(l.volDiv) : 5000), reqs: [] as string[] };
      if (x.scan || fbaListId) {
        let scan: any, account = base.account;
        if (fbaListId) {
          if (!d.fbaPlan) throw new Error('FBA lists are not on this server yet, so a list for one cannot be started here — nothing was saved.');
          const open = await d.fbaPlan(sql, fbaListId);
          if (!open) throw new Error('This FBA list is no longer open for packing — press Refresh.');
          account = open.account;
          scan = { orders: [], plan: open.lines.map(q => ({ sku: uc(q.sku), qty: q.qty })), planNo: fbaListId, handoverTo: s(x.scan && x.scan.handoverTo), packed: {}, wrong: [], ledgerIds: [], done: false, fbaListId };
        } else {
          const orders = [...new Set((Array.isArray(x.scan.orders) ? x.scan.orders : []).map(uc).filter(Boolean))] as string[];
          const plan: { sku: string; qty: number }[] = [];
          for (const q of Array.isArray(x.scan.plan) ? x.scan.plan : []) {
            const sku = uc(q && q.sku);
            if (!Number.isInteger(q && q.qty) || q.qty < 1 || q.qty > MAX_QTY) throw new Error(`${sku || 'A plan line'}: quantities must be whole pieces. Correct the pasted plan.`);
            if (!(await resolve(t, sku)).sku) throw new Error(`Not a SKU this app knows: ${sku}`);
            plan.push({ sku, qty: q.qty });
          }
          if (!orders.length && !plan.length) throw new Error('Enter the order numbers or paste an Amazon plan — or start a box list without orders.');
          if (!d.orderLines) throw new Error('The order check is not on this server yet, so a list packed against orders cannot be started here — nothing was saved.');
          scan = { orders, plan, planNo: plan.length ? 'FBA-PLAN-' + stableId(key).toUpperCase() : '', handoverTo: s(x.scan.handoverTo), packed: {}, wrong: [], ledgerIds: [], done: false };
          const lines = await d.orderLines(sql, scan);
          const known = new Set(lines.map(o => uc(o.orderNo)));
          const unknown = orders.filter(o => !known.has(o));
          if (unknown.length) throw new Error(`Not in the Order Console: ${unknown.join(', ')}`);
        }
        rec = { ...base, account, title: base.title || 'Scan ' + base.date + (base.invoice ? ' · ' + base.invoice : ''), boxes: [], by: email, src: 'scan', scan, createdAt: base.date };
      } else {
        const boxes = cleanBoxes(l.boxes);
        if (s(l.source)) {
          await t.lock('pack-import');
          const twin = valuesOf(await t.get(LIST_PATH)).find(q => q.id !== id && s(q.source) === s(l.source) && s(q.invoice) === base.invoice);
          if (twin && x.duplicateOk !== true) throw new Error(`This file${base.invoice ? ' with invoice ' + base.invoice : ''} is already saved as the list "${s(twin.title)}" of ${s(twin.date)}. If a second one is meant, send it again with "duplicateOk" — nothing was saved.`);
        }
        rec = { ...base, boxes, source: s(l.source), by: email, createdAt: base.date };
      }
      const changes: any[] = [{ k: 'put', p: `${LIST_PATH}/${id}`, v: stamp(rec), t: nowIso }];
      let learned = 0;
      if (x.learn && typeof x.learn === 'object') { const w = await weightChanges(t, email, nowIso, x.learn, null, true); changes.push(...w.changes); learned = w.n; }
      await t.save(changes, 'server · packing list import');
      return { ok: true, op: 'import', repeat: false, id, boxes: rec.boxes.length, pieces: Object.values(boxTotals(rec)).reduce((a, q) => a + q, 0), learned };
    }

    /* ---------- everything else works on a list that is there, under its lock ---------- */
    const id = s(x.id);
    await t.lock('pack-list:' + id);
    const cur: any = await t.get(`${LIST_PATH}/${id}`);
    const missing = !cur || !cur.id;
    if (x.op === 'delete') {
      if (missing) return { ok: true, op: 'delete', repeat: true, id };
      const fbaId = cur.scan && cur.scan.fbaListId;
      if (fbaId) {
        if (!d.boxesChanged) throw new Error('FBA lists are not on this server yet, so the packing list of one cannot be deleted here — nothing was saved.');
        await d.boxesChanged(sql, fbaId, {});
      }
      await t.save([{ k: 'put', p: `${LIST_PATH}/${id}`, v: null, t: nowIso }], 'server · packing list delete');
      return { ok: true, op: 'delete', repeat: false, id };
    }
    if (x.op === 'status') {
      if (missing) return { ok: true, op: 'status', repeat: true, missing: true, id };   // the page only warned
      if (s(cur.status) === s(x.status)) return { ok: true, op: 'status', repeat: true, id, status: s(x.status) };
      await t.save([{ k: 'put', p: `${LIST_PATH}/${id}`, v: stamp({ ...cur, status: s(x.status) }), t: nowIso }], 'server · packing list status');
      return { ok: true, op: 'status', repeat: false, id, status: s(x.status), word: STATUS_WORD[s(x.status)] };
    }
    if (missing) throw new Error('That packing list is not there any more — press Refresh.');
    const rec: any = JSON.parse(JSON.stringify(cur));
    const before = boxTotals(rec);
    const changes: any[] = [];

    if (x.op === 'edit') {
      const v = x.values || {};
      if (v.title !== undefined) { if (s(v.title).length > 300) throw new Error('title is too long.'); rec.title = s(v.title); }
      if (v.invoice !== undefined) { if (s(v.invoice).length > 300) throw new Error('invoice is too long.'); rec.invoice = s(v.invoice); }
      if (v.account !== undefined) { if (s(v.account).length > 300) throw new Error('account is too long.'); rec.account = s(v.account); }
      if (v.date !== undefined) { if (!/^\d{4}-\d{2}-\d{2}$/.test(s(v.date))) throw new Error('The date must be a real date.'); rec.date = s(v.date); }
      if (v.status !== undefined) { if (!STATUS.includes(s(v.status))) throw new Error('The status is Draft, In progress or Completed.'); rec.status = s(v.status); }
      if (v.pkgWt !== undefined) rec.pkgWt = wtOf(v.pkgWt, 'Packing weight');
      if (v.volDiv !== undefined) rec.volDiv = pkNum(v.volDiv) > 0 ? pkNum(v.volDiv) : 5000;
      if (v.handoverTo !== undefined) { if (!rec.scan) throw new Error('This list has no scan to hand over.'); rec.scan.handoverTo = s(v.handoverTo); }
      for (const b of Array.isArray(x.boxes) ? x.boxes : []) {
        const box = (rec.boxes || []).find((q: any) => +q.n === Number(b && b.n));
        if (!box) throw new Error(`Box ${s(b && b.n)} is not in this list any more — press Refresh.`);
        for (const k of ['L', 'W', 'H']) if (b[k] !== undefined) box[k] = dimOf(b[k], box.n, k);
        if (b.grossWtOverride !== undefined) box.grossWtOverride = b.grossWtOverride === '' || b.grossWtOverride === null ? '' : wtOf(b.grossWtOverride, `Box ${box.n} gross weight`);
      }
      // a weight or a description is a fact about the SKU: it goes to every box that carries it, and to the master
      const ws = x.weights && typeof x.weights === 'object' ? x.weights : {}, ms = x.meta && typeof x.meta === 'object' ? x.meta : {};
      for (const [k, w] of Object.entries(ws)) { const sku = uc(k); const wt = wtOf(w, `${sku} weight`); for (const b of rec.boxes || []) for (const it of b.items || []) if (uc(it.sku) === sku) it.perPcsWt = wt; }
      for (const [k, m] of Object.entries<any>(ms)) { const sku = uc(k); for (const b of rec.boxes || []) for (const it of b.items || []) if (uc(it.sku) === sku && m && typeof m === 'object') for (const f of ['desc', 'size']) if (m[f] !== undefined) it[f] = s(m[f]); }
      if (x.weights || x.meta) changes.push(...(await weightChanges(t, email, nowIso, x.weights, x.meta, false)).changes);
      changes.unshift({ k: 'put', p: `${LIST_PATH}/${id}`, v: stamp(rec), t: nowIso });
      await t.save(changes, 'server · packing list edit');
      return { ok: true, op: 'edit', repeat: false, id };
    }

    /* ---------- scan: pieces into, or out of, one box ---------- */
    const rk = 'r' + key;
    if ((rec.reqs || []).includes(rk)) return { ok: true, op: 'scan', repeat: true, id, results: [], pieces: 0 };
    if (s(rec.status) === 'done' || (rec.scan && rec.scan.done === true)) throw new Error(`"${s(rec.title) || id}" is ${rec.status === 'done' ? 'Completed' : 'finished'} and takes no more scans. Open it again (set it In progress) first — nothing was saved.`);
    const ofFba = !!(rec.scan && rec.scan.fbaListId);
    let orderLines: OrderLine[] = [];
    if (guarded(rec)) {
      if (ofFba) orderLines = (rec.scan.plan || []).map((q: any) => ({ sku: uc(q.sku), orderNo: rec.scan.planNo, qty: q.qty, store: q.qty, plan: true }));
      else {
        if (!d.orderLines) throw new Error('The order check is not on this server yet, so a list packed against orders cannot be scanned here — nothing was saved.');
        orderLines = await d.orderLines(sql, rec.scan);
      }
    }
    const results: any[] = [];
    let pieces = 0;
    for (const ln of x.lines) {
      const r = await resolve(t, ln.code);
      if (!r.sku) throw new Error(`${uc(ln.code)}: this code is not in the FNSKU list and is not a SKU this app knows. Nothing was saved.`);
      const sku = r.sku, n: number = ln.n;
      if (n > 0) {
        if (guarded(rec)) { rec.scan.packed = rec.scan.packed || {}; packApply(sku, orderLines, rec.scan.packed, n, ofFba); }
        const box = boxOf(rec, x.box);
        let it = box.items.find((q: any) => uc(q.sku) === sku);
        if (!it) { it = { sku, ...(await itemInfo(t, sku, r.master)), qty: 0 }; box.items.push(it); }
        it.qty = (Number(it.qty) || 0) + n;
        results.push({ sku, box: box.n, qty: it.qty, added: n });
      } else {
        const box = (rec.boxes || []).find((q: any) => +q.n === x.box);
        const it = box && box.items.find((q: any) => uc(q.sku) === sku);
        if (!it) throw new Error(`${sku} is not in box ${x.box}, so nothing can be taken out of it. Nothing was saved.`);
        const k = -n;
        if (k > it.qty) throw new Error(`${sku}: box ${x.box} holds ${nf(it.qty)} piece(s), so ${nf(k)} cannot be taken out. Nothing was saved.`);
        it.qty -= k;
        if (it.qty <= 0) box.items = box.items.filter((q: any) => q !== it);
        if (guarded(rec)) packUntake(rec.scan.packed, sku, k);
        results.push({ sku, box: box.n, qty: Math.max(0, it.qty), added: n });
      }
      pieces += n;
    }
    const after = boxTotals(rec);
    if (!sameTotals(before, after) && ofFba) {
      if (!d.boxesChanged) throw new Error('FBA lists are not on this server yet, so the boxes of one cannot change here — nothing was saved.');
      await d.boxesChanged(sql, rec.scan.fbaListId, after);
    }
    rec.reqs = (rec.reqs || []).concat([rk]).slice(-REQS_KEEP);
    await t.save([{ k: 'put', p: `${LIST_PATH}/${id}`, v: stamp(rec), t: nowIso }], 'server · packing list scan');
    return { ok: true, op: 'scan', repeat: false, id, box: x.box, results, pieces,
      ...(guarded(rec) ? { left: [...linesOf(orderLines, rec.scan.packed).values()].reduce((a, ls) => a + ls.reduce((b, l) => b + l.left, 0), 0) } : {}) };
  }, email);
}
