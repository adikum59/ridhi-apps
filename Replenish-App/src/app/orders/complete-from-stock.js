/* ================= COMPLETE A SALES-TEAM ORDER LINE FROM READY STOCK =================
 *
 * Ravi, 29 Oct: "koi inventory production store me already ready h to usko jo sales team se order aaya h usko direct production store se fulfil kar
 * saku ... manually order complete kar saku". An open line of a sales / B2B / Amazon order (not a Shopify or Online one — the SHP board does the
 * same for those) can be completed by hand, in full or in part, from pieces already made and held in the India store (Finished Goods):
 *   - the store gives them up: an ISSUE row in pt_fgiLedger naming the order,
 *   - the line is credited: stockDone (+ stockLog) on its order-book row, so the pieces count as made AND pressed and the line stops asking
 *     the floor for them. The issue row goes first and is checked against other PCs (fg-issue-guard.js); the credit is then ADDED to the
 *     line's own count in the database, so two PCs completing pieces of one line both count. If the credit cannot be saved the issue row is
 *     taken away again, so the store never gives up pieces the line does not know about.
 * Cut, issued, received, QC and press registers are never touched.
 * Finished Goods issues a Custom order through the same write (inventory/fg-custom-issue.js, Ravi 2 Dec). There an order whose pieces
 * were already made can be issued too: the issue row carries all the pieces, the line is credited only with what it still owed.
 * So does "Approve and fulfil from stock" on a sales order (orders/approve-stock-check.js, Ravi 3 Dec). */
const ordStockCan = () => !spIsVendor() && !!(ME.admin || (ME.tabs || []).indexOf('ord') >= 0);
const ordStockRows = (orderNo, sku) => (PTG.ob || []).filter(r => r && obUC(r.orderNo) === obUC(orderNo) && obUC(r.sku) === obUC(sku));
/** What the store could still give this line: never more than the line still owes. */
const ordStockOwed = l => Math.max(0, (+l.qty || 0) - Math.max(+l.made || 0, +l.pressed || 0));   // made and pressed already include what came from stock

/** The Order Console's button: only what the line still owes. */
async function ordStockSave(l, v) {
  if (!ordStockCan()) return 'Completing a line from stock needs the Order Console.';
  const owed = ordStockOwed(l);
  if (parseInt(v.pcs, 10) > owed) return `Only ${nf(owed)} piece(s) of this line are still owed.`;
  return ordStockWrite(l, v);
}

/** The store gives up v.pcs pieces for the line, and the line is credited with as many as it still owed.
 *  v: { pcs, note, reason? }. '' when saved, else why not (nothing saved). */
async function ordStockWrite(l, v) {
  if (ordIsMto(l.orderNo)) return 'Shopify and Online lines are completed from the SHP board or by shipping.';
  const pcs = parseInt(v.pcs, 10);
  if (!(pcs > 0)) return 'Type how many pieces come from stock.';
  const unread = await fgiStockReread(); if (unread) return unread;
  const short = fgiOutCheck(obUC(l.sku), pcs, 'ISSUE', 0); if (short) return short;
  const kept = typeof fgaIssueRefusal === 'function' ? fgaIssueRefusal([{ sku: l.sku, qty: pcs, orders: [{ orderNo: l.orderNo, qty: pcs }] }]) : ''; if (kept) return kept;
  const rows = ordStockRows(l.orderNo, l.sku), row = rows[0], key = row && (row.id || row._key);
  if (!key) return 'Its order-book row is gone — press Refresh.';
  const now = new Date().toISOString(), d = new Date(), p2 = x => String(x).padStart(2, '0');
  const issue = { _id: fgiNewId('ISS'), txnType: 'ISSUE', sku: obUC(l.sku), qty: pcs, date: p2(d.getDate()) + '/' + p2(d.getMonth() + 1) + '/' + d.getFullYear(),
    issuedFor: 'Order ' + l.orderNo, reason: v.reason || 'Order Console — completed from ready stock', remarks: String(v.note || '').trim(), stockForOrder: l.orderNo, createdAt: now, createdBy: ME.email };
  try {
    const lost = await fgigIssue(issue, fgigRowSaves(issue, () => ptPatch({ ['pt_fgiLedger/' + issue._id]: issue })));
    if (lost) return lost;
  } catch (x) { return 'Not saved: ' + (x.message || x); }
  const credited = await ordStockCredit(key, Math.min(pcs, ordStockOwed(l)), issue);
  if (credited.err) return credited.err;
  FGI.rows = (FGI.rows || []).concat(issue);
  PTG.ob = (PTG.ob || []).map(r => (r && (r.id || r._key) === key ? Object.assign({}, r, credited.lineNow) : r));
  if (typeof renderOrd === 'function') { try { renderOrd(); } catch (e) { /* the next draw shows it */ } }
  return '';
}
const ORD_STOCK_TRIES = 4;
/** The line is credited with `credit` pieces made from stock: { lineNow } for the screen's copy of the line, or { err } (the issue row
 *  is then taken away again). A credit of 0 changes nothing. */
