/* ACTION · PURCHASE ORDERS (Replenishment) — add / edit / delete a PO, log a follow-up, import POs from a sheet (9 Dec, replenishment data into the ERP layer).
 *
 * Page: Replenish-App/src/app/replenishment/purchase-orders.js (pmSave, pmDelete) and follow-ups.js (fuSaveBtn, the CSV import). Today the page
 * writes the Firestore collection po/{id} itself, the WHOLE document every time, so a follow-up logged while somebody saved the PO was lost.
 * Here, as the signed-in person, in ONE transaction each, under a lock on the PO:
 *   add       the page's checks, the id comes from the request (requestKey), so a repeat writes nothing twice
 *   edit      the whole PO is replaced (as the page does) but its follow-ups are NOT touched; an optional `was` (the `at` the person read) refuses a
 *             save over somebody else's newer save ("changed by someone else — press Refresh")
 *   delete    the PO and all its follow-ups go; a second press (already gone) is not an error
 *   followup  ONE follow-up added on its own path, never rewriting the PO
 *   import    the sheet's rows grouped into POs as the page does; ALL OR NOTHING; at most 2,000 rows; every bad line listed with its reason
 *
 * WHERE THE DATA LIVES (readers must rebuild the PO from these two places):
 *   rp_po/<id>                  the PO record: brand, supplier, mode, orderDate, eta, priority, status, note, lines[], by, at (+ req = the request
 *                               that last wrote it; it makes a repeat harmless). NO follow-ups in it.
 *   rp_poFollowup/<id>/<fid>    one record per follow-up: { date, note, by, at }.   fid = 'fu_' + requestKey(...)  (a follow-up moved over from an
 *                               old PO record is 'lg_' + a stable hash, flagged legacy:true)
 *   TO REBUILD A PO FOR THE SCREEN:  po = rp_po/<id>;  po.followups = values of rp_poFollowup/<id>/* (and, for a PO copied straight from Firestore
 *   that still has a followups[] array inside it, those entries too), sorted by date then at then fid. Any save that touches such a PO moves the
 *   old array out to rp_poFollowup/<id>/lg_* and drops it from the record, so nothing is listed twice.
 *   new PO ids are 'po_' + requestKey(email, 'purchase-orders', requestId [+ '|g|' + first sheet line, for an import]); a PO copied from Firestore keeps its old id.
 *
 * RIGHTS: the page has no gate beyond the screen; Firestore's rules gate `repl`. Here: admin or the section "Replenishment" ('repl' in replTabs);
 * an old access record that has repl: true and no sections chosen is read as every section (access-design.js personAccess). Never a vendor.
 *
 * PAGE BUGS NOT COPIED
 *   - a stale copy of the PO overwrote follow-ups logged meanwhile (and the follow-up write read the whole array first): own paths now
 *   - import: a bad brand / mode / status / priority was quietly turned into SP / sea / ordered (status) or kept as typed (brand): now a bad line
 *   - import: a row with no supplier, or with a supplier but no SKU, was silently dropped (with its PO): now a bad line
 *   - import: no date check at all (the editor checks Order against Delivery): the same ptDateOrderErr runs on every PO, dates must be real days
 *   - import: a line with only the Total column was saved as airQty 0, seaQty 0, qty N, and lTot() then shows 0 (it trusts the split once one
 *     is present): the total is put on the PO's mode (air or sea) so the split and the total agree
 *   - import: rows grouped without the brand, so two brands of one supplier merged into the first row's brand: the brand is part of the group now
 *   - import: a PO ID that matches nothing wrote a document at that typed id (a typo made a stray PO): refused as a bad line
 *   - pieces could be fractions (12.5) and the editor never checked the status / mode / priority / brand values: whole pieces, and the lists checked
 *   - import: the replaced PO was written without its note (the sheet has no note column), wiping it: the note is kept
 *   - `at: serverTimestamp()` becomes an ISO text; `by` is the signed-in e-mail
 *   The "this SKU is not known — add it anyway?" question (poSkuWanted) is asked on the page, not here: no master is read, nothing is refused for it. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, stableId } from './tx-kit.ts';

export const PO_NODE = 'rp_po';
export const PO_FU_NODE = 'rp_poFollowup';
export const PO_NO_RIGHT = 'Purchase orders are for the Replenishment screen. Ask an admin to switch on "Replenishment" for your account.';
export const PO_MAX_ROWS = 2000;
export const PO_MAX_LINES = 200;
export const PO_MAX_FOLLOWUPS = 1000;

export interface PoPerms { admin?: boolean; vendor?: boolean; replTabs?: string[]; repl?: boolean; [k: string]: unknown }
export interface PoDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<PoPerms | null>;
  now: () => number;
}
export interface PoValues { brand?: string; supplier?: string; mode?: string; orderDate?: string; eta?: string; priority?: string; status?: string; note?: string;
  lines?: { sku?: string; subcat?: string; color?: string; size?: string; airQty?: number | string; seaQty?: number | string; qty?: number | string }[] }
export interface PoImportRow { line?: number; id?: string; supplier?: string; brand?: string; sku?: string; subcat?: string; color?: string; size?: string;
  air?: number | string; sea?: number | string; qty?: number | string; mode?: string; orderDate?: string; eta?: string; priority?: string; status?: string }
export type PoInput =
  | { requestId: string; op: 'add'; values: PoValues }
  | { requestId: string; op: 'edit'; id: string; values: PoValues; was?: string }
  | { requestId: string; op: 'delete'; id: string }
  | { requestId: string; op: 'followup'; id: string; date: string; note?: string }
  | { requestId: string; op: 'import'; rows: PoImportRow[]; fileName?: string };

const s = (v: unknown) => String(v == null ? '' : v).trim();
const nf = (n: number) => Number(n).toLocaleString('en-US');
const idOk = (v: unknown) => typeof v === 'string' && /^[\w.-]{2,100}$/.test(v);
const NUM_MAX = 9_999_999;
const PRIOS = ['high', 'medium', 'low'];
const STATUS_NAME: Record<string, string> = { draft: 'Draft', ordered: 'Ordered', transit: 'In transit', received: 'Received', cancelled: 'Cancelled' };

/** may this person use the Replenishment screen: admin, the section 'repl', or an old whole-ERP record (repl: true, no sections chosen). Never a vendor. */
export function mayPo(p: PoPerms | null): boolean {
  if (!p || p.vendor) return false;
  if (p.admin === true) return true;
  const tabs = Array.isArray(p.replTabs) ? p.replTabs : [];
  return tabs.includes('repl') || (p.repl === true && tabs.length === 0);
}

