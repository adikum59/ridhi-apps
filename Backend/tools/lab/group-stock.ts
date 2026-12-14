import type { Group } from './types.ts';

/* STOCK AND SHIPPING: every fg-* save (Finished Goods), fba-list, fba-dispatch, packing-lists.
 *
 * The PAGE's own lookups (door deps fgEntry / fbaLists) are plain stand-ins here, written from what the tests pass in:
 *   ORDERS          a tiny Order Console: ORD-STK-1 asks 10 of STK-BS-RED, ORD-STK-2 asks 20 of STK-SCAN
 *   HELD            pieces kept for website orders (STK-HELD keeps 6): an issue "not for an order" may take only what is free
 *   KEPT            pieces kept for a Shopify order (SHP-8123 keeps 4): a custom issue may take no more
 *   SHARE           what Replenishment lets each lane take of a SKU for an FBA list (STK-FBM: 6 by Air)
 * Plain browser-safe code: no node: imports. */

const uc = (v: unknown) => String(v == null ? '' : v).trim().toUpperCase();
const txt = (v: unknown) => String(v == null ? '' : v).trim();
const ORDERS: Record<string, { sku: string; qty: number }> = { 'ORD-STK-1': { sku: 'STK-BS-RED', qty: 10 }, 'ORD-STK-2': { sku: 'STK-SCAN', qty: 20 } };
const HELD: Record<string, number> = { 'STK-HELD': 6 };
const KEPT: Record<string, number> = { 'SHP-8123': 4 };
const SHARE: Record<string, Record<string, number>> = { 'STK-FBM': { air: 6, sea: 0, awd: 0 } };

/** pieces on the shelf from one SKU's ledger rows (the page's fgiStock) */
const stockOf = (rows: any[], sku: string) => {
  let n = 0;
  for (const r of rows || []) {
    if (!r || uc(r.sku) !== uc(sku)) continue;
    const q = Number(r.qty) || 0;
    if (r.txnType === 'OPENING' || r.txnType === 'RECEIVE' || r.txnType === 'FBA_RETURN') n += q;
    else if (r.txnType === 'TRANSFER_IN') { if (r.confirmed === true && r.reversed !== true) n += q; }
    else if (r.txnType === 'ISSUE' || r.txnType === 'FBA') n -= q;
  }
  return n;
};

const recvOrderCheck = async (rows: any[], v: any) => {
  const sku = uc(v.sku), orderNo = uc(v.orderNo);
  const pick = v.pick || (ORDERS[orderNo] ? 'console' : '');
  if (!orderNo) return { err: 'Put in the order these pieces came in for.' };
  if (!pick) return { err: 'Pick the Order Console order these pieces were received against, or an external order.' };
  if (pick === 'external') {
    if (!txt(v.extFrom)) return { err: 'Say who placed the external order.' };
    return { orderNo, orderSource: 'external', extFrom: txt(v.extFrom), ...(Number(v.extQty) ? { extQty: Number(v.extQty) } : {}) };
  }
  const o = ORDERS[orderNo];
  if (!o) return { err: `${orderNo} is not in the Order Console.` };
  if (o.sku !== sku) return { err: `${orderNo} is for ${o.sku}, not ${sku}.` };
  const got = (rows || []).filter(r => r.txnType === 'RECEIVE' && uc(r.orderNo) === orderNo).reduce((a, r) => a + (Number(r.qty) || 0), 0);
  const over = Math.max(0, got + (Number(v.qty) || 0) - o.qty);
  if (over && !txt(v.over)) return { err: `${over} piece(s) more than ${orderNo} ordered (${o.qty}) — say why in "Why more than the order".` };
  return { orderNo, orderSource: 'console', ...(over ? { overQty: over, overReason: txt(v.over), overOrdered: o.qty } : {}) };
};

const outOrderCheck = async (_rows: any[], v: any) => {
  const sku = uc(v.sku), qty = Number(v.qty) || 0, order = txt(v.order), why = txt(v.why);
  const fields: any = {};
  if (txt(v.inv)) fields.invoiceNo = txt(v.inv);
  if (txt(v.trans)) fields.transporter = txt(v.trans);
  if (txt(v.lr)) fields.lrNo = txt(v.lr);
  if (order === '__none' || (!order && why)) {
    if (!why) return { err: 'Say why these pieces are not for an order.' };
    fields.noOrderWhy = why;
    return { fields };
  }
  if (order) {
    const o = ORDERS[uc(order)];
    if (!o || o.sku !== sku) return { err: `${uc(order)} has no pieces of ${sku} in the India Store — pick another order, or "not for an order".` };
    fields.orders = [{ orderNo: uc(order), qty }];
    return { fields };
  }
  // Auto: the oldest open order for this SKU
  const first = Object.keys(ORDERS).find(k => ORDERS[k].sku === sku);
  if (!first) return { err: `${sku} has no open order — pick "not for an order" and say why.` };
  fields.orders = [{ orderNo: first, qty }];
  return { fields };
};

/** '' = the issue may go ahead. An issue for a named order is capped by what is kept for it; one for no order may take only what is free. */
const shareRefusal = async (_sql: unknown, rows: any[], wants: { sku: string; qty: number; orders: { orderNo: string; qty: number }[] }[]) => {
  for (const w of wants) {
    const sku = uc(w.sku);
    const named = (w.orders || []).filter(o => KEPT[uc(o.orderNo)] != null);
    for (const o of named) if (o.qty > KEPT[uc(o.orderNo)]) return `Only ${KEPT[uc(o.orderNo)]} piece(s) of ${sku} are kept for ${uc(o.orderNo)}, not ${o.qty}.`;
    if ((w.orders || []).length) continue;
    const held = HELD[sku] || 0, free = stockOf(rows, sku) - held;
    if (w.qty > free) return `${sku} has ${Math.max(0, free)} piece(s) free for this issue, not ${w.qty} (${held} kept for website orders).`;
  }
  return '';
};

