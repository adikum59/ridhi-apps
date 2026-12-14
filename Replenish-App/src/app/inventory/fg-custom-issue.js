/* ================= FINISHED GOODS: ISSUE A CUSTOM ORDER FROM THE PIECES KEPT FOR IT =================
 * Ravi, 2 Dec: "if the product is available in the finished goods and alloted for the custom product it can be issued from there
 * only so that order can be fulfilled from there only". The box behind a Custom figure (fg-store-alloc.js) gets an Issue button on
 * each order its stock is counted for. The store has no save of its own: each kind of order is completed through the save its own
 * screen uses (ordFromStockWrite), so the screens can never disagree —
 *   Shopify / Online (SHP-, ONL-): the SHP board's "From stock" (shpbStockWrite) — the issue row, the line told the pieces came
 *                                  from stock, shipping handed them. Orders older than the board's start date too.
 *   every other order:             the Order Console's "complete from stock" (ordStockWrite) — the issue row, the line credited
 *                                  with what it still had to make.
 *   Shopify website order not on the order book (Ravi, 3 Dec: SHP-8123 and others the held Shopify figure counts for Custom):
 *                                  no line to complete, so ONE issue row naming the order (fgcWebWrite); the held figure counts it
 *                                  against the order. Packing and dispatch stay with shipping. Not in production, so no question.
 * Who: store staff with "Can add stock entries" or "Can edit finished goods", and admins (fgiCanEntry) — Ravi's choice, 2 Dec.
 * How many: at most what the box counts for that order; the save reads the stock again and checks it before it writes.
 *
 * ALREADY IN PRODUCTION (Ravi, 3 Dec): an order the floor has started — cloth given out for it, or pieces cut, printed, with a
 * karigar, back or pressed — and not made in full would be made twice if the store also gives it pieces. Its work is read fresh
 * when Issue is pressed and again at the save. Only an admin may go on (Ravi's choice); the issue row then says so in its reason.
 * Anybody else is told to ask an admin.
 *
 * WHEN SOMETHING GOES WRONG: loud, to the user — every refusal of the save it uses, a production check that cannot be read, and
 * nothing is saved. A hand-over refused after the pieces left the store is said as a note (shpbHandOverFailed) and the issue
 * stands: Accept on the line finishes it. */
const FGC_REASON = 'Finished Goods — issued for a Custom order';
const FGC_REASON_IN_PRODUCTION = FGC_REASON + ' while it was in production (an admin went on)';
const FGC_IN_PRODUCTION_ASK = 'This order is currently in production (not yet completed) and is being fulfilled from the finished goods inventory. Do you want to continue?';

/** The open order-book line a Custom order's pieces are for, or null (website orders with no details, a line closed since). */
function fgcLineOf(orderNo, sku) {
  const no = obUC(orderNo), key = shpHoldKey(sku);
  return ordLines().find(l => l.orderNo === no && shpHoldKey(l.sku) === key && fgaIsOpen(l)) || null;
}

/** The Issue button of one order of the box, or '' when it cannot be issued here. o: a row of fgaCustomOrders. */
function fgcIssueButton(sku, o) {
  if (!fgiCanEntry() || !(o.counted > 0) || !(fgcLineOf(o.no, sku) || o.web)) return '';
  return `<button type="button" data-fgcissue="${esc(obUC(sku))}" data-fgcorder="${esc(o.no)}" data-fgcpcs="${o.counted}"`
    + `${o.web ? ' data-fgcweb="1"' : ''} style="width:auto;padding:2px 10px;font-size:12px" title="Give these pieces to ${esc(o.no)}">Issue ${nf(o.counted)}</button>`;
}

/** What issuing does for this kind of order, in one sentence. */
const fgcWhatHappens = l => (l.web
  ? 'The store gives the pieces up for this Shopify order and takes them off its Custom count. Packing and dispatch stay with shipping.'
  : ordIsMto(l.orderNo)
    ? 'The store gives the pieces up, the order counts them as made, and shipping is handed them to accept.'
    : 'The store gives the pieces up, and the Order Console counts any the order still had to make as made.');
