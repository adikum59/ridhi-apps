/* ACTION · SHOPIFY ORDER MARKS, SKU NOTES AND AMAZON STOCK, AS KEYED ROWS (9 Dec, Shopify data into the ERP data layer).
 * Today three Firestore documents hold all of it, each saved whole (or by diff) from whichever browser last had it open:
 *   audit/shoporders {m:{orderId:{q, lines, returns, mk, s, note, mcf*, ...}}}   ~0.5 MB, every order's marks     page: shopify-orders.js saveShopMeta
 *   audit/skumeta    {m:{SKU:{loc, hs, gst, rate, amz, pack}}}                    what is true of a product         saveShopSku
 *   stock/{brand}    {m:{sku:qty}}                                                  Amazon units per SKU              saveStockDoc
 * DOCUMENT LAYOUT (ERP data, written through rt_save as the signed-in person):
 *   so_marks/<orderId>        ONE ROW PER ORDER, the same inner shape the page already reads (marks.q[SKU] = units to send, marks.lines[SKU] =
 *                             {q, log, st, adj*...}, marks.returns[id], marks.mk[key] = typed SKU, marks.s / note / by / at). Other writers' boxes
 *                             on the row (mcfId, mcfAt, mcfSpeed, mcfSkus, mcfBrand, mcfStatus, mcfTrk ...) are carried through untouched: this action
 *                             never takes an Amazon mark off.   key = the Shopify order id, as the page keys it (no / . $ # [ ]).
 *   so_skumeta/<SKU>          one row per product (SKU upper case): loc, hs, gst, rate, amz, pack + by / at. A SKU with none of them has no row.
 *   so_stock/<BRAND>/<sku>    one row per SKU and account ('SP' Ridhi, 'CPC'): { qty, at }. The SKU keeps Amazon's own spelling (case-sensitive).
 *   so_stockRuns/<BRAND>      the last whole-report save: { at, by, n, added, changed, removed }.
 * A write changes ONE order's row (or one SKU's row) under a lock on it, so two people cannot overwrite each other: the row is read fresh inside the
 * transaction, the change is applied to it, and every other box on it stays as it is.
 *
 * ONE action, `op`:
 *   qty           the units to SEND for one line of one order (marks.q[SKU]); blank or equal to what was ordered clears it     soSetQty
 *   lineQty       the units AT LOCATION (marks.lines[SKU].q + log), and the shortfall adjustment it raises or clears           soApplyLineQty (bulk: imported-orders-bulk.js)
 *   lineStatus    the line's own status words (st / stAt / stBy)                                                              soApplyLineStatus
 *   orderField    the order's Status (s) and Note (note) boxes                                                                 soSaveOrderField
 *   adj           raise, edit or withdraw the adjustment of a line                                                            saveAdj
 *   typedSku      the SKU typed against a line that has none (marks.mk[key])                                                   bucket-excel.js (two places)
 *   return        open or edit a return / replacement case (marks.returns[id])                                                 returns.js srSave
 *   returnStatus  move a case along: started, on its way, received, closed                                                     srSetStatus
 *   replacement   record that the replacement WAS SENT (see below)                                                             srSendRep, the marks save only
 *   skuMeta       set or clear fields of products, one or many SKUs                                                            soSetSku / saveShopSku / soBulkApply
 *   stock         one account's whole Amazon stock report (refuses an empty one)                                              saveStockDoc
 * A line op may carry `lines: [ ... ]` (up to 200) instead of one line; all of them are saved together or none are.
 *
 * REPLACEMENT: the MCF create call is an Apps Script money call and is NOT made here. The page sends the Amazon order first and calls this ONLY after
 * it succeeded, with what Amazon answered (mcfId, mcfBrand, speed) or the production number (prodNo), or nothing for India. It records the replacement
 * as sent on the case, once: a second call for a case already marked sent changes nothing (and returns repeat:true), so a page that retries after a
 * timeout cannot record it twice. The reference ("<order>-R1") is worked out from the row under the lock; a reference the page already used with Amazon
 * is kept as long as no other case of the order has it.
 *
 * WHAT THE SERVER CANNOT KNOW: the Shopify order itself (its lines, quantities, customer) is fetched live in the browser and is not in the ERP data. The
 * page sends the facts it holds (`order` {no, at, customer, lines:[{lid, sku, name, variant, qty}]}, `ordered`, `item`) and the server checks them for
 * sense and against the row (a unit cannot be on two returns, a case moves forward only). It does not re-fetch Shopify.
 * Rights (the page's own names; the page has no finer check): admin, or the screens 'shop' (Shopify Orders), 'adj' (Adjustments), 'shopify' (Shopify
 * Stock) or 'shopret' (the Shopify returns team), in tabs or replTabs. Never a vendor. Stock and SKU notes use the same gate (the page lets whoever
 * can open the screen save them).
 *
 * Not copied from the page (its bugs): a blank "at location" deleted the WHOLE line record, wiping its status, its count history and a hand-raised
 * adjustment (here only the count and an automatic shortfall adjustment go); withdrawing an adjustment deleted the line when it had no count and no
 * log even if it held a status (here a line with anything left stays); a count typed as text became 0 at location and a text for gst / rate became
 * NaN (here refused in words); an edit of a return that is not there made a new one with the wrong id (here refused: "gone"); changing a case that had
 * already SENT a replacement to a plain return threw the replacement's MCF record away (here refused); a case could be moved backward by a page with an
 * old copy (here a case only moves forward, and a case whose replacement is still to send is not closed); a return's tracking was optional on "on its
 * way" in the save although the dialog asks for it (here asked for, unless the customer keeps the goods); the random id of a new return gave a repeat a
 * second case (here the id comes from the request); the SKU list and the stock list were saved WHOLE, so one stale page wiped everybody else's edits
 * (here one row at a time); an Amazon report with a few rows replaced thousands (here refused when it is under a fifth of what is held, unless
 * allowShrink says it is meant). Not ported: the old 'audit/skuloc' fallback of the first version, the Amazon send of marks (mcf*), Shopify fetch. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey } from './tx-kit.ts';
import { s, uc, spKeySafe, masterOf, type ShopPerms } from './shopify-production.ts';

export const MARKS_NO_RIGHT = 'Saving on Shopify orders needs the Shopify screens. Ask an admin to switch on "Shopify Orders" for your account.';
export const MARKS_MAX_LINES = 200;
export const MARKS_MAX_SKUS = 500;
export const STOCK_MAX_ROWS = 20000;
export const STOCK_BRANDS = ['SP', 'CPC'];
const BRAND_NAME: Record<string, string> = { SP: 'Ridhi', CPC: 'CPC' };

export interface MarksDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<ShopPerms | null>;
  now: () => number;
}
export type MarksOp = 'qty' | 'lineQty' | 'lineStatus' | 'orderField' | 'adj' | 'typedSku' | 'return' | 'returnStatus' | 'replacement' | 'skuMeta' | 'stock';
export interface MarksInput {
  requestId: string; op: MarksOp;
  orderId?: string; sku?: string; value?: unknown; ordered?: number | string;                     // qty / lineQty / lineStatus (one line)
  lines?: { orderId: string; sku: string; value?: unknown; ordered?: number | string; order?: any; item?: any; key?: string }[];   // the same, many
  order?: { no?: string; at?: string; customer?: string; shop?: string; lines?: any[] };           // adj / lineQty / return: the order as the page holds it
  item?: { name?: string; qty?: number | string; img?: string };
  field?: string; text?: string;                                                                    // orderField ('s' or 'note'); skuMeta's single form too
  remove?: boolean; qty?: number | string; reason?: string; send?: string; want?: string; note?: string;   // adj (qty, reason, note) / returnStatus (note)
  id?: string; rec?: any; status?: string; extra?: { trk?: string; carrier?: string };             // return / returnStatus
  ref?: string; mcfId?: string; mcfBrand?: string; speed?: string; prodNo?: string; already?: boolean;   // replacement
  sets?: { sku: string; field: string; value?: unknown }[];                                          // skuMeta (or sku + `field` + value, field = loc | hs | gst | rate | amz | pack)
  brand?: string; map?: Record<string, unknown>; allowShrink?: boolean;                            // stock
}

const OPS: MarksOp[] = ['qty', 'lineQty', 'lineStatus', 'orderField', 'adj', 'typedSku', 'return', 'returnStatus', 'replacement', 'skuMeta', 'stock'];
const SCREEN = 'server · shopify marks ';
const isMap = (v: any): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const hasTab = (p: ShopPerms, t: string) => ([] as string[]).concat(p.tabs || [], p.replTabs || []).includes(t);
/** the page's gate for the Shopify tab and its siblings (access-design.js 'Shopify' group + 'Sales'): admin, or one of those screens. Never a vendor. */
export const mayMark = (p: ShopPerms | null) => !!p && !p.vendor && (p.admin === true || ['shop', 'adj', 'shopify', 'shopret'].some(t => hasTab(p, t)));