/** FBA list make: the lane's share, and the store must hold the pieces (the page's fblCapWhy, in short) */
const makeCheck = async (_sql: unknown, rows: any[], x: { store: string; lane: string; lines: { sku: string; qty: number }[]; mayRepeat: boolean; email: string; nowIso: string }) => {
  const lines: Record<string, any> = {};
  for (const l of x.lines) { const sku = uc(l.sku); lines[sku] = { sku, qty: l.qty + (lines[sku] ? lines[sku].qty : 0), packed: 0 }; }
  for (const line of Object.values<any>(lines)) {
    const share = (SHARE[line.sku] || {})[x.lane] ?? 0, have = stockOf(rows, line.sku);
    if (line.qty > Math.min(share, have)) return { err: `Nothing was saved — ${line.sku} has ${Math.max(0, Math.min(share, have))} piece(s) free for this FBA list, not ${line.qty} (Replenishment asks ${share} by ${x.lane}, the store holds ${have}).` };
  }
  return { lines };
};

/** FBA list ship: the store must still hold exactly the packed pieces */
const shipCheck = async (_sql: unknown, rows: any[], x: { id: string; list: any; qty: Record<string, number> }) => {
  for (const [key, line] of Object.entries<any>(x.list.lines || {})) {
    const q = x.qty[key] || 0;
    if (q > 0 && q > stockOf(rows, line.sku)) return { err: `Not shipped — ${uc(line.sku)}: the India Store has ${Math.max(0, stockOf(rows, line.sku))} piece(s) for this list, not ${q}.` };
  }
  return { orders: {}, split: { back: {}, kept: {} } };
};

/** pieces going back to FBA when a part shipment is undone: no release rules in the lab, so nothing to plan */
const backCheck = async () => ({});

const led = (id: string, o: Record<string, unknown>) => [`pt_fgiLedger/${id}`, { _id: id, ...o }] as const;
const master = (sku: string, o: Record<string, unknown> = {}) => [`pt_masterDB/${sku.toLowerCase()}`, { sku, ...o }] as const;