const fgcArticle = l => { const m = fgiMaster(l.sku); return [l.sku, m.subtype || m.articleType, m.color, m.size].filter(Boolean).join(' · '); };

/** Issue pressed: the order's work read fresh, the in-production question when it is started, then the Issue window.
 *  A Shopify website order (web) is on no order-book line, so the floor has not started it: its window opens at once. */
async function fgcIssueOpen(sku, orderNo, most, web) {
  if (web && !fgcLineOf(orderNo, sku)) return fgcIssueForm({ orderNo: obUC(orderNo), sku: obUC(sku), web: true }, { most, inProduction: false });
  const read = await fgcWorkRead(orderNo, sku);
  if (read.err) return ptOpenDialog({ title: 'Issue for ' + obUC(orderNo), subtitle: read.err });
  const l = read.line;
  if (!l) return ptOpenDialog({ title: 'Issue for ' + obUC(orderNo), subtitle: `${obUC(orderNo)} has no open line for ${obUC(sku)} any more — press Refresh.` });
  const work = fgcWorkStarted(l, read.cloth);
  if (!work.length) return fgcIssueForm(l, { most, inProduction: false });
  fgcInProductionAsk(l, work, () => fgcIssueForm(l, { most, inProduction: true }));
}

/** The question for an order the floor has started. Only an admin gets Continue. go: opens the Issue window. */
function fgcInProductionAsk(l, work, go) {
  const ask = { title: l.orderNo + ' is in production', subtitle: fgcArticle(l), note: FGC_IN_PRODUCTION_ASK + ' Done so far: ' + work.join(', ') + '.' };
  if (!ME.admin) return ptOpenDialog(Object.assign(ask, { msg: 'Only an admin can issue stock for an order in production. Ask an admin to press Issue.' }));
  ptOpenDialog(Object.assign(ask, { saveLabel: 'Continue', onSave: () => { setTimeout(go, 0); return ''; } }));   // after this window has closed
}

/** The Issue window. ask: { most: pieces the box counted for the order, inProduction: an admin chose to go on }. */
function fgcIssueForm(l, ask) {
  ptOpenDialog({
    title: 'Issue for ' + l.orderNo,
    subtitle: fgcArticle(l),
    note: `${nf(ask.most)} piece(s) in stock are counted for this order. ` + fgcWhatHappens(l),
    fields: [{ key: 'pcs', label: 'Pieces', type: 'number', step: 1, min: 1, value: ask.most }, { key: 'note', label: 'Note (optional)', value: '' }],
    saveLabel: 'Issue them',
    onSave: v => fgcIssueSave(l, v, ask),
  });
}

/** '' when issued, else why not (nothing saved). ask: as fgcIssueForm's. */
async function fgcIssueSave(l, v, ask) {
  if (!fgiCanEntry()) return FGI_NO_ENTRY;
  const pcs = fgigPieces(v.pcs);
  if (!(pcs >= 1)) return FGIG_PIECES_WHY;
  if (pcs > ask.most) return `Only ${nf(ask.most)} piece(s) in stock are counted for ${l.orderNo}. Issue fewer.`;
  const stop = l.web ? '' : await fgcStillAllowed(l, ask); if (stop) return stop;
  const write = l.web ? fgcWebWrite : ordFromStockWrite;
  const err = await write(l, { pcs, note: v.note, reason: ask.inProduction ? FGC_REASON_IN_PRODUCTION : FGC_REASON });
  if (!err) renderFgi();
  return err;
}

/** The store gives pieces to a Shopify website order that is not on the order book: ONE issue row naming the order, which the held
 *  figure counts against it (shpHoldIssued). The same checks as every stock-out save. '' when saved, else why not (nothing saved). */
