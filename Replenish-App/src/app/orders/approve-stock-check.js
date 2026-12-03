/* ================= APPROVING A SALES ORDER: THE ARTICLE IS ALREADY IN FINISHED GOODS =================
 * Ravi, 3 Dec: when an order goes into the Order Console for an article Finished Goods already holds, say so before production
 * is told to make it: "This article already exists in inventory. You can fulfill this order from there." Asked at Approve, the
 * moment a sales order's lines go into the order book, for the SKUs that approval adds. The stock is read again first, and only
 * the pieces the store could give this order count (fgaFreeForNewOrder: not kept for FBA lists or older Custom orders).
 *   Approve and fulfil from stock — approve, then one window with a pieces box per SKU. Each is completed through the save its
 *                                     order uses (ordFromStockWrite), the same as Finished Goods and the Order Console.
 *   Approve only                  — approve as before; production makes it.
 *   Cancel                        — nothing approved; back to the review.
 * Fulfil is offered to those who may issue on Finished Goods (fgiCanEntry) or complete from stock on the Order Console
 * (ordStockCan); anybody else gets Approve only, and the pop-up says to ask the store.
 *
 * WHEN SOMETHING GOES WRONG: loud. Stock that cannot be read stops the approval with a sentence (nothing saved; try again) — Ravi
 * asked for the check before every approval. A fulfil save that is refused stops there, says which SKUs were issued, and a second
 * press issues only the ones left. */
const SO_STOCK_SAYS = 'This article already exists in inventory. You can fulfill this order from there.';
const SO_STOCK_REASON = 'Sales order approved — fulfilled from ready stock';

/** Approve pressed on the review window: the stock pop-up when an article the approval adds is in Finished Goods, else approve. */
async function soApproveAsk(id) {
  if (!soCanApprove()) return SO_NO_APPROVE;
  const o = (SOX.rows || []).find(x => x._id === id); if (!o) return 'That order is gone.';
  const form = soApproveForm(), { lines, err } = soApproveLines(o, form);
  if (err) return err;
  const unread = await soStockRead(); if (unread) return unread;
  const found = soStockFound(o, lines);
  if (!found.length) return soApproveRun(id, form);
  setTimeout(() => soStockAsk(o, form, found), 0);   // after the review window has closed
  return '';
}

/** The ledger as it is now. '' = read, else the sentence to show (nothing approved). */
async function soStockRead() {
  const unread = await fgiStockReread(); if (unread) return unread;
  if (fgaOn() || lineHoldOn()) return '';   // fgiStockReread has just read it
  try { FGI.rows = ptList(await ptGet('pt_fgiLedger')); return ''; }
  catch (e) {
    console.warn('[Approve] Finished Goods could not be read for the stock check:', e);
    return `Nothing was approved — Finished Goods could not be read to check the stock (${e.message || e}). Check the connection and press Approve again.`;
  }
}

/** The SKUs the approval adds that the store could give pieces of: [{ sku, qty, free }], free never above qty. */
function soStockFound(o, lines) {
  return soBookAdds(o, lines).map(x => Object.assign({}, x, { free: Math.min(x.qty, fgaFreeForNewOrder(x.sku, o._id)) })).filter(x => x.free > 0);
}

/** The pop-up. form: the review window's values, kept for the approval and for Cancel. */
function soStockAsk(o, form, found) {
  const canFulfil = fgiCanEntry() || ordStockCan();
  const approveOnly = () => soApproveRun(o._id, form);
  ptOpenDialog({
    title: 'Already in Finished Goods',
    subtitle: `${o._id} · ${nf(found.length)} article${found.length === 1 ? '' : 's'} in stock`,
    note: SO_STOCK_SAYS + (canFulfil ? '' : ' Approve it, then ask the store to issue it from Finished Goods.'),
    html: soStockTable(found),
    saveLabel: canFulfil ? 'Approve and fulfil from stock' : 'Approve only',
    onSave: canFulfil ? () => soStockApproveFulfil(o, form, found) : approveOnly,
    alt: canFulfil ? { label: 'Approve only', run: approveOnly } : null,
    onCancel: () => soStockBack(o._id, form),
  });
}
const soStockTable = found => '<table class="xl" style="font-size:12.5px"><thead><tr><th style="text-align:left">SKU</th>'
  + '<th class="num">On this order</th><th class="num">In Finished Goods for it</th></tr></thead><tbody>'
  + found.map(x => `<tr><td style="text-align:left">${esc(x.sku)}</td><td class="num">${nf(x.qty)}</td><td class="num" style="font-weight:700">${nf(x.free)}</td></tr>`).join('')
  + '</tbody></table>';

/** Cancel: the review window again, as it was filled in. */
function soStockBack(id, form) {
  soReview(id);
  if ($('sor_mode')) { $('sor_mode').value = form.mode; $('sor_date').value = form.date; $('sor_remarks').value = form.remarks; }
}

async function soStockApproveFulfil(o, form, found) {
  const err = await soApproveRun(o._id, form);
  if (err) return err;
  setTimeout(() => soStockFulfilOpen(o._id, found), 0);   // after the pop-up has closed
  return '';
}

/** The fulfil window: a pieces box per SKU, filled with what the store could give. */
function soStockFulfilOpen(orderNo, found) {
  const left = new Map(found.map(x => [x.sku, x]));   // SKUs not issued yet: a second press after a refusal issues only these
  ptOpenDialog({
    title: 'Fulfil ' + orderNo + ' from stock',
    subtitle: 'Approved. The store gives these pieces up and the order counts them as made.',
    fields: found.map(x => ({ key: x.sku, label: `${x.sku} (up to ${nf(x.free)})`, type: 'number', step: 1, min: 0, max: x.free, value: x.free })),
    saveLabel: 'Issue from stock',
    onSave: v => soStockFulfilSave(orderNo, left, v),
  });
}

/** Each SKU issued in turn; '' when all are, else what was issued and why the rest was not. left: shrinks as SKUs are issued. */
async function soStockFulfilSave(orderNo, left, v) {
  const issued = [];
  for (const x of [...left.values()]) {
    const pcs = parseInt(v[x.sku], 10) || 0;
    const why = pcs > 0 ? await soStockIssueOne(orderNo, x, pcs) : '';
    if (why) return soStockStopped(issued, x.sku + ': ' + why);
    left.delete(x.sku);
    if (pcs > 0) issued.push(`${x.sku} (${nf(pcs)})`);
  }
  return '';
}
/** One SKU of the order issued from stock: '' when saved, else why not. */
async function soStockIssueOne(orderNo, x, pcs) {
  if (pcs > x.free) return `only ${nf(x.free)} piece(s) can be given to ${orderNo}.`;
  const l = ordLines().find(r => r.orderNo === obUC(orderNo) && r.sku === x.sku);
  if (!l) return 'not on the order book yet — press Refresh, then complete it from stock on the Order Console.';
  return ordFromStockWrite(l, { pcs, note: '', reason: SO_STOCK_REASON });
}
const soStockStopped = (issued, why) => (issued.length ? 'Issued: ' + issued.join(', ') + '. ' : '') + 'Stopped at ' + why + ' Press Issue again for the rest.';