/** A real calendar day as YYYY-MM-DD from ISO, DD-MM-YYYY, DD/MM/YYYY or an Excel serial. '' = blank, null = not a date. */
export function poDate(v: unknown): string | null {
  const t = s(v);
  if (!t) return '';
  const p2 = (x: string) => x.padStart(2, '0');
  let iso: string;
  if (/^\d{5}(\.\d+)?$/.test(t) && Number(t) > 20000 && Number(t) < 80000) iso = new Date(Math.round((Math.floor(Number(t)) - 25569) * 86400000)).toISOString().slice(0, 10);
  else {
    let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:$|[T ])/);
    if (m) iso = `${m[1]}-${p2(m[2])}-${p2(m[3])}`;
    else if ((m = t.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/))) iso = `${m[3]}-${p2(m[2])}-${p2(m[1])}`;
    else return null;
  }
  const d = new Date(iso + 'T00:00:00Z');
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
}
const dayWords = (t: string) => { const [y, m, d] = t.split('-'); return `${d}/${m}/${y}`; };
/** page: ptDateOrderErr (helpers.js:39). Blank dates are skipped; a later step may not come before the one before it. */
export function poDateOrderErr(steps: [string, string][]): string {
  const set = steps.filter(([, d]) => s(d));
  for (let i = 1; i < set.length; i++)
    if (set[i][1] < set[i - 1][1]) return `${set[i][0]} date ${dayWords(set[i][1])} is before the ${set[i - 1][0]} date ${dayWords(set[i - 1][1])}.`;
  return '';
}

