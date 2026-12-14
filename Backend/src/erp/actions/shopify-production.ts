/* ACTION · SHOPIFY PRODUCTION LINE, THE pt_shopProd SAVES (9 Dec, orders phase). ONE action, six ops:
 *   progress  a quilt line's own counters (cut / issued / received / pressed + remarks)            page: order-console.js spSave
 *   assign    give lines to a printer, or take them off (and the printer's own copy of the line)     order-console.js spAssign + spMirror
 *   printed   what a printer has printed on a line                                                   order-console.js spPrint
 *   handover  a line to the shipping team, or back (a short close needs an admin and a reason)        production-to-shipping.js spHandover
 *   accept    the shipping team takes pieces from production, a receipt at a time                     production-to-shipping.js shpReceiveWrite
 *   quilt     a quilt line to the quilt team, or back                                                 shopify/bulk-entry.js spQuiltHand
 * Register pt_shopProd/<ORDER>__<SKU>. Today the page checks and writes by itself (ptPut / ptPatch); here, as the signed-in person, in ONE
 * transaction each, under a lock on the line, every record read fresh. The order book (pt_orderBook) says which lines exist and how many
 * PIECES each owes; Base Data (pt_baseData + pt_baseDone), the press register and QC (pt_qcChecks) give what came back and passed.
 * Rights (the page's own names): "Can edit production entries" (prodEdit) or admin for progress, handover and quilt; "Can assign printers on
 * Shopify orders" (shopAssign) for an SHP- line and "Can assign printers on the order book" (b2bAssign) for any other, or admin; accept: admin,
 * prodEdit, or the 'shopify' / 'shpacc' screens (the shipping team); printed: the printer the line was given to, or admin. A vendor does
 * ONLY the printing step, and only on a line given to them.
 *
 * Not copied from the page (its bugs): pieces typed with a decimal were stored (2.5 cut) — whole pieces only here; a hand-over pressed twice
 * moved handedAt/handedBy to the second press (here the second press changes nothing); a hand-over of a line that is no longer on the order
 * book fell back to the record's own counters (here refused); a receipt could be accepted for a line already handed over by the Completed
 * button (it has no handedQty, so the whole quantity looked owed again) — refused; an unknown line in a receipt was skipped in silence (named
 * and the whole receipt refused); a printer could be given a line that is not on the order book (so their copy showed 0 pieces) — refused;
 * saving the same figures again rewrote the time and the name (now it writes nothing).
 * Not ported: the printer's WhatsApp, the look-alike fill of an unknown SKU's article (the master, then the Custom SKUs list, is read),
 * and the PPC flow switch (FLOW_ON is a browser flag): `flowOwns` is a dep — without it the "planned in PPC" refusal is not made. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf } from './tx-kit.ts';
import { PT_NO_EDIT } from './job-work-correction.ts';

export const SP_NO_ASSIGN = 'Giving a line to a printer needs permission. Ask an admin to switch on "Can assign printers on Shopify orders" for your account.';
export const BK_NO_ASSIGN = 'Giving a line to a printer needs permission. Ask an admin to switch on "Can assign printers on the order book" for your account.';
export const SP_NO_ACCEPT = 'Taking goods from production needs the Shopify tab.';
export const SP_MAX_LINES = 200;
export const SP_MAX_ITEMS = 100;

export interface ShopPerms { admin?: boolean; vendor?: boolean; prodEdit?: boolean; shopAssign?: boolean; b2bAssign?: boolean; tabs?: string[]; replTabs?: string[] }
export interface ShopDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<ShopPerms | null>;
  now: () => number;
  /** flowOwnsOrder: true when PPC's Production flow plans the printer of this order (then it is not given here). Optional. */
  flowOwns?: (sql: Sql, orderNo: string) => Promise<boolean>;
}
export interface ShopInput {
  requestId: string; op: 'progress' | 'assign' | 'printed' | 'handover' | 'accept' | 'quilt';
  orderNo?: string; sku?: string;
  cut?: number | string; issued?: number | string; received?: number | string; pressed?: number | string; remarks?: string;   // progress
  printer?: string; lines?: { orderNo: string; sku: string }[];                                                                  // assign (printer '' = take off)
  printed?: number | string;                                                                                                     // printed
  on?: boolean; shortWhy?: string;                                                                                               // handover / quilt
  items?: { orderNo: string; sku: string; qty: number | string }[];                                                              // accept
}
export type Tx = ReturnType<typeof txKit>;