export const RET_WHAT = ['return', 'replace', 'both'];
export const RET_WHAT_LABEL: Record<string, string> = { return: 'Return', replace: 'Replacement', both: 'Return + replacement' };
export const RET_STATUS_LABEL: Record<string, string> = { started: 'Return started', transit: 'On its way to the warehouse', received: 'Received at the warehouse', closed: 'Closed' };
export const RET_ORDER = ['started', 'transit', 'received', 'closed'];
export const RET_FROM_LABEL: Record<string, string> = { fba: 'FBA · MCF', india: 'India', prod: 'Production' };
export const SKU_FIELDS = ['loc', 'hs', 'gst', 'rate', 'amz', 'pack'];

const isoOk = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
const safeId = (v: unknown) => { const t = s(v); return !!t && t.length <= 120 && spKeySafe(t); };

export function checkMarks(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!OPS.includes(x.op)) return 'Say what to do: ' + OPS.join(', ') + '.';
  const op: MarksOp = x.op;
  if (op === 'stock') return '';
  if (op === 'skuMeta') {
    const sets = Array.isArray(x.sets) ? x.sets : x.sku != null ? [x] : [];
    if (!sets.length) return 'Nothing to save.';
    if (sets.length > MARKS_MAX_SKUS) return `Save at most ${MARKS_MAX_SKUS} SKU boxes at a time.`;
    return '';
  }
  if (['qty', 'lineQty', 'lineStatus', 'typedSku'].includes(op) && Array.isArray(x.lines)) {
    if (!x.lines.length) return 'Nothing to save.';
    if (x.lines.length > MARKS_MAX_LINES) return `Save at most ${MARKS_MAX_LINES} lines at a time.`;
    if (!x.lines.every((l: any) => l && typeof l === 'object' && safeId(l.orderId))) return 'A line on the list has no order.';
    return '';
  }
  if (!safeId(x.orderId)) return 'Which order? (the Shopify order id, without / . $ # [ ])';
  if (['qty', 'lineQty', 'lineStatus', 'adj'].includes(op) && (!uc(x.sku) || s(x.sku).length > 120)) return 'Which line? (the SKU)';
  if (['returnStatus', 'replacement'].includes(op) && !safeId(x.id)) return 'Which case?';
  return '';
}