const seedPairs: (readonly [string, unknown])[] = [
  // master database
  ...['STK-BS-RED', 'STK-HELD', 'STK-PRESS', 'STK-NEW', 'STK-CHG', 'STK-COR', 'STK-OVER', 'STK-RPT', 'STK-REL', 'STK-SCAN', 'STK-WEB', 'STK-FBM', 'STK-FBA', 'STK-FBA2', 'STK-FD'].map(k => master(k)),
  master('STK-PK1', { size: '16x16', subtype: 'Cushion' }), master('STK-PK2'),
  // receive / issue / scan / excel
  led('stk-o1', { txnType: 'OPENING', sku: 'STK-BS-RED', qty: 20, date: '01/11/2026' }),
  led('stk-r1', { txnType: 'RECEIVE', sku: 'STK-BS-RED', qty: 6, orderNo: 'ORD-STK-1', orderSource: 'console', date: '01/12/2026', receivedFrom: 'Press A' }),
  led('stk-o2', { txnType: 'OPENING', sku: 'STK-HELD', qty: 10, date: '01/11/2026' }),
  led('stk-sc-o1', { txnType: 'OPENING', sku: 'STK-SCAN', qty: 10, date: '01/11/2026' }),
  // the store's own ledger: a press row and a transfer waiting to be counted in
  ['pt_pressInventory/stkp1', { id: 'stkp1', sku: 'stk-press', pieces: 100, transferredQty: 22, orderNo: 'ORD-STK-1' }],
  led('stk-t1', { txnType: 'TRANSFER_IN', sku: 'STK-PRESS', qty: 12, fromPress: 'stkp1', confirmed: false }),
  // change: AA 100 + 50 - 120 = 30 on the shelf
  led('stk-c-o1', { txnType: 'OPENING', sku: 'STK-CHG', qty: 100, createdAt: '2026-12-01T00:00:00Z', createdBy: 'a@x.com' }),
  led('stk-c-r1', { txnType: 'RECEIVE', sku: 'STK-CHG', qty: 50, date: '05/12/2026', receivedFrom: 'Press A', orderNo: 'ORD-STK-1', orderSource: 'console', createdAt: '2026-12-05T00:00:00Z', createdBy: 'a@x.com' }),
  led('stk-c-i1', { txnType: 'ISSUE', sku: 'STK-CHG', qty: 120, date: '06/12/2026', issuedFor: 'Shop', createdAt: '2026-12-06T00:00:00Z', createdBy: 'a@x.com' }),
  // correction: two receipts made by the entry person, one with a request waiting
  led('stk-cr-o1', { txnType: 'OPENING', sku: 'STK-COR', qty: 100 }),
  led('stk-cr-r1', { txnType: 'RECEIVE', sku: 'STK-COR', qty: 50, date: '05/12/2026', receivedFrom: 'Press A', orderNo: 'ORD-STK-1', createdAt: '2026-12-05T00:00:00Z', createdBy: 'fgentry@lab.test' }),
  led('stk-cr-r2', { txnType: 'RECEIVE', sku: 'STK-COR', qty: 50, date: '05/12/2026', receivedFrom: 'Press B', orderNo: 'ORD-STK-1', createdAt: '2026-12-05T00:00:00Z', createdBy: 'fgentry@lab.test' }),
  led('stk-cr-i1', { txnType: 'ISSUE', sku: 'STK-COR', qty: 120, date: '06/12/2026', issuedFor: 'Shop', createdBy: 'fgentry@lab.test' }),
  ['pt_fgiCorrReqs/stk-cr-r2', { id: 'stk-cr-r2', status: 'pending', kind: 'edit', change: { qty: '45' }, why: 'typed 50 instead of 45', by: 'fgentry@lab.test', at: '2026-12-08T05:00:00.000Z', sku: 'STK-COR', txnType: 'RECEIVE', qty: 50,
    snapshot: { _id: 'stk-cr-r2', txnType: 'RECEIVE', sku: 'STK-COR', qty: 50, date: '05/12/2026', receivedFrom: 'Press B', orderNo: 'ORD-STK-1', createdBy: 'fgentry@lab.test' } }],
  // received more than ordered, still open for review; and one that was not
  led('stk-ov-a', { txnType: 'RECEIVE', sku: 'STK-OVER', qty: 60, overQty: 10, overOrdered: 50, overReason: 'press sent extra', overStatus: 'open', createdBy: 'fgentry@lab.test' }),
  led('stk-ov-b', { txnType: 'RECEIVE', sku: 'STK-OVER', qty: 5 }),
  // repeat FBA request waiting
  led('stk-rp-o1', { txnType: 'OPENING', sku: 'STK-RPT', qty: 100 }),
  ['pt_fgiSettings/_fbaRepeat/FBAR-STK1', { sku: 'STK-RPT', qty: 40, status: 'waiting', askedBy: 'fgentry@lab.test', askedAt: '2026-12-08T05:00:00Z',
    row: { txnType: 'FBA', sku: 'STK-RPT', qty: 40, issuedFor: 'FBA-SP', createdBy: 'fgentry@lab.test', date: '08/12/2026' } }],
  // release
  led('stk-rl-o1', { txnType: 'OPENING', sku: 'STK-REL', qty: 10 }),
  // web order
  led('stk-w-o1', { txnType: 'OPENING', sku: 'STK-WEB', qty: 10 }),
  // FNSKU labels (also used by the packing scans)
  ['pt_fnskuMap', { n: 3, list: 'X001STK\tSTK-SCAN\nX001PK1\tSTK-PK1\nX001PK2\tSTK-PK2' }],
  // FBA lists
  led('stk-fm-o1', { txnType: 'OPENING', sku: 'STK-FBM', qty: 20, date: '01/11/2026' }),
  led('stk-fa-o1', { txnType: 'OPENING', sku: 'STK-FBA', qty: 20, date: '01/11/2026' }),
  ['pt_fgiSettings/_fbaLists/FBL-stk-open', { account: 'Ridhi FBA', store: 'SP', lane: 'air', status: 'open', by: 'fba@lab.test', at: '2026-12-08T05:00:00.000Z', lines: { 'STK-FBA': { sku: 'STK-FBA', qty: 6, packed: 0 } } }],
  ['pt_fgiSettings/_fbaLists/FBL-stk-packed', { account: 'Ridhi FBA', store: 'SP', lane: 'air', status: 'packed', by: 'fba@lab.test', at: '2026-12-08T05:00:00.000Z', lines: { 'STK-FBA': { sku: 'STK-FBA', qty: 6, packed: 6 } } }],
  ['pt_fgiSettings/_fbaLists/FBL-stk-pkf', { account: 'Ridhi FBA', store: 'SP', lane: 'air', status: 'open', by: 'fba@lab.test', at: '2026-12-08T05:00:00.000Z', lines: { 'STK-FBA': { sku: 'STK-FBA', qty: 4, packed: 0 } } }],
  led('stk-fb2-o1', { txnType: 'OPENING', sku: 'STK-FBA2', qty: 20, date: '01/11/2026' }),
  ['pt_fgiSettings/_fbaListsDone/FBL-stk-done', { account: 'Ridhi FBA', store: 'SP', lane: 'air', status: 'shipped', by: 'fba@lab.test', at: '2026-11-20T05:00:00.000Z', shipment: 'SH-OLD', shipDate: '25/11/2026', shippedAt: '2026-11-25T05:00:00.000Z',
    lines: { 'STK-FBA2': { sku: 'STK-FBA2', qty: 6, packed: 6, shipped: 6 } } }],
  led('FBA-FBL-stk-done-1', { txnType: 'FBA', sku: 'STK-FBA2', qty: 6, date: '25/11/2026', issuedFor: 'Ridhi FBA', fbaShipment: 'SH-OLD', fbaListId: 'FBL-stk-done', fbaAcceptedAt: '2026-11-25T05:00:00.000Z', fbaShippedAt: '2026-11-25T05:00:00.000Z', createdAt: '2026-11-25T05:00:00.000Z' }),
  // FBA dispatch: 10 waiting, 5 accepted
  ['pt_fgiLedger/stk-fd-o', { _id: 'stk-fd-o', txnType: 'OPENING', sku: 'STK-FD', qty: 30, date: '01/11/2026' }],
  ['pt_fgiLedger/stk-fd1', { txnType: 'FBA', sku: 'STK-FD', qty: 10, date: '05/12/2026', issuedFor: 'Ridhi FBA', createdAt: '2026-12-05T05:00:00Z' }],
  ['pt_fgiLedger/stk-fd2', { txnType: 'FBA', sku: 'STK-FD', qty: 5, date: '05/12/2026', issuedFor: 'Ridhi FBA', fbaAcceptedAt: '2026-12-06T05:00:00Z', fbaAcceptedBy: 'fba@lab.test', createdAt: '2026-12-05T05:00:00Z' }],
  // packing lists
  ['rp_packlist/PK-STK1', { id: 'PK-STK1', date: '2026-12-08', invoice: 'INV-STK', title: 'Lab box list', account: 'Ridhi', status: 'progress', pkgWt: 1.5, volDiv: 5000, source: 'lab-file.xlsx', by: 'pack@lab.test', createdAt: '2026-12-08', reqs: [],
    boxes: [{ n: 1, L: 56, W: 43, H: 28, grossWtOverride: '', items: [{ sku: 'STK-PK1', desc: 'Cotton Cushion 16x16', size: '16x16', material: '100% COTTON', qty: 5, perPcsWt: 0.2 }] }] }],
  ['rp_packlist/PK-STK-DONE', { id: 'PK-STK-DONE', date: '2026-12-01', invoice: 'INV-OLD', title: 'Finished list', account: 'Ridhi', status: 'done', pkgWt: 1.5, volDiv: 5000, by: 'pack@lab.test', createdAt: '2026-12-01', reqs: [],
    boxes: [{ n: 1, L: 50, W: 40, H: 30, grossWtOverride: '', items: [{ sku: 'STK-PK1', desc: 'Cotton Cushion 16x16', size: '16x16', material: '100% COTTON', qty: 2, perPcsWt: 0.2 }] }] }],
  ['rp_packlist/PK-FBL-stk-pkf', { id: 'PK-FBL-stk-pkf', date: '2026-12-08', invoice: '', title: 'Scan for FBA list', account: 'Ridhi FBA', status: 'progress', pkgWt: 1.5, volDiv: 5000, by: 'pack@lab.test', src: 'scan', createdAt: '2026-12-08', reqs: [],
    boxes: [], scan: { orders: [], plan: [{ sku: 'STK-FBA', qty: 4 }], planNo: 'FBL-stk-pkf', handoverTo: '', packed: {}, wrong: [], ledgerIds: [], done: false, fbaListId: 'FBL-stk-pkf' } }],
];
const seed: Record<string, unknown> = Object.fromEntries(seedPairs);