export const s = (v: unknown) => String(v == null ? '' : v).trim();
export const uc = (v: unknown) => s(v).toUpperCase();
export const nf = (n: number) => Number(n).toLocaleString('en-IN');
export const spNum = (v: unknown) => { const n = parseFloat(String(v)); return isFinite(n) && n > 0 ? n : 0; };
export const spKey = (orderNo: unknown, sku: unknown) => uc(orderNo) + '__' + uc(sku);
export const spKeySafe = (k: string) => !!k && !/[.$#[\]/]/.test(k);
export const entriesOf = (v: any): any[] => valuesOf(v).filter(r => r && typeof r === 'object');
const arr = (v: any): any[] => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : []).filter(Boolean);
const hasTab = (p: ShopPerms, t: string) => ([] as string[]).concat(p.tabs || [], p.replTabs || []).includes(t);

/** the page's ptCanEdit */
export const mayEdit = (p: ShopPerms | null) => !!p && !p.vendor && (p.admin === true || p.prodEdit === true);
/** the page's shpCanReceive: whoever works the Shopify tab, anybody who records production, an admin */
export const mayAccept = (p: ShopPerms | null) => !!p && !p.vendor && (p.admin === true || p.prodEdit === true || hasTab(p, 'shopify') || hasTab(p, 'shpacc'));
const isShopNo = (no: unknown) => uc(no).indexOf('SHP-') === 0;
const isMto = (no: unknown) => /^(SHP|ONL)-/.test(uc(no));
const isShopRow = (r: any) => !!r && (s(r.src) === 'SHP' || isShopNo(r.orderNo));

/** The master row of a SKU, else its Custom SKUs row, else {} (page: cutSkuOf without the look-alike fill). */
export async function masterOf(t: Tx, sku: string): Promise<any> {
  const k = uc(sku);
  const m = entriesOf(await t.get('pt_masterDB', 'sku', k)).find(r => uc(r.sku) === k)
    || entriesOf(await t.get('pt_customSkus', 'sku', k)).find(r => uc(r.sku) === k);
  return m || {};
}

/** One order-book row's quantity in PIECES (page: obPieces). A Shopify row says its pieces (pcs); else packs × the master's pack of; else as typed. */
export function piecesOf(r: any, packOf: number): number {
  const q = parseInt(r && r.qty, 10) || 0;
  if (!isShopRow(r)) return q;
  const pcs = parseInt(r.pcs, 10);
  return pcs > 0 ? pcs : q * (packOf > 0 ? packOf : 1);
}
const packOfMaster = (m: any) => parseInt(String((m && m.packOf) || '').replace(/[^0-9]/g, ''), 10) || 0;

export interface OrderLine { orderNo: string; sku: string; qty: number; fromStock: number; src: string; shopDoneAt: string; first: any; rows: any[]; master: any }
/** The line of an order and SKU as the order book holds it: every row of the pair added up (page: ordLinesBuild). null = not on the book. */
export async function lineOf(t: Tx, orderNo: string, sku: string): Promise<OrderLine | null> {
  const no = uc(orderNo), sk = uc(sku);
  const rows = entriesOf(await t.get('pt_orderBook', 'orderNo', no)).filter(r => uc(r.orderNo) === no && uc(r.sku) === sk);
  if (!rows.length) return null;
  const master = await masterOf(t, sk), pack = packOfMaster(master);
  let qty = 0, fromStock = 0;
  for (const r of rows) { qty += piecesOf(r, pack); fromStock += parseInt(r.stockDone, 10) || 0; }
  return { orderNo: no, sku: sk, qty, fromStock, src: s(rows[0].src), shopDoneAt: s((rows.find(r => r.shopDoneAt) || {}).shopDoneAt), first: rows[0], rows, master };
}
/** page: spIsQuilt (article or subtype says quilt, on the line or in the master) */
export const isQuilt = (l: OrderLine) => /quilt/i.test([l.first.articleType, l.first.articleSubtype].join(' ')) || /quilt/i.test([l.master.articleType, l.master.subtype].join(' '));