/* ---------- small helpers ---------- */
/** the marks with every empty box taken out, at every depth (page: soMetaWithoutBlanks) */
export function clean(v: any): any {
  if (!isMap(v)) return v;
  const out: any = {};
  for (const k of Object.keys(v)) if (v[k] !== null && v[k] !== undefined) out[k] = clean(v[k]);
  return out;
}
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v ?? {}));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const arr = (v: any): any[] => (Array.isArray(v) ? v : isMap(v) ? Object.values(v) : []).filter(Boolean);
const wholeNo = (v: unknown): number => (/^-?\d+$/.test(s(v)) ? parseInt(s(v), 10) : NaN);
const cut = (v: unknown, n: number) => s(v).slice(0, n);
const emptyMap = (v: any) => isMap(v) && !Object.keys(v).length;

interface Ctx { t: ReturnType<typeof txKit>; email: string; nowIso: string; today: string; stamp: string; rk: string }
interface RowRef { id: string; was: any; row: any }

/** Lock these orders (in a fixed order, so two requests cannot wait on each other) and read their rows fresh. */
async function openRows(c: Ctx, ids: string[]): Promise<Map<string, RowRef>> {
  const out = new Map<string, RowRef>();
  for (const id of [...new Set(ids)].sort()) {
    await c.t.lock('so-marks:' + id);
    const v = await c.t.get('so_marks/' + id);
    const was = clean(isMap(v) ? v : {});
    out.set(id, { id, was, row: copy(was) });
  }
  return out;
}
/** empty maps off a row, so an order with nothing left holds no row */
function tidy(row: any): any {
  for (const k of ['q', 'lines', 'returns', 'mk']) if (emptyMap(row[k])) delete row[k];
  if (isMap(row.lines)) for (const k of Object.keys(row.lines)) if (emptyMap(row.lines[k])) delete row.lines[k];
  if (emptyMap(row.lines)) delete row.lines;
  return clean(row);
}
async function flush(c: Ctx, rows: Map<string, RowRef>, what: string): Promise<number> {
  const changes: object[] = [];
  for (const r of rows.values()) {
    const next = tidy(r.row);
    if (same(r.was, next)) continue;
    changes.push({ k: 'put', p: 'so_marks/' + r.id, v: Object.keys(next).length ? next : null, t: c.nowIso });
  }
  await c.t.save(changes, SCREEN + what);
  return changes.length;
}
/** a SKU used as a PATH (so_skumeta/<SKU>, so_stock/<brand>/<sku>): the database's key rule */
const SKU_KEY_OK = (sku: string) => !!sku && sku.length <= 120 && spKeySafe(sku);
/** a SKU used as a box INSIDE an order's row (marks.q / marks.lines): any text but control characters */
const INNER_OK = (sku: string) => !!sku && sku.length <= 120 && !/[\u0000-\u001f]/.test(sku);
/** the adjustment id: derived, so the same line always gives the same one (page: soAdjId) */
const adjId = (no: unknown, sku: string) => 'ADJ-' + s(no).replace(/[^A-Za-z0-9]+/g, '').toUpperCase() + '-' + sku.replace(/[^A-Za-z0-9]+/g, '').toUpperCase();

function lineOfRow(row: any, sku: string): any {
  if (!isMap(row.lines)) row.lines = {};
  if (!isMap(row.lines[sku])) row.lines[sku] = {};
  return row.lines[sku];
}
/** copy onto the adjustment what it needs to stand on its own (page: soAdjSnapshot; the bin comes from the SKU's own row, not the browser) */
function snapshot(ln: any, orderId: string, order: any, item: any, loc: string) {
  if (isMap(order)) {
    ln.adjOrder = cut(order.no, 60); ln.adjOrderDate = cut(order.at, 40); ln.adjCustomer = cut(order.customer, 120); ln.adjOrderId = orderId;
  }
  if (isMap(item)) {
    ln.adjName = cut(item.name, 200);
    const q = wholeNo(item.qty); if (q >= 0) ln.adjOrdered = q;
    if (!ln.adjImg && s(item.img)) ln.adjImg = cut(item.img, 500);
  }
  if (ln.q == null) delete ln.adjStaged; else ln.adjStaged = ln.q;
  if (loc) ln.adjLoc = loc; else delete ln.adjLoc;
  if (!ln.adjState) ln.adjState = 'raised';
}
const dropAdj = (ln: any) => { for (const k of Object.keys(ln)) if (k.indexOf('adj') === 0) delete ln[k]; };
async function locOf(c: Ctx, sku: string): Promise<string> { const r = await c.t.get('so_skumeta/' + sku); return isMap(r) ? s(r.loc) : ''; }