const brandOf = (v: unknown): string | null => { const t = s(v).toLowerCase(); return !t || t === 'sp' || t === 'ridhi' ? 'SP' : t === 'cpc' ? 'CPC' : null; };
const modeOf = (v: unknown): string | null => { const t = s(v).toLowerCase(); return !t ? 'sea' : /^air/.test(t) ? 'air' : /^sea/.test(t) ? 'sea' : null; };
const prioOf = (v: unknown): string | null => { const t = s(v).toLowerCase(); return !t ? 'medium' : PRIOS.includes(t) ? t : null; };
const statusOf = (v: unknown, dflt: string): string | null => {
  const t = s(v).toLowerCase(); if (!t) return dflt;
  for (const k of Object.keys(STATUS_NAME)) if (k === t || STATUS_NAME[k].toLowerCase() === t) return k;
  return null;
};
const qn = (v: unknown): number => (s(v) === '' ? 0 : Number(s(v)));

/** One line as the page stores it (pmSave): air + sea, qty = their sum. A line with only a Total goes on the PO's mode. */
export function poLine(l: any, mode: string): { line?: any; err?: string } {
  const sku = s(l && l.sku);
  if (!sku) return { err: 'Put in the SKU.' };
  if (sku.length > 60) return { err: `SKU "${sku.slice(0, 20)}…" is too long.` };
  let air = qn(l.airQty ?? l.air), sea = qn(l.seaQty ?? l.sea);
  const tot = qn(l.qty);
  if (!isFinite(air) || !isFinite(sea) || !isFinite(tot)) return { err: `${sku}: the quantity is not a number.` };
  if (air < 0 || sea < 0 || tot < 0) return { err: `${sku}: Air and Sea quantities cannot be below 0.` };
  if (!(air + sea > 0)) { if (tot > 0) { if (mode === 'air') air = tot; else sea = tot; } }
  const qty = air + sea;
  if (!(qty > 0)) return { err: `${sku}: put in an Air or Sea quantity above 0.` };
  if (!Number.isInteger(air) || !Number.isInteger(sea)) return { err: `${sku}: quantities are whole pieces.` };
  if (qty > NUM_MAX) return { err: `${sku}: ${nf(qty)} is more than a purchase order line can hold.` };
  return { line: { sku, subcat: s(l.subcat).slice(0, 40), color: s(l.color).slice(0, 40), size: s(l.size).slice(0, 30), airQty: air, seaQty: sea, qty } };
}

/** The PO's own fields checked in the page's order: supplier, lines, dates (Order against Delivery), then the lists the page's selects hold. */
export function poValidate(v: any, defStatus: string): { rec?: any; err?: string } {
  const supplier = s(v && v.supplier);
  if (!supplier) return { err: 'Enter a supplier.' };
  if (supplier.length > 200) return { err: 'The supplier name is too long.' };
  const mode = modeOf(v.mode);
  if (!mode) return { err: `Mode "${s(v.mode)}" — pick Air or Sea.` };
  if (!Array.isArray(v.lines) || !v.lines.length) return { err: 'Add at least one line.' };
  if (v.lines.length > PO_MAX_LINES) return { err: `A purchase order holds at most ${PO_MAX_LINES} lines — split it.` };
  const lines: any[] = [];
  for (let i = 0; i < v.lines.length; i++) {
    const r = poLine(v.lines[i], mode);
    if (r.err) return { err: `Line ${i + 1}: ${r.err}` };
    lines.push(r.line);
  }
  const od = poDate(v.orderDate), dd = poDate(v.eta);
  if (od === null) return { err: `Order date "${s(v.orderDate)}" is not a date.` };
  if (dd === null) return { err: `Delivery date "${s(v.eta)}" is not a date.` };
  const late = poDateOrderErr([['Order', od], ['Delivery', dd]]);
  if (late) return { err: late };
  const brand = brandOf(v.brand), priority = prioOf(v.priority), status = statusOf(v.status, defStatus);
  if (!brand) return { err: `Brand "${s(v.brand)}" — pick SP or CPC.` };
  if (!priority) return { err: `Priority "${s(v.priority)}" — pick High, Medium or Low.` };
  if (!status) return { err: `Status "${s(v.status)}" — pick Draft, Ordered, In transit, Received or Cancelled.` };
  return { rec: { brand, supplier, mode, orderDate: od, eta: dd, priority, status, note: s(v.note).slice(0, 500), lines } };
}