async function ordStockCredit(key, credit, issue) {
  if (!credit) return { lineNow: {} };
  const path = 'pt_orderBook/' + key;
  try {
    const stockDone = await ordStockAdd(path + '/stockDone', credit);
    const stockLog = await ordStockLog(path + '/stockLog', credit, issue);
    return { lineNow: Object.assign({ stockDone }, stockLog ? { stockLog } : {}) };
  } catch (x) { return { err: await fgigGiveBack(issue, 'Not saved: ' + (x.message || x) + '.') }; }
}
/** Adds to the pieces-from-stock count of a line where it lives: the new total is only written if nobody else added since it was
 *  read, and read again if somebody did. */
async function ordStockAdd(path, credit) {
  for (let i = 0; i < ORD_STOCK_TRIES; i++) {
    const seen = await ptGetFresh(path), total = (parseInt(seen, 10) || 0) + credit;
    if (!(await ptCas(path, seen, total))) return total;
  }
  throw new Error('another PC kept changing this line — try again');
}
/** The line's trail of pieces taken from stock (the last 20). Only a trail: when it cannot be saved the credit stands, with a
 *  console line, and null is returned. */
async function ordStockLog(path, credit, issue) {
  try {
    const had = await ptGetFresh(path);
    const log = (Array.isArray(had) ? had.slice(-19) : []).concat([{ qty: credit, at: issue.createdAt, by: ME.email, fgi: issue._id, note: issue.remarks }]);
    await ptPatch({ [path]: log });
    return log;
  } catch (e) { console.warn(`[from stock] the log line of ${issue.stockForOrder} was not saved, the credit stands:`, e); return null; }
}
/** Any order line completed from stock through the save its own screen uses: Shopify / Online through the SHP board's
 *  "From stock" (shpbStockWrite), every other order through ordStockWrite. Finished Goods and the stock pop-up at Approve call this. */
async function ordFromStockWrite(l, v) {
  return (ordIsMto(l.orderNo) ? shpbStockWrite : ordStockWrite)(l, v);
}
async function ordStockOpen(key) {
  const [no, sku] = String(key).split('|'), l = ordLines().find(x => x.orderNo === obUC(no) && x.sku === obUC(sku));
  if (!l) return;
  const msg = t => { if ($('odMsg')) { $('odMsg').className = 'err'; $('odMsg').textContent = t; } };
  if (!ordStockCan()) return msg('Completing a line from stock needs the Order Console.');
  try { if (!Array.isArray(FGI.rows)) FGI.rows = ptList(await ptGet('pt_fgiLedger')); } catch (e) { return msg('Could not read the India store: ' + (e.message || e)); }
  const have = Math.max(0, Math.floor(fgiOf(l.sku).current)), owed = ordStockOwed(l), top = Math.min(have, owed), who = l.orderNo + ' · ' + l.sku;
  if (!(top > 0)) return ptOpenDialog({ title: 'From stock — ' + who, subtitle: have > 0 ? 'Nothing more of this line is owed.' : `${l.sku} has no pieces in the India store, so nothing can be completed from stock.` });
  ptOpenDialog({ title: 'Complete from ready stock — ' + who, subtitle: `${nf(have)} piece(s) of ${l.sku} in the India store · this line is still owed ${nf(owed)}. The store gives the pieces up and the line counts them as made.`,
    fields: [{ key: 'pcs', label: 'Pieces from stock', type: 'number', step: 1, min: 1, max: top, value: top }, { key: 'note', label: 'Note (optional)', value: '' }],
    saveLabel: 'Complete from stock', onSave: v => ordStockSave(l, v) });
}
if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('click', e => {
  const a = e.target.closest && e.target.closest('[data-ordstock]'); if (!a) return;
  e.preventDefault(); e.stopPropagation(); ordStockOpen(a.getAttribute('data-ordstock'));
}, true);