/* ======================================================================== */
export async function shopifyMarks(email: string, x: MarksInput, d: MarksDeps): Promise<any> {
  const bad = checkMarks(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!mayMark(p)) throw new Error(MARKS_NO_RIGHT);
  const nowMs = d.now(), nowIso = new Date(nowMs).toISOString(), ist = new Date(nowMs + 330 * 60000).toISOString();
  const rk = requestKey(email, 'shopify-marks', x.requestId);

  return d.tx(async sql => {
    const c: Ctx = { t: txKit(sql), email, nowIso, today: ist.slice(0, 10), stamp: ist.slice(0, 16).replace('T', ' '), rk };
    switch (x.op) {
      case 'qty': case 'lineQty': case 'lineStatus': case 'typedSku': return lineOps(c, x);
      case 'orderField': return orderField(c, x);
      case 'adj': return adjOp(c, x);
      case 'return': return returnOp(c, x);
      case 'returnStatus': return returnStatusOp(c, x);
      case 'replacement': return replacementOp(c, x);
      case 'skuMeta': return skuMetaOp(c, x);
      default: return stockOp(c, x);
    }
  }, email);
}

/* ============ qty · lineQty · lineStatus · typedSku (one line, or a list) ============ */
async function lineOps(c: Ctx, x: MarksInput): Promise<any> {
  const list = Array.isArray(x.lines) ? x.lines : [{ orderId: x.orderId!, sku: x.sku!, value: x.value, ordered: x.ordered, order: x.order, item: x.item, key: (x as any).key }];
  const prep = list.map(l => ({ id: s(l.orderId), sku: uc(l.sku), l }));
  for (const e of prep) {
    if (x.op !== 'typedSku' && !INNER_OK(e.sku)) throw new Error(`${e.sku || '(no SKU)'} on order ${e.id}: that SKU cannot be used as a key.`);
  }
  const rows = await openRows(c, prep.map(e => e.id));
  for (const e of prep) {
    const { row } = rows.get(e.id)!, l = e.l, tag = `${e.sku || s(l.key)} on order ${e.id}`;
    if (x.op === 'qty') {
      /* the units to send: only a typed figure is stored; blank or the ordered quantity is no override (page: soSetQty) */
      const ordered = wholeNo(l.ordered);
      const blank = l.value === '' || l.value == null;
      const n = blank ? 0 : Number(l.value);
      if (!blank && (!isFinite(n) || n < 0 || n > 1_000_000)) throw new Error(`${tag}: "${s(l.value)}" is not a number of units.`);
      const map: any = isMap(row.q) ? row.q : (row.q = {});
      if (blank || (ordered >= 0 && Math.round(n) === ordered)) delete map[e.sku]; else map[e.sku] = Math.round(n);
    } else if (x.op === 'lineQty') {
      const ordered = wholeNo(l.ordered);
      if (!(ordered >= 0) || ordered > 1_000_000) throw new Error(`${tag}: how many were ordered? (the page has to send it)`);
      const loc = await locOf(c, e.sku);
      const ln = lineOfRow(row, e.sku);
      if (l.value === '' || l.value == null) {
        /* blank clears the count and an automatic shortfall adjustment; the status, the history and a hand-raised adjustment stay */
        delete ln.q;
        if (!ln.adjManual) dropAdj(ln);
      } else {
        const raw = Number(l.value);
        if (s(l.value) === '' || !isFinite(raw) || raw < 0) throw new Error(`${tag}: "${s(l.value)}" is not a number of units.`);
        const q = Math.max(0, Math.min(ordered, Math.round(raw)));
        if (ln.q === q || arr(ln.log).some(z => z.rk === c.rk + ':' + e.id + ':' + e.sku)) continue;   // the same figure again, or this very request: nothing to write
        ln.q = q;
        ln.log = arr(ln.log).concat([{ q, at: c.stamp, by: c.email, rk: c.rk + ':' + e.id + ':' + e.sku }]).slice(-40);
        const short = Math.max(0, ordered - q);
        if (!ln.adjManual) {
          if (short) {
            ln.adj = adjId(isMap(l.order) && l.order.no ? l.order.no : e.id, e.sku);
            ln.adjQty = short; ln.adjReason = ln.adjReason || 'Short';
            snapshot(ln, e.id, l.order, l.item, loc);
            if (!ln.adjAt) ln.adjAt = c.stamp;                      // the day the shortfall was FIRST recorded stays
          } else dropAdj(ln);
        }
      }
    } else if (x.op === 'lineStatus') {
      const txt = cut(l.value, 40);
      const ln = lineOfRow(row, e.sku);
      if (txt) { ln.st = txt; ln.stAt = c.stamp; ln.stBy = c.email; } else { delete ln.st; delete ln.stAt; delete ln.stBy; }
    } else {
      /* typedSku: the code written against a line that has none; '' takes it off. Only a SKU the Master Database or Custom SKUs knows. */
      const key = s(l.key);
      if (!/^[A-Za-z0-9_]{1,90}$/.test(key)) throw new Error(`Order ${e.id}: that line has no usable key.`);
      const sku = uc(l.value).replace(/\s+/g, '');
      const mk: any = isMap(row.mk) ? row.mk : (row.mk = {});
      if (!sku) delete mk[key];
      else {
        if (!SKU_KEY_OK(sku)) throw new Error(`${sku} on order ${e.id} cannot be used as a SKU.`);
        if (!Object.keys(await masterOf(c.t, sku)).length) throw new Error(`${sku} (order ${e.id}) is not in the Master Database or the Custom SKUs list — correct or clear it. Nothing was saved.`);
        mk[key] = sku;
      }
    }
  }
  const n = await flush(c, rows, x.op);
  return { ok: true, repeat: n === 0, op: x.op, orders: n };
}