/** What came back and passed on a line, from the registers (page: ordLinesBuild — received from Base Data, pressed = press register or QC passed,
 *  the larger; a quilt's own counters count when larger; pieces completed from stock count as pressed). */
export async function figures(t: Tx, line: OrderLine, was: any) {
  const no = line.orderNo, sk = line.sku, same = (r: any) => !!r && uc(r.orderNo) === no && uc(r.sku) === sk;
  const base = [...entriesOf(await t.get('pt_baseData', 'orderNo', no)), ...entriesOf(await t.get('pt_baseDone', 'orderNo', no))].filter(same);
  const recv = base.reduce((a, r) => a + (Number(r.receivedPieces) || 0), 0);
  const press = entriesOf(await t.get('pt_pressInventory', 'orderNo', no)).filter(same).reduce((a, r) => a + (parseInt(r.pieces, 10) || 0), 0);
  const qcOk = entriesOf(await t.get('pt_qcChecks', 'orderNo', no)).filter(same).reduce((a, r) => a + (Number(r.ok) || 0), 0);
  const quilt = line.src === 'SHP' && isMto(no) && isQuilt(line);
  const own = (k: string) => (quilt ? spNum(was && was[k]) : 0);
  const stk = Math.min(line.qty, line.fromStock || 0);
  return { received: Math.max(own('received'), recv), pressed: Math.max(own('pressed'), Math.max(press, qcOk)) + stk };
}

export function checkShop(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!['progress', 'assign', 'printed', 'handover', 'accept', 'quilt'].includes(x.op)) return 'Say what to do: progress, assign, printed, handover, accept or quilt.';
  const one = (o: any) => !!o && typeof o === 'object' && typeof o.orderNo === 'string' && typeof o.sku === 'string' && !!uc(o.orderNo) && !!uc(o.sku) && s(o.orderNo).length <= 120 && s(o.sku).length <= 120;
  if (x.op === 'assign') {
    if (typeof x.printer !== 'string' && x.printer != null) return 'The printer must be a vendor code.';
    if (s(x.printer).length > 60) return 'That printer code is too long.';
    if (!Array.isArray(x.lines) || !x.lines.length) return 'Tick the line(s) first.';
    if (x.lines.length > SP_MAX_LINES) return `Give at most ${SP_MAX_LINES} lines at a time.`;
    if (!x.lines.every(one)) return 'A line on the list has no order or SKU.';
    return '';
  }
  if (x.op === 'accept') {
    if (!Array.isArray(x.items) || !x.items.length) return 'Put in how many arrived.';
    if (x.items.length > SP_MAX_ITEMS) return `Take at most ${SP_MAX_ITEMS} lines at a time.`;
    if (!x.items.every(one)) return 'A line on the receipt has no order or SKU.';
    return '';
  }
  if (!one(x)) return 'Which line? (order and SKU)';
  if (s(x.remarks).length > 500 || s(x.shortWhy).length > 500) return 'A box is too long.';
  return '';
}

/** A figure typed as pieces: blank is nothing, a whole number is itself, anything else is named. */
function whole(raw: unknown, label: string): number {
  const t = s(raw);
  if (t === '') return 0;
  if (!/^\d+$/.test(t)) throw new Error(`${label}: "${t}" is not a number of whole pieces.`);
  const n = parseInt(t, 10);
  if (n > 1_000_000) throw new Error(`${label}: ${t} is too many pieces — check the number.`);
  return n;
}
const sameFigs = (a: any, b: any, keys: string[]) => keys.every(k => JSON.stringify(a[k] ?? '') === JSON.stringify(b[k] ?? ''));
const SCREEN = 'server · shopify production ';