const FG = 'Finished Goods';
const FBA = 'FBA lists and dispatch';
const PK = 'Packing lists';

export const stockGroup: Group = {
  people: [
    { email: 'fgentry@lab.test', label: 'Finished goods entry person (can add stock entries)', perms: { fgiEntry: true } },
    { email: 'fgedit@lab.test', label: 'Finished goods editor (can edit finished goods)', perms: { fgiEdit: true } },
    { email: 'fbarep@lab.test', label: 'FBA repeat approver', perms: { fbaRepeatApprove: true } },
    { email: 'fba@lab.test', label: 'FBA team (FBA Dispatch section)', perms: { replTabs: ['fba'] } },
    { email: 'fbaboss@lab.test', label: 'FBA team, second person (not the list maker)', perms: { replTabs: ['fba'] } },
    { email: 'pack@lab.test', label: 'Packing list person (Packing List tab)', perms: { replTabs: ['pack'] } },
  ],
  seed,
  deps: {
    fgEntry: { recvOrderCheck, outOrderCheck, shareRefusal, fbaListsOn: async () => false },
    fbaLists: { makeCheck, shipCheck, backCheck },
  },
  presets: [
    /* ---- the store's own ledger ---- */
    { g: FG, t: 'Send from press to the store', a: 'fg-transfer-to-store', who: 'admin@lab.test', d: 'Press row stkp1 has 78 pieces left of STK-PRESS. Send 40: a transfer waits in the store to be counted in, the press row remembers 62 gone.',
      b: { requestId: '{rid}', picks: [{ id: 'stkp1', qty: 40 }], remarks: 'first lot' } },
    { g: FG, t: 'Send from press — more than is left', a: 'fg-transfer-to-store', who: 'admin@lab.test', d: 'Only 78 pieces are left on that press row; 91 is refused with the figure, nothing written.',
      b: { requestId: '{rid}', picks: [{ id: 'stkp1', qty: 91 }] } },
    { g: FG, t: 'Send from press — not an admin', a: 'fg-transfer-to-store', who: 'fgedit@lab.test', d: 'Sending from press is admin only. The finished goods editor is refused.',
      b: { requestId: '{rid}', picks: [{ id: 'stkp1', qty: 5 }] } },
    { g: FG, t: 'Count a transfer in', a: 'fg-count-transfer', who: 'fgedit@lab.test', d: '12 pieces were sent (transfer stk-t1); 12 counted. The transfer is confirmed and a receipt marker is written.',
      b: { requestId: '{rid}', op: 'count', id: 'stk-t1', counted: 12, remarks: 'counted at the store' } },
    { g: FG, t: 'Count a transfer in — count does not match', a: 'fg-count-transfer', who: 'fgedit@lab.test', d: '12 were sent, 11 counted. Must be refused: find the difference first.',
      b: { requestId: '{rid}', op: 'count', id: 'stk-t1', counted: 11 } },
    { g: FG, t: 'Send a transfer back to press', a: 'fg-count-transfer', who: 'fgedit@lab.test', d: 'Wrong colour: send transfer stk-t1 back. The 12 pieces return to the press row (22 → 10 sent).',
      b: { requestId: '{rid}', op: 'back', id: 'stk-t1', remarks: 'wrong colour' } },
    { g: FG, t: 'Count a transfer in — no right', a: 'fg-count-transfer', who: 'fgentry@lab.test', d: 'Counting in needs "Can edit finished goods". An entry-only person is refused.',
      b: { requestId: '{rid}', op: 'count', id: 'stk-t1', counted: 12 } },
    { g: FG, t: 'Opening stock', a: 'fg-opening-stock', who: 'fgedit@lab.test', d: 'STK-NEW gets 45 pieces and a miscount correction takes 2 off STK-BS-RED (it has 26).',
      b: { requestId: '{rid}', lines: [{ sku: 'stk-new', qty: 45 }, { sku: 'STK-BS-RED', qty: -2 }], remarks: 'Dec stock count' } },
    { g: FG, t: 'Opening stock — SKU not in the master', a: 'fg-opening-stock', who: 'fgedit@lab.test', d: 'STK-NOPE is not in the master database. Refused, nothing written.',
      b: { requestId: '{rid}', lines: [{ sku: 'STK-NOPE', qty: 5 }] } },
    { g: FG, t: 'Opening stock — correction below zero', a: 'fg-opening-stock', who: 'fgedit@lab.test', d: 'STK-PRESS has nothing counted in (its transfer is still waiting). A −3 correction would leave it at −3: refused.',
      b: { requestId: '{rid}', lines: [{ sku: 'STK-PRESS', qty: -3 }] } },

    /* ---- stock entry: receive and issue ---- */
    { g: FG, t: 'Receive against an order', a: 'fg-stock-entry', who: 'fgentry@lab.test', d: '4 pieces of STK-BS-RED from Press for order ORD-STK-1 (asks 10, 6 already in). One RECEIVE row, shelf 26 → 30.',
      b: { requestId: '{rid}', type: 'RECEIVE', sku: 'stk-bs-red', qty: 4, date: '{today}', who: 'Press', orderNo: 'ORD-STK-1', orderPick: 'console' } },
    { g: FG, t: 'Receive more than ordered, no reason', a: 'fg-stock-entry', who: 'fgentry@lab.test', d: '6 more would make 12 against an order of 10. Must be refused until a reason is typed (then it saves, flagged for review).',
      b: { requestId: '{rid}', type: 'RECEIVE', sku: 'STK-BS-RED', qty: 6, date: '{today}', who: 'Press', orderNo: 'ORD-STK-1', orderPick: 'console' } },
    { g: FG, t: 'Issue to a customer (order Auto)', a: 'fg-stock-entry', who: 'fgentry@lab.test', d: '5 pieces of STK-BS-RED go to Customer A; the order check deals them to ORD-STK-1. One ISSUE row with the invoice and LR.',
      b: { requestId: '{rid}', type: 'ISSUE', sku: 'STK-BS-RED', qty: 5, date: '{today}', who: 'Customer A', order: '', inv: 'INV-77', trans: 'VRL', lr: 'LR9' } },
    { g: FG, t: 'Issue "not for an order" — store share', a: 'fg-stock-entry', who: 'fgentry@lab.test', d: 'STK-HELD has 10, 6 kept for website orders: only 4 are free. Issuing 5 with no order is refused in the share rule\'s words.',
      b: { requestId: '{rid}', type: 'ISSUE', sku: 'STK-HELD', qty: 5, date: '{today}', who: 'Studio', order: '__none', why: 'sample' } },

    /* ---- change and remove ---- */
    { g: FG, t: 'Edit a receipt (pieces and note)', a: 'fg-change', who: 'fgedit@lab.test', d: 'STK-CHG holds 30. Receipt stk-c-r1 changes 50 → 60 with a note: only the changed fields are written, what it was is kept, shelf reads 40.',
      b: { op: 'edit', id: 'stk-c-r1', qty: 60, remarks: 'recount' } },
    { g: FG, t: 'Edit a receipt — would go below zero', a: 'fg-change', who: 'fgedit@lab.test', d: 'Taking that receipt from 50 to 10 would leave STK-CHG at −10. Refused with the shelf figure.',
      b: { op: 'edit', id: 'stk-c-r1', qty: 10 } },
    { g: FG, t: 'Delete an issue', a: 'fg-change', who: 'fgedit@lab.test', d: 'Delete the 120-piece issue stk-c-i1 (it was a mistake). STK-CHG goes from 30 to 150.',
      b: { op: 'delete', ids: ['stk-c-i1'] } },
    { g: FG, t: 'Delete opening stock — would go below zero', a: 'fg-change', who: 'fgedit@lab.test', d: 'Deleting the 100-piece opening would leave STK-CHG at −70 because pieces have already left. Refused.',
      b: { op: 'delete', ids: ['stk-c-o1'] } },
    { g: FG, t: 'Correct a SKU count', a: 'fg-change', who: 'fgedit@lab.test', d: 'The ledger says 30, the physical count is 25: a −5 adjustment is written with the reason, plus a re-order level and tag.',
      b: { op: 'sku-edit', requestId: '{rid}', sku: 'stk-chg', count: 25, reason: 'physical count', reorder: 10, tag: 'Listed' } },

    /* ---- correction requests ---- */
    { g: FG, t: 'Ask for a correction', a: 'fg-correction', who: 'fgentry@lab.test', d: 'The entry person made receipt stk-cr-r1 and asks for 50 → 45. A request waits for approval; the entry stays as it is.',
      b: { op: 'ask', id: 'stk-cr-r1', kind: 'edit', why: 'typed 50 instead of 45', change: { qty: 45 } } },
    { g: FG, t: 'Ask for a correction — an editor edits directly', a: 'fg-correction', who: 'fgedit@lab.test', d: 'Somebody who can edit finished goods does not ask, they edit. Refused.',
      b: { op: 'ask', id: 'stk-cr-r1', kind: 'edit', why: 'typed 50 instead of 45', change: { qty: 45 } } },
    { g: FG, t: 'Approve a correction', a: 'fg-correction', who: 'fgedit@lab.test', d: 'A request to change receipt stk-cr-r2 from 50 to 45 is waiting. Approving applies it through the edit rules and records the answer.',
      b: { op: 'approve', id: 'stk-cr-r2' } },
    { g: FG, t: 'Approve a correction — no right', a: 'fg-correction', who: 'fgentry@lab.test', d: 'The person who asked cannot approve their own request: answering needs "Can edit finished goods".',
      b: { op: 'approve', id: 'stk-cr-r2' } },

    /* ---- received more than ordered: review ---- */
    { g: FG, t: 'Review a receipt above its order', a: 'fg-over-review', who: 'fgedit@lab.test', d: 'Receipt stk-ov-a came in 10 above its order. Mark it reviewed: three review fields are written, the pieces stay in stock.',
      b: { id: 'stk-ov-a' } },
    { g: FG, t: 'Review a receipt — it was not above its order', a: 'fg-over-review', who: 'fgedit@lab.test', d: 'Receipt stk-ov-b has no extra pieces. Refused.',
      b: { id: 'stk-ov-b' } },
    { g: FG, t: 'Review a receipt — no right', a: 'fg-over-review', who: 'fgentry@lab.test', d: 'Reviewing needs "Can edit finished goods". Refused.',
      b: { id: 'stk-ov-a' } },

    /* ---- repeat FBA requests ---- */
    { g: FG, t: 'Approve a repeat FBA request', a: 'fg-fba-repeat', who: 'fbarep@lab.test', d: 'STK-RPT went to FBA in the past week and 40 more are asked for. The store holds 100: approved, the movement is written in the requester\'s name.',
      b: { op: 'approve', id: 'FBAR-STK1' } },
    { g: FG, t: 'Reject a repeat FBA request', a: 'fg-fba-repeat', who: 'fbarep@lab.test', d: 'Too soon after the last dispatch: reject with a reason the requester will see.',
      b: { op: 'reject', id: 'FBAR-STK1', reason: 'too soon after the last dispatch' } },
    { g: FG, t: 'Repeat FBA request — not the approver', a: 'fg-fba-repeat', who: 'fgedit@lab.test', d: 'Only the FBA repeat approver or an admin decides. A finished goods editor is refused.',
      b: { op: 'approve', id: 'FBAR-STK1' } },
    { g: FG, t: 'Repeat FBA request — already gone', a: 'fg-fba-repeat', who: 'fbarep@lab.test', d: 'There is no request FBAR-NOPE (decided or removed). Refused in words.',
      b: { op: 'reject', id: 'FBAR-NOPE', reason: 'x' } },

    /* ---- release held pieces ---- */
    { g: FG, t: 'Release held pieces', a: 'fg-release', who: 'admin@lab.test', d: 'An admin lets 4 pieces of STK-REL (held for website orders) go to FBA, with a reason. One release record, stamped with who and when.',
      b: { requestId: '{rid}', sku: 'stk-rel', pieces: 4, reason: 'wholesale buyer waiting' } },
    { g: FG, t: 'Release held pieces — SKU never moved', a: 'fg-release', who: 'admin@lab.test', d: 'STK-NONE has no movements in the store. Refused.',
      b: { requestId: '{rid}', sku: 'STK-NONE', pieces: 4, reason: 'check' } },
    { g: FG, t: 'Release held pieces — not an admin', a: 'fg-release', who: 'fgedit@lab.test', d: 'Release is admin only. Refused.',
      b: { requestId: '{rid}', sku: 'STK-REL', pieces: 4, reason: 'wholesale buyer waiting' } },

    /* ---- scanning ---- */
    { g: FG, t: 'Scan out an FNSKU label', a: 'fg-scan', who: 'fgentry@lab.test', d: 'Label X001STK is STK-SCAN. Issue 3 to Shop; one scanned ISSUE row, dealt to order ORD-STK-2.',
      b: { op: 'scan', batchId: '{rid}', type: 'ISSUE', date: '{today}', who: 'Shop', lines: [{ code: 'X001STK', qty: 3 }] } },
    { g: FG, t: 'Scan — unknown code', a: 'fg-scan', who: 'fgentry@lab.test', d: 'X999ZZZ is neither a SKU nor in the FNSKU list. The whole batch is refused.',
      b: { op: 'scan', batchId: '{rid}', type: 'ISSUE', date: '{today}', who: 'Shop', lines: [{ code: 'STK-SCAN', qty: 1 }, { code: 'X999ZZZ', qty: 1 }] } },
    { g: FG, t: 'Scan in — more than the order, no reason', a: 'fg-scan', who: 'fgentry@lab.test', d: 'Receive 6 STK-BS-RED against ORD-STK-1 (asks 10, 6 in): 2 over with no reason. Refused.',
      b: { op: 'scan', batchId: '{rid}', type: 'RECEIVE', date: '{today}', orderNo: 'ORD-STK-1', orderPick: 'console', lines: [{ code: 'STK-BS-RED', qty: 6 }] } },
    { g: FG, t: 'Replace the FNSKU list', a: 'fg-scan', who: 'fgentry@lab.test', d: 'Two new label codes replace the list of three (a list never shrinks past half without confirmation; 2 of 3 is fine).',
      b: { op: 'fnsku', lines: [{ fnsku: 'X001STK', sku: 'STK-SCAN' }, { fnsku: 'X002STK', sku: 'STK-HELD' }], src: 'pasted' } },

    /* ---- Excel sheets ---- */
    { g: FG, t: 'Receive from an Excel sheet', a: 'fg-excel', who: 'fgentry@lab.test', d: 'Two sheet rows of STK-BS-RED against ORD-STK-1 (2 then 1): the second row sees the first, 6+2+1 is still within 10. Both saved together.',
      b: { requestId: '{rid}', type: 'RECEIVE', fileName: 'in.xlsx', rows: [{ line: 2, sku: 'stk-bs-red', qty: '2', who: 'Press A', orderNo: 'ORD-STK-1', pick: 'Order Console' }, { line: 3, sku: 'STK-BS-RED', qty: 1, who: 'Press A', orderNo: 'ORD-STK-1' }] } },
    { g: FG, t: 'Receive from Excel — bad rows', a: 'fg-excel', who: 'fgentry@lab.test', d: 'Line 3 has a SKU not in the master, line 4 is over the order with no reason. Nothing is written; both lines are named.',
      b: { requestId: '{rid}', type: 'RECEIVE', rows: [{ line: 2, sku: 'STK-BS-RED', qty: 1, who: 'P', orderNo: 'ORD-STK-1' }, { line: 3, sku: 'NOPE-9', qty: 1, who: 'P', orderNo: 'ORD-STK-1' }, { line: 4, sku: 'STK-BS-RED', qty: 5, who: 'P', orderNo: 'ORD-STK-1' }] } },
    { g: FG, t: 'Issue from an Excel sheet', a: 'fg-excel', who: 'fgentry@lab.test', d: 'One sheet row: 3 pieces of STK-BS-RED to Shop, order dealt Auto to ORD-STK-1. One ISSUE row marked "excel".',
      b: { requestId: '{rid}', type: 'ISSUE', fileName: 'out.xlsx', rows: [{ line: 2, sku: 'STK-BS-RED', qty: 3, who: 'Shop' }] } },
    { g: FG, t: 'Issue from Excel — store share', a: 'fg-excel', who: 'fgentry@lab.test', d: 'One row issues 5 STK-HELD "not for an order": only 4 are free (6 kept for website orders). The whole sheet is refused.',
      b: { requestId: '{rid}', type: 'ISSUE', rows: [{ line: 2, sku: 'STK-HELD', qty: 5, who: 'Studio', noOrderWhy: 'sample' }] } },

    /* ---- Shopify website order from kept pieces ---- */
    { g: FG, t: 'Issue for a Shopify web order', a: 'fg-custom-issue', who: 'fgentry@lab.test', d: 'Order SHP-8123 keeps 4 pieces of STK-WEB (store holds 10). Issue 3: one ISSUE row naming the order.',
      b: { requestId: '{rid}', orderNo: 'shp-8123', sku: 'stk-web', pcs: 3, note: 'wholesale' } },
    { g: FG, t: 'Issue for a web order — more than kept', a: 'fg-custom-issue', who: 'fgentry@lab.test', d: 'Only 4 pieces are kept for SHP-8123; asking 5 is refused by the store-share rule.',
      b: { requestId: '{rid}', orderNo: 'SHP-8123', sku: 'STK-WEB', pcs: 5 } },
    { g: FG, t: 'Issue for a web order — no right', a: 'fg-custom-issue', who: 'nobody@lab.test', d: 'Needs "Can add stock entries" (or edit, or admin). Refused.',
      b: { requestId: '{rid}', orderNo: 'SHP-8123', sku: 'STK-WEB', pcs: 2 } },

    /* ---- FBA lists ---- */
    { g: FBA, t: 'Make an FBA list', a: 'fba-list', who: 'fba@lab.test', d: 'Ridhi FBA by Air asks 6 STK-FBM (Replenishment allows 6, the store holds 20). An open list is written.',
      b: { op: 'make', requestId: '{rid}', account: 'Ridhi FBA', lane: 'air', lines: [{ sku: 'stk-fbm', qty: 6 }] } },
    { g: FBA, t: 'Make an FBA list — more than the lane\'s share', a: 'fba-list', who: 'fba@lab.test', d: '7 pieces by Air when Replenishment allows 6. Refused in words, nothing saved.',
      b: { op: 'make', requestId: '{rid}', account: 'Ridhi FBA', lane: 'air', lines: [{ sku: 'STK-FBM', qty: 7 }] } },
    { g: FBA, t: 'Pack an FBA list', a: 'fba-list', who: 'fba@lab.test', d: 'List FBL-stk-open wants 6 STK-FBA; 5 are packed in the boxes. The list becomes "packed"; no stock moves.',
      b: { op: 'pack', id: 'FBL-stk-open', packed: { 'STK-FBA': 5 }, packId: 'PK-LAB-1' } },
    { g: FBA, t: 'Ship a packed FBA list', a: 'fba-list', who: 'fba@lab.test', d: 'List FBL-stk-packed has 6 packed. Ship as SH-LAB-1: one FBA movement (accepted and shipped), the list moves to the finished ones.',
      b: { op: 'ship', id: 'FBL-stk-packed', shipment: 'SH-LAB-1', packed: { 'STK-FBA': 6 } } },
    { g: FBA, t: 'Ship an FBA list that is not packed', a: 'fba-list', who: 'fba@lab.test', d: 'List FBL-stk-open has nothing packed. Must be refused: pack it first.',
      b: { op: 'ship', id: 'FBL-stk-open', shipment: 'SH-LAB-2' } },
    { g: FBA, t: 'Cancel an FBA list', a: 'fba-list', who: 'fba@lab.test', d: 'The maker (fba@) cancels FBL-stk-open: it moves to the finished ones as cancelled, its pieces are free again.',
      b: { op: 'cancel', id: 'FBL-stk-open' } },
    { g: FBA, t: 'Cancel an FBA list — not the maker', a: 'fba-list', who: 'fbaboss@lab.test', d: 'Only the person who made the list or an admin may cancel it. The second FBA person is refused.',
      b: { op: 'cancel', id: 'FBL-stk-open' } },
    { g: FBA, t: 'Undo an FBA shipment', a: 'fba-list', who: 'fba@lab.test', d: 'Shipment SH-OLD of list FBL-stk-done is undone: its FBA movement is deleted and the list is packed again.',
      b: { op: 'undo', id: 'FBL-stk-done' } },

    /* ---- FBA dispatch ---- */
    { g: FBA, t: 'Accept an FBA dispatch', a: 'fba-dispatch', who: 'fba@lab.test', d: 'Dispatch stk-fd1 (10 pieces) is waiting. The FBA team accepts it.',
      b: { op: 'accept', ids: ['stk-fd1'] } },
    { g: FBA, t: 'Accept — already accepted', a: 'fba-dispatch', who: 'fba@lab.test', d: 'Dispatch stk-fd2 is accepted already: nothing to do, refused with "left alone".',
      b: { op: 'accept', ids: ['stk-fd2'] } },
    { g: FBA, t: 'Accept — not the FBA team', a: 'fba-dispatch', who: 'nobody@lab.test', d: 'Only the FBA Dispatch section (or an admin). Refused.',
      b: { op: 'accept', ids: ['stk-fd1'] } },
    { g: FBA, t: 'Ship an FBA dispatch', a: 'fba-dispatch', who: 'fba@lab.test', d: 'Ship stk-fd1 as SH-LAB-3 today. It is accepted and shipped in one step.',
      b: { op: 'ship', requestId: '{rid}', items: [{ id: 'stk-fd1', shipment: 'SH-LAB-3', date: '{today}' }], note: 'box 3' } },
    { g: FBA, t: 'Ship an FBA dispatch — date in the future', a: 'fba-dispatch', who: 'fba@lab.test', d: 'A ship date in 2030 is refused: pick today or an earlier day.',
      b: { op: 'ship', requestId: '{rid}', items: [{ id: 'stk-fd1', shipment: 'SH-LAB-3', date: '2030-01-01' }] } },
    { g: FBA, t: 'Return an FBA dispatch to the store', a: 'fba-dispatch', who: 'fba@lab.test', d: 'Not going to Amazon: 4 of the 10 pieces of stk-fd1 come back to the store as an FBA return row.',
      b: { op: 'return', requestId: '{rid}', ids: ['stk-fd1'], reason: 'not in plan', qty: 4 } },
    { g: FBA, t: 'Undo an acceptance', a: 'fba-dispatch', who: 'fba@lab.test', d: 'Dispatch stk-fd2 was accepted by mistake: undo takes it back to waiting.',
      b: { op: 'undo', id: 'stk-fd2' } },

    /* ---- packing lists ---- */
    { g: PK, t: 'Import a packing list from a file', a: 'packing-lists', who: 'pack@lab.test', d: 'A file with one box of 5 STK-PK1. A new list is saved with its box, and the weight 0.2 kg is learned for the SKU.',
      b: { requestId: '{rid}', op: 'import', learn: { 'STK-PK1': 0.2 }, list: { date: '2026-12-09', invoice: 'INV-LAB-1', title: 'Lab import', account: 'Ridhi', source: 'lab-new.xlsx',
        boxes: [{ n: 1, L: 56, W: 43, H: 28, items: [{ sku: 'STK-PK1', qty: 5, perPcsWt: 0.2 }] }] } } },
    { g: PK, t: 'Import the same file twice', a: 'packing-lists', who: 'pack@lab.test', d: 'The same file and invoice are already saved as "Lab box list". Refused unless a second list is meant (duplicateOk).',
      b: { requestId: '{rid}', op: 'import', list: { date: '2026-12-09', invoice: 'INV-STK', title: 'Again', account: 'Ridhi', source: 'lab-file.xlsx',
        boxes: [{ n: 1, items: [{ sku: 'STK-PK1', qty: 5 }] }] } } },
    { g: PK, t: 'Scan pieces into a box', a: 'packing-lists', who: 'pack@lab.test', d: 'Into box 2 of PK-STK1: label X001PK2 (STK-PK2) twice and the SKU STK-PK1 three times. A new box appears; the list is changed, not rewritten.',
      b: { requestId: '{rid}', op: 'scan', id: 'PK-STK1', box: 2, lines: [{ code: 'X001PK2', n: 2 }, { code: 'STK-PK1', n: 3 }] } },
    { g: PK, t: 'Scan into a Completed list', a: 'packing-lists', who: 'pack@lab.test', d: 'PK-STK-DONE is Completed and takes no more scans. Refused: open it again first.',
      b: { requestId: '{rid}', op: 'scan', id: 'PK-STK-DONE', box: 1, lines: [{ code: 'STK-PK1', n: 1 }] } },
    { g: PK, t: 'Scan more than the FBA list has', a: 'packing-lists', who: 'pack@lab.test', d: 'PK-FBL-stk-pkf is packed for an FBA list that wants 4 STK-FBA. Scanning 5 is refused, nothing saved.',
      b: { requestId: '{rid}', op: 'scan', id: 'PK-FBL-stk-pkf', box: 1, lines: [{ code: 'STK-FBA', n: 5 }] } },
    { g: PK, t: 'Scan for an FBA list', a: 'packing-lists', who: 'pack@lab.test', d: 'Scan 3 STK-FBA into the box of the FBA list\'s packing list: the box is saved and the FBA list\'s "packed" figure follows.',
      b: { requestId: '{rid}', op: 'scan', id: 'PK-FBL-stk-pkf', box: 1, lines: [{ code: 'STK-FBA', n: 3 }] } },
    { g: PK, t: 'Mark a packing list Completed', a: 'packing-lists', who: 'pack@lab.test', d: 'PK-STK1 goes from In progress to Completed.',
      b: { requestId: '{rid}', op: 'status', id: 'PK-STK1', status: 'done' } },
    { g: PK, t: 'Save learned weights', a: 'packing-lists', who: 'pack@lab.test', d: 'STK-PK2 weighs 0.35 kg a piece; the weight master keeps it with a description.',
      b: { requestId: '{rid}', op: 'weights', weights: { 'STK-PK2': 0.35 }, meta: { 'STK-PK2': { desc: 'Cotton cushion cover', size: '18x18' } } } },
    { g: PK, t: 'Delete a packing list', a: 'packing-lists', who: 'pack@lab.test', d: 'PK-STK1 is deleted. Doing it twice is not an error.',
      b: { requestId: '{rid}', op: 'delete', id: 'PK-STK1' } },
    { g: PK, t: 'Import a list — no right', a: 'packing-lists', who: 'nobody@lab.test', d: 'This account has no Packing List tab and no finished goods rights. Refused.',
      b: { requestId: '{rid}', op: 'import', list: { invoice: 'INV-X', source: 'x.xlsx', boxes: [{ n: 1, items: [{ sku: 'STK-PK1', qty: 1 }] }] } } },
  ],
};