/* ============ orderField (Status, Note) ============ */
async function orderField(c: Ctx, x: MarksInput): Promise<any> {
  if (x.field !== 's' && x.field !== 'note') throw new Error('Only the Status and the Note of an order are saved here.');
  const txt = s(x.text);
  if (txt.length > (x.field === 's' ? 60 : 1000)) throw new Error(x.field === 's' ? 'That status is too long.' : 'That note is too long.');
  const rows = await openRows(c, [s(x.orderId)]);
  const r = rows.get(s(x.orderId))!;
  if (txt) r.row[x.field] = txt; else delete r.row[x.field];
  if (!same(clean(r.was), tidy(copy(r.row)))) { r.row.by = c.email; r.row.at = c.stamp; }
  const n = await flush(c, rows, 'order field');
  return { ok: true, repeat: n === 0 };
}

/* ============ adj ============ */
async function adjOp(c: Ctx, x: MarksInput): Promise<any> {
  const id = s(x.orderId), sku = uc(x.sku);
  if (!INNER_OK(sku)) throw new Error('That SKU cannot be used as a key.');
  const rows = await openRows(c, [id]);
  const { row } = rows.get(id)!;
  const ln = lineOfRow(row, sku);
  if (x.remove === true) dropAdj(ln);                                // every adj* box, adjManual too
  else {
    const ordered = wholeNo(isMap(x.item) ? x.item.qty : undefined);
    const qraw = s(x.qty) === '' ? 1 : Number(x.qty);
    if (!isFinite(qraw) || qraw > 1_000_000) throw new Error(`"${s(x.qty)}" is not a quantity.`);
    const q = Math.max(1, Math.round(qraw));
    if (ordered >= 1 && q > ordered) throw new Error(`${q} to adjust, but only ${ordered} were ordered on this line.`);
    if (s(x.reason).length > 40 || s(x.send).length > 80 || s(x.want).length > 80 || s(x.note).length > 500) throw new Error('A box is too long.');
    ln.adj = ln.adj || adjId(isMap(x.order) && x.order.no ? x.order.no : id, sku);
    ln.adjQty = q; ln.adjReason = cut(x.reason, 40); ln.adjSend = s(x.send); ln.adjWant = s(x.want); ln.adjNote = s(x.note);
    if (!ln.adjAt) { ln.adjAt = c.stamp; ln.adjBy = c.email; }
    snapshot(ln, id, x.order, x.item, await locOf(c, sku));
    ln.adjManual = 1;                                               // raised by hand: the count box must stop managing it
  }
  const n = await flush(c, rows, x.remove === true ? 'adjustment withdrawn' : 'adjustment');
  return { ok: true, repeat: n === 0, adj: s(row.lines && row.lines[sku] && row.lines[sku].adj) };
}