export function checkPo(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!['add', 'edit', 'delete', 'followup', 'import'].includes(x.op)) return 'Say whether to add, edit, delete, log a follow-up or import.';
  if (x.op === 'import') {
    if (!Array.isArray(x.rows) || !x.rows.length) return 'No valid rows found.';
    if (x.rows.length > PO_MAX_ROWS) return `The sheet has more than ${nf(PO_MAX_ROWS)} rows — split it.`;
    return '';
  }
  if (x.op !== 'add' && !idOk(x.id)) return 'Which purchase order?';
  if (x.op === 'delete') return '';
  if (x.op === 'followup') {
    if (!s(x.date)) return 'Pick a follow-up date.';
    if (poDate(x.date) === null || poDate(x.date) === '') return `Follow-up date "${s(x.date)}" is not a date.`;
    return '';
  }
  if (!x.values || typeof x.values !== 'object' || Array.isArray(x.values)) return 'The form values are missing.';
  const v = x.values;
  if ([v.brand, v.supplier, v.mode, v.orderDate, v.eta, v.priority, v.status].some(f => typeof f === 'string' && f.length > 200)) return 'A box is too long.';
  if (typeof v.note === 'string' && v.note.length > 5000) return 'The note is too long.';
  if (x.was != null && typeof x.was !== 'string') return 'The save stamp (was) is not valid.';
  return '';
}

type Change = { k: 'put'; p: string; v: unknown; t: string };
const isRec = (v: any) => !!v && typeof v === 'object' && !Array.isArray(v);

/** A PO copied from Firestore may still hold followups[] inside it: lift them to their own paths, return the record without them. */
function detach(id: string, cur: any, nowIso: string): { rec: any; moves: Change[]; had: boolean } {
  const { followups, ...rec } = cur;
  const moves: Change[] = [];
  if (Array.isArray(followups)) {
    followups.forEach((f: any, i: number) => {
      if (!f || typeof f !== 'object') return;
      const fid = 'lg_' + stableId([id, i, s(f.date), s(f.note), s(f.by)].join('|'));
      moves.push({ k: 'put', p: `${PO_FU_NODE}/${id}/${fid}`, v: { date: s(f.date), note: s(f.note).slice(0, 300), by: s(f.by), at: typeof cur.at === 'string' ? cur.at : nowIso, legacy: true }, t: nowIso });
    });
  }
  return { rec, moves, had: Array.isArray(followups) };
}

async function saveAll(t: ReturnType<typeof txKit>, changes: Change[], screen: string) {
  for (let i = 0; i < changes.length; i += 400) await t.save(changes.slice(i, i + 400), screen);
}