export async function shopifyProduction(email: string, x: ShopInput, d: ShopDeps): Promise<any> {
  const bad = checkShop(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p) throw new Error(x.op === 'assign' ? SP_NO_ASSIGN : x.op === 'accept' ? SP_NO_ACCEPT : PT_NO_EDIT);
  if (x.op === 'assign') { if (p.vendor || !(p.admin === true || p.shopAssign === true || p.b2bAssign === true)) throw new Error(SP_NO_ASSIGN); }
  else if (x.op === 'accept') { if (!mayAccept(p)) throw new Error(SP_NO_ACCEPT); }
  else if (x.op !== 'printed' && !mayEdit(p)) throw new Error(PT_NO_EDIT);
  else if (x.op === 'printed' && !(p.admin === true || p.vendor === true)) throw new Error('Only the printer this line was given to records the printing on it.');
  const nowMs = d.now(), nowIso = new Date(nowMs).toISOString();
  const rk = requestKey(email, 'shopify-production', x.requestId);

  return d.tx(async sql => {
    const t = txKit(sql);
    const put = (path: string, v: unknown) => ({ k: 'put', p: path, v, t: nowIso });
    const one = async () => {
      const orderNo = uc(x.orderNo), sku = uc(x.sku), key = spKey(orderNo, sku);
      if (!spKeySafe(key)) throw new Error('That order and SKU cannot be made into a database key.');
      await t.lock('shp-line:' + key);
      const was: any = (await t.get('pt_shopProd/' + key)) || {};
      return { orderNo, sku, key, path: 'pt_shopProd/' + key, was };
    };
    const needLine = async (orderNo: string, sku: string, msg = 'That line is no longer in the order book.') => {
      const line = await lineOf(t, orderNo, sku);
      if (!line) throw new Error(msg);
      return line;
    };

    /* ============ progress (a quilt's own counters) ============ */
    if (x.op === 'progress') {
      const { orderNo, sku, path, was } = await one();
      const line = await needLine(orderNo, sku);
      const cut = whole(x.cut, 'Cut'), issued = whole(x.issued, 'Issued'), received = whole(x.received, 'Received');
      const pressed = s(x.pressed) === '' ? Math.round(spNum(was.pressed)) : whole(x.pressed, 'Pressed');
      const ordered = line.qty;
      /* PRINTING IS THE PRINTER'S ENTRY: whatever the printer recorded stays as it was; with a printer on the line nothing is cut that was not printed */
      const printed = spNum(was.printed);
      if (was.printer && cut > printed) throw new Error(`${nf(cut)} cut, but only ${nf(printed)} printed. ${await voName(t, was.printer)} has to record the printing first.`);
      if (issued > cut && cut > 0) throw new Error(`Issued (${nf(issued)}) is more than cut (${nf(cut)}).`);
      if (received > issued && issued > 0) throw new Error(`Received (${nf(received)}) is more than issued (${nf(issued)}).`);
      if (pressed > received) throw new Error(`Pressed (${nf(pressed)}) is more than received (${nf(received)}). Nothing can be pressed that has not come back.`);
      if (ordered > 0 && received > ordered * 3) throw new Error(`Received (${nf(received)}) is more than three times the ${nf(ordered)} ordered. If that is right, record it in two goes.`);
      const remarks = s(x.remarks).slice(0, 500);
      const next = { cut, issued, received, pressed, remarks };
      if (was.orderNo && sameFigs({ cut: spNum(was.cut), issued: spNum(was.issued), received: spNum(was.received), pressed: spNum(was.pressed), remarks: s(was.remarks) }, next, Object.keys(next)))
        return { ok: true, repeat: true, key: spKey(orderNo, sku) };
      const rec = { ...was, orderNo, sku, ...next, at: nowIso, by: email };
      await t.save([put(path, rec)], SCREEN + 'progress');
      return { ok: true, repeat: false, key: spKey(orderNo, sku), ...next };
    }

    /* ============ printed ============ */
    if (x.op === 'printed') {
      const { orderNo, sku, path, was } = await one();
      const code = s(was.printer);
      let may = false;
      if (code) {
        if (p.admin === true) may = true;
        else if (p.vendor === true) { const mine: any = await t.get('pt_vendorByEmail/' + s(email).toLowerCase().replace(/\./g, ',')); may = !!mine && s(mine.code) === code; }
      }
      if (!may) throw new Error(code ? `Only ${await voName(t, code)} records the printing on this line.` : 'Nobody has been given this line to print yet.');
      const line = await needLine(orderNo, sku);
      const raw = s(x.printed);
      if (!/^\d+$/.test(raw)) throw new Error(raw === '' ? 'That is not a quantity.' : `Printed must be whole pieces — you typed ${raw}.`);
      const printed = parseInt(raw, 10), ordered = line.qty;
      if (printed > 1_000_000) throw new Error('That is too many pieces.');
      if (ordered > 0 && printed > ordered * 3) throw new Error(`${nf(printed)} printed against ${nf(ordered)} ordered. If that is right, record it in two goes.`);
      if (printed < spNum(was.cut)) throw new Error(`${nf(spNum(was.cut))} piece(s) have already been cut from this. Printing cannot be less than that.`);
      if (was.printed != null && was.printed !== '' && spNum(was.printed) === printed && printed > 0) return { ok: true, repeat: true, key: spKey(orderNo, sku), printed };
      const rec = { ...was, orderNo, sku, printed, printedAt: nowIso, printedBy: email };
      await t.save([put(path, rec)], SCREEN + 'printed');
      return { ok: true, repeat: false, key: spKey(orderNo, sku), printed };
    }

    /* ============ handover ============ */
    if (x.op === 'handover') {
      const { orderNo, sku, path, was } = await one();
      const on = x.on !== false;
      let short: any = null;
      if (on) {
        if (s(was.handedAt)) return { ok: true, repeat: true, key: spKey(orderNo, sku) };      // already handed: a second press changes nothing
        const line = await needLine(orderNo, sku, 'That line is no longer in the order book, so there is nothing to hand over.');
        const f = await figures(t, line, was);
        /* NOTHING IS HANDED OVER THAT WAS NEVER MADE */
        if (!(f.received > 0)) throw new Error('Nothing has been received against this line yet, so there is nothing to hand over.');
        if (f.pressed < f.received) throw new Error(`${nf(f.received - f.pressed)} piece(s) have not passed QC yet. Record the QC first, or say how many really are going.`);
        /* A LINE WITH PIECES STILL TO MAKE is closed only by an admin who says why */
        const done = f.pressed, want = line.qty;
        if (want > 0 && done < want) {
          const left = `${line.sku}: only ${nf(done)} of ${nf(want)} piece(s) are done`;
          if (p.admin !== true) throw new Error(left + '. Finish the rest, or ask an admin to close it short.');
          const why = s(x.shortWhy);
          if (!why) throw new Error(left + `. Not closed — no reason was given (send shortWhy).`);
          short = { done, of: want, why, by: email, at: nowIso };
        }
      } else if (!s(was.handedAt)) return { ok: true, repeat: true, key: spKey(orderNo, sku) };   // never handed over: nothing to take back
      const { shortClose: _old, ...rest } = was;
      const rec: any = { ...rest, orderNo, sku, ...(on ? { handedAt: nowIso, handedBy: email } : { handedAt: '', handedBy: '' }) };
      if (short) rec.shortClose = short;          // an undo or a full hand-over clears an old note
      await t.save([put(path, rec)], SCREEN + (on ? 'handover' : 'handover undo'));
      return { ok: true, repeat: false, key: spKey(orderNo, sku), on, ...(short ? { shortClose: short } : {}) };
    }

    /* ============ quilt ============ */
    if (x.op === 'quilt') {
      const { orderNo, sku, path, was } = await one();
      const on = x.on !== false;
      const line = await needLine(orderNo, sku, 'That line is no longer on the order.');
      if (!isQuilt(line)) throw new Error('Only a quilt goes to the quilt team.');
      if (on && was.quiltAt) throw new Error('It is already with the quilt team.');
      if (!on && !was.quiltAt) throw new Error('It was never handed to the quilt team.');
      const rec = { ...was, orderNo, sku, quiltAt: on ? nowIso : '', quiltBy: on ? email : '' };
      await t.save([put(path, rec)], SCREEN + 'quilt');
      return { ok: true, repeat: false, key: spKey(orderNo, sku), on };
    }

    /* ============ accept (the shipping team takes pieces) ============ */
    if (x.op === 'accept') {
      const seen = new Set<string>(), plan: { key: string; path: string; was: any; line: OrderLine; q: number }[] = [];
      for (const it of x.items!) {
        const orderNo = uc(it.orderNo), sku = uc(it.sku), key = spKey(orderNo, sku);
        if (!spKeySafe(key)) throw new Error('That order and SKU cannot be made into a database key.');
        if (seen.has(key)) throw new Error(`${sku} on ${orderNo} is on the receipt twice — put the pieces together.`);
        seen.add(key);
        const t0 = s(it.qty);
        if (!/^\d+$/.test(t0) || parseInt(t0, 10) < 1) throw new Error(`${sku} on ${orderNo}: ${t0 === '' ? 'put in how many arrived' : t0 + ' typed, in whole pieces, 1 or more'}. Nothing was saved.`);
        await t.lock('shp-line:' + key);
        const line = await lineOf(t, orderNo, sku);
        if (!line) throw new Error(`${sku} on ${orderNo} is not on the order book. Nothing was saved.`);
        const was: any = (await t.get('pt_shopProd/' + key)) || { orderNo, sku };
        plan.push({ key, path: 'pt_shopProd/' + key, was, line, q: parseInt(t0, 10) });
      }
      const mark = (w: any) => arr(w.handLog).some(e => e && e.rk === rk);
      if (plan.every(a => mark(a.was))) return { ok: true, repeat: true, lines: plan.length };
      const changes: object[] = [];
      for (const a of plan) {
        const handed = !!s(a.was.handedAt) || !!a.line.shopDoneAt;
        if (handed) throw new Error(`${a.line.sku} on ${a.line.orderNo} is already handed over${a.line.shopDoneAt && !s(a.was.handedAt) ? ' (closed by the shipping team)' : ''}. Nothing was saved.`);
        const have = Number(a.was.handedQty) || 0, owed = Math.max(0, a.line.qty - have);
        if (a.q > owed) throw new Error(`${a.line.sku} on ${a.line.orderNo}: ${a.q} typed, ${owed} still to come, in whole pieces. Nothing was saved.`);
        const got = have + a.q;
        const log = arr(a.was.handLog).slice(-19).concat([{ qty: a.q, at: nowIso, by: email, rk }]);
        changes.push(put(a.path, { ...a.was, handedQty: got, handLog: log, ...(got >= a.line.qty ? { handedAt: nowIso, handedBy: email } : {}) }));
      }
      await t.save(changes, SCREEN + 'accept');
      return { ok: true, repeat: false, lines: plan.length, pieces: plan.reduce((n, a) => n + a.q, 0) };
    }

    /* ============ assign (to a printer, or off) ============ */
    const want = s(x.printer);
    const vendor = want ? entriesOf(await t.get('pt_masters/vendor')).find(v => s(v.code) === want) || null : null;
    if (want && !vendor) throw new Error('That printer is not in the vendor master.');
    /* ONLY A PRINTER PRINTS: an embroidery firm or a filling house is not given a line to print */
    if (want && !(vendor.active !== false && /print/i.test(s(vendor.category))))
      throw new Error(`${vendorName(vendor, want)} is ${vendor.active === false ? 'no longer active' : 'a ' + (s(vendor.category) || 'vendor').toLowerCase()}, not a printer. Only a printer can be given a line to print.`);
    const mirrors = new Map<string, any>();      // printer code → their standing order for Shopify lines (null = none yet)
    const hadOrder = new Map<string, boolean>(); // …and whether it existed before this request
    const touched = new Set<string>();
    const mirrorOf = async (code: string) => {
      if (!mirrors.has(code)) { const v = (await t.get(`pt_vendorOrders/${code}/vpo_shop_${code}`)) ?? null; mirrors.set(code, v); hadOrder.set(code, v != null); }
      return mirrors.get(code);
    };
    const mirror = async (orderNo: string, sku: string, code: string, add: boolean, key: string, line: OrderLine | null) => {
      if (!code || !spKeySafe(code)) return;
      const order = await mirrorOf(code);
      const lines = arr(order && order.lines).filter(l => l.shopKey !== key);
      if (add && line) {
        const m = line.master, ob = line.first;
        lines.push({ lineId: 'ln_shop_' + key, shopKey: key, shopOrderNo: orderNo, shopRef: s(ob.shopOrderNo || ob.brand), img: s(ob.shopImg), kind: 'cut', sku,
          qty: Math.max(0, piecesOf(ob, packOfMaster(m))),
          articleType: s(m.articleType || ob.articleType), articleSubtype: s(m.subtype || ob.articleSubtype), color: s(m.color || ob.color), size: s(m.size || ob.size), brand: s(m.brand || ob.brand),
          itemName: s(ob.itemName), priority: 'P1', deliveryDate: '', dispatchedQty: 0,
          notes: (isShopRow(ob) ? 'Shopify order ' : 'Sales order ') + orderNo + (ob.itemName ? ' · ' + s(ob.itemName) : '') });
      }
      mirrors.set(code, { ...(order || {}), lines });
      touched.add(code);
    };

    const done: string[] = [], same: string[] = [], left: string[] = [], changes: object[] = [];
    const seen = new Set<string>();
    for (const l of x.lines!) {
      const orderNo = uc(l.orderNo), sku = uc(l.sku), key = spKey(orderNo, sku), tag = `${sku} on ${orderNo}`;
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        if (p.vendor || !(p.admin === true || (isShopNo(orderNo) ? p.shopAssign === true : p.b2bAssign === true))) throw new Error(isShopNo(orderNo) ? SP_NO_ASSIGN : BK_NO_ASSIGN);
        if (!spKeySafe(key)) throw new Error('That order and SKU cannot be made into a database key.');
        if (want && d.flowOwns && await d.flowOwns(sql, orderNo))
          throw new Error(`${orderNo} is a Production flow order: its printer is planned in PPC · Production flow, not given here.`);
        await t.lock('shp-line:' + key);
        const was: any = (await t.get('pt_shopProd/' + key)) || {};
        const line = want ? await lineOf(t, orderNo, sku) : null;
        if (want && !line) throw new Error('That line is not in the order book, so there is nothing to give a printer.');
        if (s(was.printer) === want) { same.push(key); continue; }
        /* TAKING A PRINTER OFF A LINE THEY HAVE PRINTED loses the only record of who did it */
        if (!want && spNum(was.printed) > 0)
          throw new Error(`${nf(spNum(was.printed))} piece(s) are already recorded as printed by ${await voName(t, was.printer)}. Change the printer instead of removing one, so the work still has a name on it.`);
        const rec = { ...was, orderNo, sku, printer: want, assignedAt: want ? nowIso : '', assignedBy: want ? email : '' };
        changes.push(put('pt_shopProd/' + key, rec));
        if (s(was.printer)) await mirror(orderNo, sku, s(was.printer), false, key, null);
        if (want) await mirror(orderNo, sku, want, true, key, line);
        done.push(key);
      } catch (e: any) { left.push(`${tag}: ${e.message}`); }
    }
    if (!done.length && !same.length) throw new Error(left.slice(0, 3).join(' · ') + (left.length > 3 ? ` And ${nf(left.length - 3)} more.` : ''));
    for (const code of touched) {
      const o = mirrors.get(code), had = hadOrder.get(code) === true;
      const lines = arr(o.lines);
      if (!lines.length) { if (had) changes.push(put(`pt_vendorOrders/${code}/vpo_shop_${code}`, null)); continue; }
      const name = vendorName(entriesOf(await t.get('pt_masters/vendor')).find(v => s(v.code) === code), code);
      const day = new Date(nowMs + 330 * 60000).toISOString().slice(0, 10).split('-').reverse().join('-');
      changes.push(put(`pt_vendorOrders/${code}/vpo_shop_${code}`, { id: 'vpo_shop_' + code, orderNo: 'VPO-SHOP-' + code, orderType: 'cut', status: 'Placed', orderDate: day,
        vendorName: name, demandSource: 'shopify', notes: 'Orders assigned to you for printing.', createdAt: nowIso, createdBy: email,
        ...(had ? o : {}), lines, staffUpdatedAt: nowIso, staffUpdatedBy: email }));
    }
    await t.save(changes, SCREEN + 'assign');
    return { ok: true, repeat: done.length === 0, done: done.length, same: same.length, left, printer: want };
  }, email);
}

const vendorName = (v: any, code: string) => s(v && (v.desc || v.name)) || code || '(no vendor)';
async function voName(t: Tx, code: unknown): Promise<string> {
  const c = s(code);
  return vendorName(entriesOf(await t.get('pt_masters/vendor')).find(v => s(v.code) === c), c);
}