/* ============ return (open or edit a case) ============ */
async function returnOp(c: Ctx, x: MarksInput): Promise<any> {
  const id = s(x.orderId), rec = x.rec, ord = x.order;
  if (!isMap(rec)) throw new Error('Nothing was sent for the case.');
  if (!isMap(ord) || !Array.isArray(ord.lines) || !ord.lines.length || ord.lines.length > 100) throw new Error('Pick an order that is loaded on this screen.');
  const lines = ord.lines.filter(isMap).map((l: any) => ({ lid: s(l.lid), sku: cut(l.sku, 120), name: cut(l.name, 200), variant: cut(l.variant, 120), qty: Math.max(0, wholeNo(l.qty) || 0) }));
  const what = s(rec.what) || 'return', status = s(rec.status) || 'started';
  if (!RET_WHAT.includes(what)) throw new Error('Say whether it is a return, a replacement or both.');
  if (!RET_ORDER.includes(status)) throw new Error('Not a stage.');
  const date = s(rec.date) || c.today;
  if (!isoOk(date)) throw new Error(`"${date}" is not a date (write it as 2026-12-09).`);
  const trk = cut(rec.trk, 100), carrier = cut(rec.carrier, 40), reason = cut(rec.reason, 100), note = cut(rec.note, 500);
  if (s(rec.trk).length > 100 || s(rec.note).length > 500) throw new Error('A box is too long.');
  if (status === 'transit' && what !== 'replace' && !trk) throw new Error('"On its way" means a parcel with a number — put in the return tracking number.');

  const rows = await openRows(c, [id]);
  const { row } = rows.get(id)!;
  const returns: any = isMap(row.returns) ? row.returns : (row.returns = {});
  const editing = s(x.id) !== '';
  const rid = editing ? s(x.id) : 'ret_' + c.rk;
  const prev: any = isMap(returns[rid]) ? returns[rid] : null;
  if (editing && !prev) throw new Error('That return is gone — press Refresh.');
  if (!editing && prev) return { ok: true, repeat: true, id: rid };                               // this very request already opened it
  if (prev && arr(prev.log).some(e => e.rk === c.rk)) return { ok: true, repeat: true, id: rid };

  /* items: whole units only, each line once, and no unit on two cases (the cap is what the order held less what the other cases took) */
  const seen = new Set<string>(), items: any[] = [];
  for (const it of arr(rec.items)) {
    const lid = s(it.lid), q = wholeNo(it.qty);
    if (!(q > 0)) continue;
    if (seen.has(lid)) throw new Error('A line is on the case twice — put its units together.');
    seen.add(lid);
    const l = lines.find((z: any) => z.lid === lid);
    if (!l) throw new Error('That line is not on the order.');
    let back = 0;
    for (const [oid, r] of Object.entries<any>(returns)) {
      if (oid === rid || !isMap(r)) continue;
      for (const o of arr(r.items)) if (s(o.lid) === lid) back += parseInt(o.qty, 10) || 0;
    }
    const room = Math.max(0, l.qty - back);
    if (q > room) throw new Error(`${l.sku || l.name}: only ${room} of ${l.qty} can still go on a case${back ? ' — ' + back + ' already on one' : ''}.`);
    items.push({ lid, qty: q, sku: l.sku, name: l.name, variant: l.variant });
  }
  if (!items.length) throw new Error('Tick at least one line and say how many.');

  /* the replacement leg: once it has gone it is not edited from the form */
  let rep: any = null;
  if (what !== 'return') {
    const from = s(rec.from);
    if (from && !RET_FROM_LABEL[from]) throw new Error('A replacement ships from FBA, India or Production.');
    rep = prev && prev.rep && prev.rep.st === 'sent' ? prev.rep : { st: 'todo', from: from || (prev && prev.rep && prev.rep.from) || s(rec.defaultFrom) || 'prod' };
    if (!RET_FROM_LABEL[rep.from]) rep.from = 'prod';
  } else if (prev && prev.rep && prev.rep.st === 'sent') {
    throw new Error('A replacement has already been sent on this case, so it cannot be turned into a plain return.');
  }
  const out: any = { ...(prev || {}),
    orderNo: cut(ord.no, 60), shop: cut(ord.shop, 40), customer: cut(ord.customer, 120), orderAt: cut(ord.at, 40),
    items, what, trk, carrier, reason, note, status, date,
    at: (prev && prev.at) || c.nowIso, by: (prev && prev.by) || c.email, updAt: c.nowIso, updBy: c.email,
    log: arr(prev && prev.log).concat([{ at: c.nowIso, by: c.email, rk: c.rk, what: (editing ? 'edited' : 'opened') + ' · ' + RET_WHAT_LABEL[what]
      + (what === 'replace' ? '' : ' · ' + RET_STATUS_LABEL[status]) + (rep && rep.st === 'todo' ? ' · replacement from ' + RET_FROM_LABEL[rep.from] : '') }]).slice(-60) };
  if (rep) out.rep = rep; else delete out.rep;
  returns[rid] = out;
  await flush(c, rows, editing ? 'return edited' : 'return opened');
  return { ok: true, repeat: false, id: rid, status, what };
}

/* ============ returnStatus ============ */
async function returnStatusOp(c: Ctx, x: MarksInput): Promise<any> {
  const id = s(x.orderId), cid = s(x.id), status = s(x.status);
  if (!RET_ORDER.includes(status)) throw new Error('Not a stage.');
  const extra = isMap(x.extra) ? x.extra : {}, note = cut(x.note, 300);
  if (s(x.note).length > 300 || s(extra.trk).length > 100) throw new Error('A box is too long.');
  const rows = await openRows(c, [id]);
  const { row } = rows.get(id)!;
  const r: any = isMap(row.returns) ? row.returns[cid] : null;
  if (!isMap(r)) throw new Error('That return is gone — press Refresh.');
  if (arr(r.log).some(e => e.rk === c.rk)) return { ok: true, repeat: true, status: r.status };
  const cur = RET_ORDER.includes(s(r.status)) ? s(r.status) : 'started';
  if (cur === status) return { ok: true, repeat: true, status };                                   // already there: nothing moves
  if (RET_ORDER.indexOf(status) < RET_ORDER.indexOf(cur)) throw new Error(`This case is already "${RET_STATUS_LABEL[cur]}" — a case only moves forward. Press Refresh.`);
  if (status === 'closed' && r.rep && r.rep.st === 'todo') throw new Error('The replacement has not been sent yet — send it, then close the case.');
  const trk = s(extra.trk) || s(r.trk);
  if (status === 'transit' && (r.what || 'return') !== 'replace' && !trk) throw new Error('"On its way" means a parcel with a number — put in the return tracking number.');
  const next: any = { ...r, ...(s(extra.trk) ? { trk: s(extra.trk) } : {}), ...(s(extra.carrier) ? { carrier: cut(extra.carrier, 40) } : {}),
    status, updAt: c.nowIso, updBy: c.email,
    log: arr(r.log).concat([{ at: c.nowIso, by: c.email, rk: c.rk, what: RET_STATUS_LABEL[status] + (note ? ' — ' + note : '') }]).slice(-60) };
  if (status === 'received') next.receivedAt = r.receivedAt || c.today;
  if (status === 'closed') next.closedAt = c.today;
  if (note) next.note = [r.note, note].filter(Boolean).join(' · ').slice(0, 1000);
  row.returns[cid] = next;
  await flush(c, rows, 'return status');
  return { ok: true, repeat: false, status };
}