export async function purchaseOrders(email: string, x: PoInput, d: PoDeps): Promise<any> {
  const bad = checkPo(x);
  if (bad) throw new Error(bad);
  if (!mayPo(await d.perms(email))) throw new Error(PO_NO_RIGHT);
  const nowIso = new Date(d.now()).toISOString();
  const key = requestKey(email, 'purchase-orders', x.requestId);

  return d.tx(async sql => {
    const t = txKit(sql);

    if (x.op === 'import') return importPos(t, email, x, nowIso);

    if (x.op === 'add') {
      const v = poValidate(x.values, 'draft');
      if (v.err) throw new Error(v.err);
      const id = 'po_' + key;
      await t.lock('rp-po:' + id);
      if (isRec(await t.get(`${PO_NODE}/${id}`))) return { ok: true, repeat: true, id };
      await t.save([{ k: 'put', p: `${PO_NODE}/${id}`, v: { ...v.rec, by: email, at: nowIso, req: key }, t: nowIso }], 'server · purchase order add');
      return { ok: true, repeat: false, id };
    }

    const id = x.id;
    await t.lock('rp-po:' + id);
    const cur: any = await t.get(`${PO_NODE}/${id}`);

    if (x.op === 'delete') {
      const fups = await t.get(`${PO_FU_NODE}/${id}`);
      const fids = isRec(fups) ? Object.keys(fups) : [];
      if (!isRec(cur) && !fids.length) return { ok: true, repeat: true, id, followupsRemoved: 0 };     // already gone: a second press is not an error
      const changes: Change[] = fids.map(f => ({ k: 'put', p: `${PO_FU_NODE}/${id}/${f}`, v: null, t: nowIso }));
      if (isRec(cur)) changes.push({ k: 'put', p: `${PO_NODE}/${id}`, v: null, t: nowIso });
      await saveAll(t, changes, 'server · purchase order delete');
      return { ok: true, repeat: false, id, followupsRemoved: fids.length };
    }

    if (!isRec(cur)) throw new Error('That purchase order is not there any more — press Refresh.');

    if (x.op === 'edit') {
      const v = poValidate(x.values, 'draft');
      if (v.err) throw new Error(v.err);
      if (cur.req === key) return { ok: true, repeat: true, id };
      if (x.was && typeof cur.at === 'string' && cur.at !== x.was) throw new Error('This purchase order was changed by someone else since you opened it — press Refresh and make your change again.');
      const mv = detach(id, cur, nowIso);
      await saveAll(t, [{ k: 'put', p: `${PO_NODE}/${id}`, v: { ...v.rec, by: email, at: nowIso, req: key }, t: nowIso }, ...mv.moves], 'server · purchase order edit');
      return { ok: true, repeat: false, id };
    }

    // follow-up: its own path; the PO record is not rewritten (unless an old followups[] has to move out of it)
    const fid = 'fu_' + key, kids = await t.get(`${PO_FU_NODE}/${id}`);
    const have = isRec(kids) ? Object.keys(kids) : [];
    if (have.includes(fid)) return { ok: true, repeat: true, id, fid, count: have.length };
    const mv = detach(id, cur, nowIso);
    const total = have.length + mv.moves.filter(m => !have.includes(m.p.split('/').pop()!)).length;
    if (total >= PO_MAX_FOLLOWUPS) throw new Error(`This purchase order already has ${nf(PO_MAX_FOLLOWUPS)} follow-ups.`);
    const changes: Change[] = [{ k: 'put', p: `${PO_FU_NODE}/${id}/${fid}`, v: { date: poDate(x.date), note: s(x.note).slice(0, 300), by: email, at: nowIso }, t: nowIso }, ...mv.moves];
    if (mv.had) changes.push({ k: 'put', p: `${PO_NODE}/${id}`, v: mv.rec, t: nowIso });
    await saveAll(t, changes, 'server · purchase order follow-up');
    return { ok: true, repeat: false, id, fid, count: total + 1 };
  }, email);
}

interface Group { id: string; explicit: boolean; first: number; head: any; lines: any[] }

