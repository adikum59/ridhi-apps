/* ACTION · COMPLETE AN ORDER LINE FROM THE PIECES READY IN THE INDIA STORE (9 Dec, stock phase part 13).
 *
 * Pages: Replenish-App/src/app/orders/complete-from-stock.js (the Order Console's "complete from stock": ordStockSave / ordStockWrite),
 * orders/shp-board.js (the SHP board's "From stock": shpbStockSave / shpbStockWrite), orders/approve-stock-check.js ("Approve and fulfil from
 * stock", which issues each SKU through the save its order uses) and, for the Finished Goods box, inventory/fg-custom-issue.js (the
 * already-in-production question). The store gives pieces up and the order line is told, in ONE transaction:
 *   op 'console'   a sales / B2B / Amazon line (not SHP-/ONL-): ISSUE row naming the order + the order-book row's stockDone / stockLog
 *                  (credit = what the line still owed, never more). The Order Console's own button also refuses more than the line still owes.
 *   op 'shpboard'  a Shopify / Online line (SHP-/ONL-): ISSUE row naming the order + the line's board record (pt_shpBoardTest stockQty) + the
 *                  hand-over to shipping (pt_shopProd handedQty / handLog / handedAt). Refuses more than the line still needs to be made
 *                  or than shipping is still owed — BEFORE anything is written.
 *   op 'approve'   one approved sales order, several SKUs: each goes through the console or the shpboard way by its order number, the reason
 *                  is the approval's. ALL OR NOTHING (the page stops at the first refusal and says what it issued; here nothing is issued).
 * `from: 'fg'` is the Finished Goods box's Issue button: the Finished Goods right (not the screen's) and the ALREADY IN PRODUCTION question —
 * an order the floor has started and not made in full would be made twice, so only an admin may go on (`goOn: true`), and the row says so.
 *
 * Here, as the signed-in person: the right (never a vendor), the SKU locked and its ledger read fresh, the line read again INSIDE the
 * transaction (the registers' line figures may be 30 s old: the credit already given is read fresh from the order book / board record, so a
 * second press with a new request id cannot credit twice), the shelf (cannot go short), the store-share check naming the order, then the
 * rows. The issue id comes from the request, so a repeat writes nothing twice.
 * Checks not given (the order lines, the store-share check) → refused in words, nothing saved. Same order of checks as the pages. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf } from './tx-kit.ts';
import { fgStock } from './fg-store.ts';
import { FGI_NO_ENTRY } from './fg-entry.ts';
import { FGC_REASON, type CiDeps } from './fg-custom-issue.ts';

export const NO_CONSOLE = 'Completing a line from stock needs the Order Console.';
export const NO_BOARD = 'Completing a Shopify line from stock needs the SHP board ("Can edit production entries" and the Finished Goods screen), or an admin.';
export const FGC_REASON_IN_PRODUCTION = FGC_REASON + ' while it was in production (an admin went on)';
export const FGC_IN_PRODUCTION_ASK = 'This order is currently in production (not yet completed) and is being fulfilled from the finished goods inventory.';
export const SO_STOCK_REASON = 'Sales order approved — fulfilled from ready stock';
export const CONSOLE_REASON = 'Order Console — completed from ready stock';
export const BOARD_REASON = 'SHP board — completed from ready stock';
export const CFS_MAX_ITEMS = 100;

export interface CfsPerms { admin?: boolean; vendor?: boolean; prodEdit?: boolean; fgiEdit?: boolean; fgiEntry?: boolean; tabs?: string[]; replTabs?: string[] }
/** One order line as the page's ordLines() works it out (the Order Console's line): the figures the page reads. */
export interface CfsLine {
  orderNo: string; sku: string; qty: number; made?: number; pressed?: number; fromStock?: number; cut?: number; printed?: number; issued?: number;
  received?: number; pendingMake?: number; open?: boolean; handedAt?: string; shopDoneAt?: string; shopOrderNo?: string;
  articleType?: string; articleSubtype?: string; itemName?: string;
}
export interface CfsDeps extends Omit<CiDeps, 'perms' | 'lineOf'> {
  perms: (email: string) => Promise<CfsPerms | null>;
  /** the order line as ordLines() has it now (the server's order-lines service); null = no such line. Not given = refused in words. */
  lineOf?: (orderNo: string, sku: string) => Promise<CfsLine | null>;
}
export interface CfsInput {
  requestId: string; op: 'console' | 'shpboard' | 'approve'; orderNo: string;
  sku?: string; pcs?: number; note?: string;            // console / shpboard
  items?: { sku: string; pcs: number }[];                // approve: one box per SKU, 0 = not issued
  from?: 'fg'; goOn?: boolean;                           // from the Finished Goods box; an admin going on for an order in production
}

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const nf = (n: number) => Number(n).toLocaleString('en-US');
const int = (v: unknown) => { const n = parseInt(String(v), 10); return Number.isFinite(n) ? n : 0; };
/** page: ordIsMto — Shopify and Online orders are made to order, handed to shipping */
export const isMto = (orderNo: string) => /^(SHP|ONL)-/.test(uc(orderNo));
/** page: flowKey */
const flowKey = (orderNo: string, sku: string) => (uc(orderNo) + '__' + uc(sku)).replace(/[.#$[\]/]/g, '_');
const entriesOf = (v: any): [string, any][] => (v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v) : []).filter(([, r]) => r && typeof r === 'object') as [string, any][];
const tabsOf = (p: CfsPerms) => ([] as string[]).concat(p.tabs || [], p.replTabs || []);
const fgRight = (p: CfsPerms) => p.admin === true || p.fgiEdit === true || p.fgiEntry === true;   // page: fgiCanEntry

export function checkCompleteFromStock(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (x.op !== 'console' && x.op !== 'shpboard' && x.op !== 'approve') return 'Say which screen this is from (console, shpboard or approve).';
  if (!/^[A-Z0-9][A-Z0-9_.-]{1,40}$/.test(uc(x.orderNo))) return 'Which order?';
  if (s(x.note).length > 300) return 'The note is too long.';
  if (x.from !== undefined && x.from !== 'fg') return 'Unknown source.';
  if (x.op === 'approve') {
    if (!Array.isArray(x.items) || !x.items.length) return 'Which SKUs?';
    if (x.items.length > CFS_MAX_ITEMS) return `More than ${CFS_MAX_ITEMS} SKUs at once — split it.`;
    const seen = new Set<string>();
    for (const it of x.items) {
      if (!it || typeof it !== 'object' || !uc(it.sku) || uc(it.sku).length > 60) return 'Which SKU?';
      if (seen.has(uc(it.sku))) return `${uc(it.sku)} is on the list twice.`;
      seen.add(uc(it.sku));
      if (!Number.isInteger(it.pcs) || it.pcs < 0 || it.pcs > 1_000_000) return `${uc(it.sku)}: type how many pieces, in whole pieces (0 = none).`;
    }
    if (!x.items.some((it: any) => it.pcs > 0)) return 'Type how many pieces come from stock.';
    return '';
  }
  if (!uc(x.sku) || uc(x.sku).length > 60) return 'Which SKU?';
  if (!Number.isInteger(x.pcs) || x.pcs < 1 || x.pcs > 1_000_000) return 'Type how many pieces come from stock.';
  if ((x.op === 'shpboard') !== isMto(x.orderNo)) {
    return x.op === 'shpboard' ? `${uc(x.orderNo)} is not a Shopify or Online order — complete it from the Order Console.`
      : 'Shopify and Online lines are completed from the SHP board or by shipping.';
  }
  return '';
}

/** page: fgcWorkStarted — what the floor has done on a line not made in full, in words; [] = not in production. */
export function workStarted(l: CfsLine, cloth: { vendor?: string } | null): string[] {
  const pending = typeof l.pendingMake === 'number' ? l.pendingMake : Math.max(0, int(l.qty) - int(l.made));
  if (!(pending > 0)) return [];   // made in full: completed, not in production
  const pressed = Math.max(0, (+(l.pressed as number) || 0) - Math.min(+l.qty || 0, +(l.fromStock as number) || 0));   // pieces from stock count as pressed
  const c = (l.cut as number) || 0, pr = (l.printed as number) || 0, is = (l.issued as number) || 0, rc = (l.received as number) || 0;
  return [cloth && 'cloth given out' + (cloth.vendor ? ' to ' + cloth.vendor : ''), c > 0 && `${nf(c)} cut`, pr > 0 && `${nf(pr)} printed`, is > 0 && `${nf(is)} with karigars`,
    rc > 0 && `${nf(rc)} back from karigars`, pressed > 0 && `${nf(pressed)} pressed`].filter(Boolean) as string[];
}

interface Ctx { email: string; nowIso: string; date: string; reqId: string; admin: boolean; fg: boolean; strict: boolean; goOn: boolean; note: string; reason: string; orderNo: string }
interface One { id: string; row: any; changes: object[]; credited: number; handedOver: number; repeat: boolean; sku: string; stockNow: number }

export async function completeFromStock(email: string, x: CfsInput, d: CfsDeps): Promise<any> {
  const bad = checkCompleteFromStock(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor) throw new Error(x.op === 'console' && x.from !== 'fg' ? NO_CONSOLE : FGI_NO_ENTRY);
  const admin = p.admin === true, tabs = tabsOf(p);
  if (x.op === 'approve') { if (!(fgRight(p) || tabs.includes('ord'))) throw new Error(FGI_NO_ENTRY); }                      // page: fgiCanEntry() || ordStockCan()
  else if (x.from === 'fg') { if (!fgRight(p)) throw new Error(FGI_NO_ENTRY); }                                             // page: fgcIssueSave → fgiCanEntry()
  else if (x.op === 'console') { if (!(admin || tabs.includes('ord'))) throw new Error(NO_CONSOLE); }                     // page: ordStockCan()
  else if (!(admin || (p.prodEdit === true && tabs.includes('fgi')))) throw new Error(NO_BOARD);                           // page: shpbCanEdit() + shpCanReceive() + shpbMay('stock')
  if (!d.lineOf) throw new Error('The order lines are not on this server yet, so a line cannot be completed from stock here — nothing was saved.');
  if (!d.shareRefusal) throw new Error('The store-share check is not on this server yet, so pieces cannot be issued for an order here — nothing was saved.');
  const orderNo = uc(x.orderNo), nowMs = d.now(), nowIso = new Date(nowMs).toISOString();
  const t0 = new Date(nowMs + 330 * 60000).toISOString().slice(0, 10), date = `${t0.slice(8, 10)}/${t0.slice(5, 7)}/${t0.slice(0, 4)}`;
  const want: { sku: string; pcs: number }[] = x.op === 'approve' ? x.items!.filter(it => it.pcs > 0).map(it => ({ sku: uc(it.sku), pcs: it.pcs })) : [{ sku: uc(x.sku), pcs: x.pcs! }];
  want.sort((a, b) => a.sku.localeCompare(b.sku));
  const reason = x.op === 'approve' ? SO_STOCK_REASON : '';
  return d.tx(async sql => {
    const t = txKit(sql);
    for (const w of want) await t.lock('fg-sku:' + w.sku);
    const ctx: Ctx = { email, nowIso, date, reqId: x.requestId, admin, fg: x.from === 'fg', strict: x.op === 'console' && x.from !== 'fg', goOn: x.goOn === true, note: s(x.note), reason, orderNo };
    const done: One[] = [];
    for (const w of want) done.push(await one(t, sql, d, ctx, w.sku, w.pcs));
    const fresh = done.filter(o => !o.repeat);
    await t.save(fresh.flatMap(o => o.changes), 'server · complete from stock (' + x.op + ')');
    const first = done[0];
    return { ok: true, op: x.op, repeat: fresh.length === 0, results: done.map(o => ({ sku: o.sku, id: o.id, repeat: o.repeat, row: o.row, credited: o.credited, handedOver: o.handedOver, stockNow: o.stockNow })),
      id: first.id, row: first.row, stockNow: first.stockNow };
  }, email);
}

/** One SKU of one order, checked and planned inside the open transaction. Throws the page's own sentence on a refusal. */
async function one(t: ReturnType<typeof txKit>, sql: Sql, d: CfsDeps, c: Ctx, sku: string, pcs: number): Promise<One> {
  const orderNo = c.orderNo, mto = isMto(orderNo), who = `${orderNo} · ${sku}`;
  const id = 'ISS-' + requestKey(c.email, 'complete-from-stock', c.reqId + '|' + orderNo + '|' + sku);
  const had: any = await t.get('pt_fgiLedger/' + id);
  if (had && had.txnType) return { id, row: had, changes: [], credited: 0, handedOver: 0, repeat: true, sku, stockNow: 0 };
  if (!valuesOf(await t.get('pt_masterDB', 'sku', sku)).some(r => uc(r.sku) === sku)) throw new Error(`${sku} is not in the master database.`);
  const line = await d.lineOf!(orderNo, sku);
  if (!line || uc(line.orderNo) !== orderNo || uc(line.sku) !== sku) throw new Error(`${orderNo} has no line for ${sku} on the order book — press Refresh. Nothing was saved.`);
  const qty = int(line.qty);
  if (!(qty > 0)) throw new Error(`${who} has no pieces on the order book. Nothing was saved.`);
  if (line.open === false || line.shopDoneAt) throw new Error(`${who} is complete already — nothing more can be issued for it.`);
  let cloth: any = null, pressedReg = 0;
  const stkCached = Math.min(qty, Math.max(0, int(line.fromStock)));
  const regMade = Math.max(0, int(line.made) - stkCached);               // what the registers say came back (ordLines adds the stock pieces to made and pressed)
  pressedReg = Math.max(0, int(line.pressed) - stkCached);
  /* ALREADY IN PRODUCTION (Finished Goods' Issue button) */
  if (c.fg) {
    cloth = await t.get('pt_flowDemand/' + flowKey(orderNo, sku) + '/fabricReady');
    const work = workStarted(line, cloth && typeof cloth === 'object' ? cloth : null);
    if (work.length) {
      if (!c.admin) throw new Error(`${orderNo} is in production. Only an admin can issue stock for an order in production. Ask an admin to press Issue. Done so far: ${work.join(', ')}.`);
      if (!c.goOn) throw new Error(`${orderNo} is in production. ${FGC_IN_PRODUCTION_ASK} Do you want to continue? Done so far: ${work.join(', ')}. (Send goOn to continue.)`);
    }
    c.reason = work.length ? FGC_REASON_IN_PRODUCTION : FGC_REASON;
  }
  const rows = valuesOf(await t.get('pt_fgiLedger', 'sku', sku)).filter(r => uc(r.sku) === sku);
  const have = fgStock(rows, sku).current;
  const changes: object[] = [];
  const put = (p: string, v: unknown) => changes.push({ k: 'put', p, v, t: c.nowIso });
  let credited = 0, handedOver = 0, row: any;
  const standing = { createdAt: c.nowIso, createdBy: c.email };

  if (!mto) {
    /* ---- Order Console (ordStockWrite): the order-book row is credited with what the line still owed ---- */
    const ob = entriesOf(await t.get('pt_orderBook', 'orderNo', orderNo)).filter(([, r]) => uc(r.orderNo) === orderNo && uc(r.sku) === sku);
    if (!ob.length) throw new Error('Its order-book row is gone — press Refresh. Nothing was saved.');
    const stkFresh = Math.min(qty, ob.reduce((a, [, r]) => a + Math.max(0, int(r.stockDone)), 0));   // read fresh: the cached line may be 30 s old
    const owed = Math.max(0, qty - Math.max(regMade, pressedReg) - stkFresh);
    if (pcs > owed && c.strict) throw new Error(`Only ${nf(owed)} piece(s) of this line are still owed.`);   // the Order Console's button; Finished Goods and Approve may issue more
    if (pcs > have) throw new Error(shortWords(sku, have, pcs));
    const kept = await d.shareRefusal!(sql, rows, [{ sku, qty: pcs, orders: [{ orderNo, qty: pcs }] }]); if (kept) throw new Error(kept);
    row = { _id: id, txnType: 'ISSUE', sku, qty: pcs, date: c.date, issuedFor: 'Order ' + orderNo, reason: c.reason || CONSOLE_REASON, remarks: c.note, stockForOrder: orderNo, ...standing };
    credited = Math.min(pcs, owed);
    put('pt_fgiLedger/' + id, row);
    if (credited) {
      const [key, r0] = ob[0];
      put('pt_orderBook/' + key + '/stockDone', Math.max(0, int(r0.stockDone)) + credited);
      put('pt_orderBook/' + key + '/stockLog', (Array.isArray(r0.stockLog) ? r0.stockLog.slice(-19) : []).concat([{ qty: credited, at: c.nowIso, by: c.email, fgi: id, note: c.note }]));
    }
  } else {
    /* ---- SHP board (shpbStockWrite): board record + hand-over to shipping, with the issue row ---- */
    const key = orderNo + '__' + sku;
    if (/[.$#[\]/]/.test(key)) throw new Error(`${who} has a character in its name that the board cannot keep a record under. Nothing was saved.`);
    const own: any = await t.get('pt_shpBoardTest/' + key);
    const stk = Math.min(qty, Math.max(0, int(own && own.stockQty)));
    const q = qty - stk, cap = (n: number) => Math.max(0, Math.min(q, n));
    const qc = cap(pressedReg);
    let prs: number;
    if (/quilt/i.test([line.articleSubtype, line.articleType, line.itemName].filter(Boolean).join(' '))) {
      const rec = Object.values((own && own.fill && own.fill.rec) || {}).reduce((a: number, e: any) => a + (+(e && e.qty) || 0), 0);   // a quilt is not pressed: it comes back filled
      prs = Math.min(qc, cap(rec));
    } else {
      const press = valuesOf(await t.get('pt_shpBoardPress', 'orderNo', orderNo)).filter(e => uc(e.orderNo) === orderNo && uc(e.sku) === sku).reduce((a, e) => a + Math.max(0, +e.pieces || 0), 0);
      prs = Math.min(qc, cap(press));
    }
    const need = Math.max(0, qty - stk - prs);
    if (pcs > need) throw new Error(`Only ${nf(need)} piece(s) of this line still need to be made.`);
    const sp: any = await t.get('pt_shopProd/' + key);
    if (sp && sp.handedAt) throw new Error(`${who} has been handed over to shipping already — nothing more can be issued for it.`);
    const handed = Math.max(0, Number(sp && sp.handedQty) || 0), owed = Math.max(0, qty - handed);   // asked before the store gives anything up
    if (pcs > owed) throw new Error(`Only ${nf(owed)} piece(s) of this line are still to go to shipping.`);
    if (pcs > have) throw new Error(shortWords(sku, have, pcs));
    const kept = await d.shareRefusal!(sql, rows, [{ sku, qty: pcs, orders: [{ orderNo, qty: pcs }] }]); if (kept) throw new Error(kept);
    row = { _id: id, txnType: 'ISSUE', sku, qty: pcs, date: c.date, issuedFor: 'Shopify order ' + (s(line.shopOrderNo) || orderNo), reason: c.reason || BOARD_REASON, remarks: c.note, shpOrderNo: orderNo, ...standing };
    const got = handed + pcs;
    put('pt_fgiLedger/' + id, row);
    put('pt_shpBoardTest/' + key, { ...(own && typeof own === 'object' ? own : {}), orderNo, sku, stockQty: stk + pcs, by: c.email, at: c.nowIso });
    put('pt_shopProd/' + key, { ...(sp && typeof sp === 'object' ? sp : { orderNo, sku }), handedQty: got,
      handLog: (Array.isArray(sp && sp.handLog) ? sp.handLog.slice(-19) : []).concat([{ qty: pcs, at: c.nowIso, by: c.email }]), ...(got >= qty ? { handedAt: c.nowIso, handedBy: c.email } : {}) });
    handedOver = pcs; credited = pcs;
  }
  return { id, row, changes, credited, handedOver, repeat: false, sku, stockNow: fgStock(rows.concat(row), sku).current };
}

const shortWords = (sku: string, have: number, pcs: number) =>
  `You don't have enough stock — ${sku} has ${nf(Math.max(0, have))} piece(s) in the India Store and this issue asks for ${nf(pcs)}.`;