/* ============ replacement (recorded AFTER the page's own send succeeded) ============ */
async function replacementOp(c: Ctx, x: MarksInput): Promise<any> {
  const id = s(x.orderId), cid = s(x.id);
  const rows = await openRows(c, [id]);
  const { row } = rows.get(id)!;
  const returns: any = isMap(row.returns) ? row.returns : {};
  const r: any = returns[cid];
  if (!isMap(r) || !isMap(r.rep)) throw new Error('That case has no replacement.');
  if (r.rep.st === 'sent') return { ok: true, repeat: true, ref: s(r.rep.ref) };                  // already recorded: the first record stands
  const from = s(r.rep.from);
  if (!RET_FROM_LABEL[from]) throw new Error('That replacement has no place to ship from.');
  const used = Object.values<any>(returns).filter(z => isMap(z) && isMap(z.rep) && s(z.rep.ref));
  const clash = (ref: string) => used.some(z => s(z.rep.ref) === ref && z !== r);
  let ref = s(r.rep.ref);
  if (!ref) {
    const want = s(x.ref);
    if (want) {
      if (!/^[A-Za-z0-9#_.-]{1,60}-R\d{1,3}$/.test(want)) throw new Error('That replacement reference is not one this app makes ("<order>-R1").');
      if (clash(want)) throw new Error(`${want} already belongs to another case of this order — tell an admin; the replacement was NOT recorded.`);
      ref = want;
    } else ref = s(r.orderNo || id).replace(/^#/, '') + '-R' + (used.length + 1);
  }
  const rep: any = { ...r.rep, st: 'sent', ref, sentAt: c.nowIso, sentBy: c.email };
  let said: string;
  if (from === 'fba') {
    const mcfId = s(x.mcfId), brand = uc(x.mcfBrand);
    if (!mcfId || mcfId.length > 80) throw new Error('Amazon\'s order id (mcfId) is needed to record an FBA replacement.');
    if (!STOCK_BRANDS.includes(brand)) throw new Error('Which Amazon account sent it? (SP or CPC)');
    Object.assign(rep, { mcfId, mcfBrand: brand, speed: cut(x.speed, 20) || 'Standard' });
    said = (x.already === true ? 'already with Amazon as ' : 'sent to Amazon as ') + mcfId;
  } else if (from === 'prod') {
    const prodNo = uc(x.prodNo);
    if (!/^SHP-[A-Z0-9][A-Z0-9-]{0,78}$/.test(prodNo)) throw new Error('The production number the replacement was opened under is needed (SHP-…).');
    rep.prodNo = prodNo; said = 'opened in production as ' + prodNo;
  } else said = 'to be packed from India';
  row.returns[cid] = { ...r, rep, updAt: c.nowIso, updBy: c.email,
    log: arr(r.log).concat([{ at: c.nowIso, by: c.email, rk: c.rk, what: 'Replacement ' + ref + ' ' + said }]).slice(-60) };
  await flush(c, rows, 'replacement');
  return { ok: true, repeat: false, ref, said };
}

/* ============ skuMeta ============ */
/** One box of a SKU's record: '' / null clears it; anything else is checked and stored in its own form. */
export function skuField(field: string, v: unknown, sku: string): { clear: true } | { value: string | number } {
  if (!SKU_FIELDS.includes(field)) throw new Error(`${sku}: "${field}" is not a box a SKU holds (${SKU_FIELDS.join(', ')}).`);
  const t = s(v);
  if (t === '') return { clear: true };
  if (field === 'loc') { const l = t.toUpperCase(); if (!/^[A-Z0-9][A-Z0-9 .-]{0,11}$/.test(l)) throw new Error(`${sku}: "${t}" is not a bin (up to 12 letters, digits, space, dot or dash).`); return { value: l }; }
  if (field === 'hs') { const h = t.replace(/\D/g, ''); if (!h || h.length > 8) throw new Error(`${sku}: the HS code is up to 8 digits — "${t}" is not one.`); return { value: h }; }
  if (field === 'amz') { if (t.length > 80 || /[\u0000-\u001f]/.test(t)) throw new Error(`${sku}: that Amazon SKU is not usable.`); return t === sku ? { clear: true } : { value: t }; }
  const n = Number(t);
  if (!isFinite(n)) throw new Error(`${sku}: "${t}" is not a number.`);
  if (field === 'gst') { if (n < 0 || n > 28) throw new Error(`${sku}: GST is between 0 and 28 per cent.`); return { value: n }; }
  if (field === 'rate') { if (n < 0 || n > 10_000_000) throw new Error(`${sku}: the rate per unit is not sensible.`); return { value: n }; }
  const pk = Math.round(n); if (pk < 1 || pk > 1000) throw new Error(`${sku}: the pack size is a whole number from 1 to 1000.`); return { value: pk };
}
async function skuMetaOp(c: Ctx, x: MarksInput): Promise<any> {
  const sets = (Array.isArray(x.sets) ? x.sets : [{ sku: x.sku!, field: (x as any).field, value: x.value }]).map(z => ({ sku: uc(z && z.sku), field: s(z && z.field), value: z && z.value }));
  const seen = new Set<string>(), todo: { sku: string; field: string; r: ReturnType<typeof skuField> }[] = [];
  for (const z of sets) {
    if (!SKU_KEY_OK(z.sku)) throw new Error(`${z.sku || '(no SKU)'} cannot be used as a SKU.`);
    if (seen.has(z.sku + '|' + z.field)) throw new Error(`${z.sku}: "${z.field}" is on the list twice.`);
    seen.add(z.sku + '|' + z.field);
    todo.push({ ...z, r: skuField(z.field, z.value, z.sku) });
  }
  const rows = new Map<string, { was: any; row: any }>();
  for (const sku of [...new Set(todo.map(z => z.sku))].sort()) {
    await c.t.lock('so-sku:' + sku);
    const v = await c.t.get('so_skumeta/' + sku), was = clean(isMap(v) ? v : {});
    rows.set(sku, { was, row: copy(was) });
  }
  for (const z of todo) { const row = rows.get(z.sku)!.row; if ('clear' in z.r) delete row[z.field]; else row[z.field] = z.r.value; }
  const changes: object[] = [];
  for (const [sku, r] of rows) {
    const data = (o: any) => SKU_FIELDS.filter(k => o[k] !== undefined).map(k => [k, o[k]]);
    if (same(data(r.was), data(r.row))) continue;
    const empty = !data(r.row).length;
    const { by: _b, at: _a, ...rest } = r.row;
    changes.push({ k: 'put', p: 'so_skumeta/' + sku, v: empty ? null : { ...rest, by: c.email, at: c.nowIso }, t: c.nowIso });
  }
  await c.t.save(changes, SCREEN + 'sku notes');
  return { ok: true, repeat: changes.length === 0, skus: changes.length };
}

/* ============ stock (one account's whole report) ============ */
async function stockOp(c: Ctx, x: MarksInput): Promise<any> {
  const brand = uc(x.brand);
  if (!STOCK_BRANDS.includes(brand)) throw new Error('Which Amazon account? (SP or CPC)');
  const entries = isMap(x.map) ? Object.entries(x.map) : [];
  const name = BRAND_NAME[brand] || brand;
  if (!entries.length)
    throw new Error(`Amazon's stock report for ${name} came back with no rows, so nothing was saved — the quantities you already had are untouched. Amazon is usually still building the report; try again in a few minutes.`);
  if (entries.length > STOCK_MAX_ROWS) throw new Error(`That report has ${entries.length} rows — more than ${STOCK_MAX_ROWS}. Nothing was saved.`);
  const next = new Map<string, number>(), skipped: string[] = [];
  for (const [k, v] of entries) {
    const sku = s(k), n = Number(v);
    if (!SKU_KEY_OK(sku)) { skipped.push(sku.slice(0, 60)); continue; }   // a code the database cannot use as a key is named, not allowed to stop the report
    if (s(v) === '' || !isFinite(n) || n < 0 || n > 10_000_000 || Math.round(n) !== n) throw new Error(`${sku}: "${s(v)}" is not a number of units. Nothing was saved.`);
    next.set(sku, n);
  }
  if (!next.size) throw new Error(`Not one SKU in Amazon's report for ${name} can be saved (${skipped.slice(0, 3).join(', ')}). Nothing was saved.`);
  await c.t.lock('so-stock:' + brand);
  const raw = await c.t.get('so_stock/' + brand), have: Record<string, any> = isMap(raw) ? raw : {};
  const haveN = Object.keys(have).length;
  if (haveN >= 50 && next.size * 5 < haveN && x.allowShrink !== true)
    throw new Error(`The new report has ${next.size} SKU(s) and ${haveN} are held for ${name}. That looks like a broken report, so nothing was saved. If it is right, send it again with allowShrink.`);
  const changes: object[] = [];
  let added = 0, changed = 0, removed = 0;
  for (const [sku, n] of next) {
    const cur = have[sku];
    if (!cur) added++; else if (Number(isMap(cur) ? cur.qty : cur) !== n) changed++; else continue;
    changes.push({ k: 'put', p: `so_stock/${brand}/${sku}`, v: { qty: n, at: c.nowIso }, t: c.nowIso });
  }
  for (const sku of Object.keys(have)) if (!next.has(sku)) { removed++; changes.push({ k: 'put', p: `so_stock/${brand}/${sku}`, v: null, t: c.nowIso }); }
  if (!changes.length) return { ok: true, repeat: true, n: next.size, added: 0, changed: 0, removed: 0, skipped: skipped.slice(0, 20) };
  changes.push({ k: 'put', p: 'so_stockRuns/' + brand, v: { at: c.nowIso, by: c.email, n: next.size, added, changed, removed }, t: c.nowIso });
  for (let i = 0; i < changes.length; i += 200) await c.t.save(changes.slice(i, i + 200), SCREEN + 'stock');
  return { ok: true, repeat: false, n: next.size, added, changed, removed, skipped: skipped.slice(0, 20) };
}