async function importPos(t: ReturnType<typeof txKit>, email: string, x: Extract<PoInput, { op: 'import' }>, nowIso: string) {
  const errors: { line: number; why: string }[] = [];
  const groups = new Map<string, Group>();
  const fail = (line: number, why: string) => errors.push({ line, why });
  const SAME: [string, string][] = [['supplier', 'supplier'], ['brand', 'brand'], ['mode', 'mode'], ['orderDate', 'order date'], ['eta', 'delivery date'], ['priority', 'priority'], ['status', 'status']];

  for (let i = 0; i < x.rows.length; i++) {
    const v: any = x.rows[i] || {}, line = Number(v.line) || i + 2;
    if (!Object.values(v).some(f => s(f) && f !== v.line)) continue;                 // a blank row is skipped, as on the page
    const id = s(v.id), supplier = s(v.supplier);
    if (id && !idOk(id)) { fail(line, `PO ID "${id.slice(0, 30)}" is not a PO id.`); continue; }
    if (!supplier) { fail(line, 'Put in the supplier.'); continue; }
    if (supplier.length > 200) { fail(line, 'The supplier name is too long.'); continue; }
    const brand = brandOf(v.brand), mode = modeOf(v.mode), priority = prioOf(v.priority), status = statusOf(v.status, 'ordered');
    const od = poDate(v.orderDate), dd = poDate(v.eta);
    if (!brand) { fail(line, `Brand "${s(v.brand)}" — use SP (Ridhi) or CPC.`); continue; }
    if (!mode) { fail(line, `Mode "${s(v.mode)}" — use Air or Sea.`); continue; }
    if (!priority) { fail(line, `Priority "${s(v.priority)}" — use High, Medium or Low.`); continue; }
    if (!status) { fail(line, `Status "${s(v.status)}" — use Draft, Ordered, In transit, Received or Cancelled.`); continue; }
    if (od === null) { fail(line, `Order date "${s(v.orderDate)}" is not a date — write it as DD-MM-YYYY.`); continue; }
    if (dd === null) { fail(line, `Delivery date "${s(v.eta)}" is not a date — write it as DD-MM-YYYY.`); continue; }
    const late = poDateOrderErr([['Order', od], ['Delivery', dd]]);
    if (late) { fail(line, late); continue; }
    if (!s(v.sku)) { fail(line, 'Put in the SKU.'); continue; }
    const l = poLine(v, mode);
    if (l.err) { fail(line, l.err); continue; }
    const head = { supplier, brand, mode, orderDate: od, eta: dd, priority, status };
    const gk = id || [supplier, brand, od, dd, mode, priority, status].join('|');
    let g = groups.get(gk);
    if (!g) { g = { id, explicit: !!id, first: line, head, lines: [] }; groups.set(gk, g); }
    else if (id) {
      const diff = SAME.find(([f]) => (g!.head as any)[f] !== (head as any)[f]);
      if (diff) { fail(line, `This line's ${diff[1]} is not the same as on line ${g.first}, the first line of ${id}.`); continue; }
    }
    if (g.lines.length >= PO_MAX_LINES) { fail(line, `A purchase order holds at most ${PO_MAX_LINES} lines — split it.`); continue; }
    g.lines.push(l.line);
  }
  const fmt = () => `${nf(errors.length)} line(s) need fixing — nothing was saved. ` + errors.slice(0, 20).map(e => `Line ${e.line}: ${e.why}`).join(' ') + (errors.length > 20 ? ` … and ${errors.length - 20} more.` : '');
  if (errors.length) throw new Error(fmt());
  const list = [...groups.values()];
  if (!list.length) throw new Error('No valid rows found.');

  const keyOf = (g: Group) => requestKey(email, 'purchase-orders', x.requestId + '|g|' + g.first);
  for (const g of list) if (!g.id) g.id = 'po_' + keyOf(g);
  for (const id of [...new Set(list.map(g => g.id))].sort()) await t.lock('rp-po:' + id);

  const cur = new Map<string, any>();
  for (const g of list) cur.set(g.id, await t.get(`${PO_NODE}/${g.id}`));
  const g0 = list[0], c0 = cur.get(g0.id);
  if (isRec(c0) && c0.req === keyOf(g0)) return { ok: true, repeat: true, count: list.length };     // the same sheet sent again

  for (const g of list) if (g.explicit && !isRec(cur.get(g.id))) fail(g.first, `PO ID "${g.id}" is not a purchase order we have — leave the PO ID empty for a new one.`);
  if (errors.length) throw new Error(fmt());

  const changes: Change[] = []; let added = 0, updated = 0;
  for (const g of list) {
    const c = cur.get(g.id), rec = { ...g.head, note: isRec(c) ? s(c.note) : '', lines: g.lines, by: email, at: nowIso, req: keyOf(g) };
    if (isRec(c)) {
      // the page kept the follow-ups of a PO it replaced; they sit on their own paths, so only an old followups[] inside the record has to move
      const mv = detach(g.id, c, nowIso); changes.push(...mv.moves); updated++;
    } else added++;
    changes.push({ k: 'put', p: `${PO_NODE}/${g.id}`, v: rec, t: nowIso });
  }
  await saveAll(t, changes, 'server · purchase orders import' + (s(x.fileName) ? ' · ' + s(x.fileName).slice(0, 120) : ''));
  return { ok: true, repeat: false, count: list.length, added, updated, ids: list.map(g => g.id), lines: list.reduce((a, g) => a + g.lines.length, 0) };
}