async function fgcWebWrite(l, v) {
  const pcs = v.pcs;   // already a whole number of 1 or more: fgcIssueSave checked it
  const unread = await fgiStockReread(); if (unread) return unread;
  const short = fgiOutCheck(l.sku, pcs, 'ISSUE', 0); if (short) return short;
  const kept = fgaIssueRefusal([{ sku: l.sku, qty: pcs, orders: [{ orderNo: l.orderNo, qty: pcs }] }]); if (kept) return kept;
  const d = new Date(), p2 = x => String(x).padStart(2, '0');
  const issue = { _id: fgiNewId('ISS'), txnType: 'ISSUE', sku: l.sku, qty: pcs, date: p2(d.getDate()) + '/' + p2(d.getMonth() + 1) + '/' + d.getFullYear(),
    issuedFor: 'Shopify order ' + l.orderNo, reason: v.reason, remarks: String(v.note || '').trim(), shpOrderNo: l.orderNo, createdAt: d.toISOString(), createdBy: ME.email };
  try {
    const lost = await fgigIssue(issue, fgigRowSaves(issue, () => ptPatch({ ['pt_fgiLedger/' + issue._id]: issue })));
    if (lost) return lost;
  } catch (x) { return `Not saved: ${l.orderNo} · ${l.sku} (${x.message || x})`; }
  FGI.rows = (FGI.rows || []).concat(issue);
  return '';
}
/** The production check again, just before the save: '' = go ahead, else why not. */
async function fgcStillAllowed(l, ask) {
  const read = await fgcWorkRead(l.orderNo, l.sku);
  if (read.err) return read.err;
  if (!read.line || !fgcWorkStarted(read.line, read.cloth).length) return '';
  if (!ask.inProduction) return `${l.orderNo} went into production since this window opened. Close it and press Issue again.`;
  return ME.admin ? '' : 'Only an admin can issue stock for an order in production.';
}

/** What the floor has done on a line not made in full, in words; [] = not in production. l: an ordLines row; cloth: the
 *  fabricReady mark of its demand (set when its RFD challan is made), or null. */
function fgcWorkStarted(l, cloth) {
  if (!(l.pendingMake > 0)) return [];   // made in full: completed, not in production
  const pressed = Math.max(0, (+l.pressed || 0) - Math.min(+l.qty || 0, +l.fromStock || 0));   // pieces from stock count as pressed
  return [cloth && 'cloth given out' + (cloth.vendor ? ' to ' + cloth.vendor : ''),
    l.cut > 0 && `${nf(l.cut)} cut`, l.printed > 0 && `${nf(l.printed)} printed`, l.issued > 0 && `${nf(l.issued)} with karigars`,
    l.received > 0 && `${nf(l.received)} back from karigars`, pressed > 0 && `${nf(pressed)} pressed`].filter(Boolean);
}
/** The order's line as the registers stand now, and the cloth given out for it: { line, cloth } or { err }. */
async function fgcWorkRead(orderNo, sku) {
  try {
    const [cloth] = await Promise.all([ptGetFresh('pt_flowDemand/' + flowKey(orderNo, sku) + '/fabricReady'), ...['ob', 'cut', 'base', 'press'].map(ptReadReg)]);
    return { line: fgcLineOf(orderNo, sku), cloth: cloth || null };
  } catch (e) {
    console.warn(`[Finished Goods] could not check whether ${obUC(orderNo)} · ${obUC(sku)} is in production:`, e);
    return { err: `Could not check whether ${obUC(orderNo)} is in production (${e.message || e}). Nothing was issued — check the connection and try again.` };
  }
}

if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('[data-fgcissue]'); if (!b) return;
  e.preventDefault();
  fgcIssueOpen(b.getAttribute('data-fgcissue'), b.getAttribute('data-fgcorder'), parseInt(b.getAttribute('data-fgcpcs'), 10) || 0, b.hasAttribute('data-fgcweb'));
});
