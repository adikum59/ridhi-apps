/* ==== FROM PRODUCTION TO SHIPPING (Ravi, 2026-09-28) ====
 * Nobody presses "hand over" any more. What production has PRESSED on a Shopify line and the shipping team has not yet
 * taken is ready, and it shows in the Production bucket under "From production" by itself. The shipping team fills in
 * how many actually arrived and accepts: that is kept on the line (handedQty, and a log of every receipt), and once the
 * whole line is in it is handed over — the same handedAt the Order Console has always read. */
/* ==== MAKE TO ORDER (Ravi, 2026-10-05) ====
 * "PRODUCTION KE LIYE SHOPIFY KE ORDERS MAKE TO ORDER HOTE H … PRODUCTION OPEN DATE SE 5 WORKING DAY ME ORDER FULFILL KRKE
 * DENA PRODUCTION KA KAM H". Shopify (SHP-) and Online (ONL-) orders are made to order: a line is open until production
 * hands it to shipping, and it is due 5 working days (Monday–Saturday; Sunday off) after it was opened in production. */
const MTO_DAYS = 5;
const ordIsMto = no => /^(SHP|ONL)-/.test(String(no || ''));
const mtoDate = iso => { const q = String(iso || '').split('-').map(Number); return new Date(q[0], q[1] - 1, q[2]); };
const mtoIso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const mtoShow = iso => { if (!iso) return ''; const d = mtoDate(iso); return d.getDate() + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]; };
/** The day n working days after iso — Sundays are not counted. */
function mtoAddWorkDays(iso, n) {
  const d = mtoDate(iso);
  for (let k = 0; k < n;) { d.setDate(d.getDate() + 1); if (d.getDay() !== 0) k++; }
  return mtoIso(d);
}
/** Working days after fromIso up to and including toIso; 0 when toIso is not later. */
function mtoWorkDaysAfter(fromIso, toIso) {
  if (!fromIso || !toIso || !(toIso > fromIso)) return 0;
  const d = mtoDate(fromIso);
  let k = 0;
  for (let guard = 0; mtoIso(d) < toIso && guard < 4000; guard++) { d.setDate(d.getDate() + 1); if (d.getDay() !== 0) k++; }
  return k;
}
const mtoLateDays = due => mtoWorkDaysAfter(due, dToday());

function shpReadyLines() {
  let lines; try { lines = ordLines(); } catch (e) { return []; }
  return lines.filter(l => ordIsMto(l.orderNo) && !l.handedAt && !l.shopDoneAt).map(l => {
    const sp = (typeof spOf === 'function' ? spOf(l.orderNo, l.sku) : null) || {};
    const got = Number(sp.handedQty) || 0, made = Math.min(l.qty, Number(l.pressed) || 0);
    return { key: l.orderNo + '|' + l.sku, l, orderNo: l.orderNo, sku: l.sku, shop: l.shopOrderNo || l.orderNo, qty: l.qty, made, got, ready: Math.max(0, made - got) };
  }).filter(x => x.ready > 0).sort((a, b) => String(a.l.orderDate || '').localeCompare(String(b.l.orderDate || '')) || a.key.localeCompare(b.key));
}
/** The shipping team takes the goods: whoever works the Shopify tab, anybody who records production, an admin. */
const shpCanReceive = () => !spIsVendor() && !!(ME.admin || ptCanEdit() || ME.shpAccOnly || ME.shpBoardOnly || (ME.tabs || []).indexOf('shopify') >= 0);
/** items: [{ orderNo, sku, qty }] — what arrived. More than a line still owes refuses the whole save (28 Nov: 9 of 8 was saved
 *  as 8 without a word). */
async function shpReceive(items) {
  if (!shpCanReceive()) return 'Taking goods from production needs the Shopify tab.';
  return shpReceiveWrite(items);
}
/** The hand-over itself, for a screen that has already checked who may make it (Finished Goods issuing a Custom order, 2 Dec). */
async function shpReceiveWrite(items) {
  const now = new Date().toISOString(), upd = {};
  let n = 0, over = '';
  (items || []).forEach(it => {
    const line = (ordLines() || []).find(l => l.orderNo === obUC(it.orderNo) && l.sku === obUC(it.sku));
    if (!line) return;
    const key = spKey(line.orderNo, line.sku), was = spOf(line.orderNo, line.sku) || { orderNo: line.orderNo, sku: line.sku };
    const have = Number(was.handedQty) || 0;
    const q = Number(it.qty) || 0, owed = Math.max(0, line.qty - have);
    if (!(q > 0)) return;
    if (q > owed || !Number.isInteger(q)) { over = over || `${line.sku} on ${line.orderNo}: ${q} typed, ${owed} still to come, in whole pieces. Nothing was saved.`; return; }
    const got = have + q;
    const log = (Array.isArray(was.handLog) ? was.handLog.slice(-19) : []).concat([{ qty: q, at: now, by: ME.email }]);
    upd['pt_shopProd/' + key] = Object.assign({}, was, { handedQty: got, handLog: log }, got >= line.qty ? { handedAt: now, handedBy: ME.email } : {});
    n++;
  });
  if (over) return wpRefuse(over);
  if (!n) return 'Put in how many arrived.';
  try { await ptPatch(upd); } catch (e) { return 'Not saved: ' + (e.message || e); }
  PTG.shopProd = Object.assign({}, PTG.shopProd || {});
  Object.keys(upd).forEach(k => { PTG.shopProd[k.slice('pt_shopProd/'.length)] = upd[k]; });
  ORD_IX = {};
  return '';
}

/* ==== HANDED OVER — THE REGISTER (agreed with Ravi, 2026-10-03: "kis din shipping ko kya diya") ====
 * One row per hand-over, newest first. Nothing new is typed: a receipt the shipping team accepted in the bucket is
 * already on the line's handLog ({ qty, at, by }), and the Order Console's Completed button hands the whole line over
 * at once (handedAt · handedBy) with no log — whatever the log does not account for went then.
 * "By" is the Order Console's (production pressing Completed); "Accepted by" is the shipping team's own receipt. */
const shpStoreOfSku = sku => ((typeof ordBrandOf === 'function' ? ordBrandOf(sku) : '') === 'CPC' || /^CPC/i.test(String(sku || '')) ? 'CPC' : 'Ridhi');
function shpHandRegister() {
  let lines; try { lines = ordLines(); } catch (e) { return []; }
  const out = [];
  lines.forEach(l => {
    if (!ordIsMto(l.orderNo)) return;
    const sp = (typeof spOf === 'function' ? spOf(l.orderNo, l.sku) : null) || {};
    const log = (Array.isArray(sp.handLog) ? sp.handLog : []).filter(e => e && Number(e.qty) > 0);
    const row = (at, pcs, by, acc, how, i) => out.push({ key: l.orderNo + '|' + l.sku + '|' + i, at: at || '', day: ptIsoDate(at) || '', ms: ptDtMs(at) || 0,
      orderNo: l.orderNo, sku: l.sku, shop: l.shopOrderNo || l.orderNo, shopOrderId: String(l.shopOrderId || ''), store: shpStoreOfSku(l.sku),
      item: [l.articleSubtype || l.articleType || l.itemName, l.color, l.size].filter(Boolean).join(' · '), img: l.shopImg || '',
      pcs, by: String(by || ''), acceptedBy: String(acc || ''), how, qty: l.qty, lineDone: !!l.handedAt, shopDoneAt: l.shopDoneAt || '', shopDoneWhy: l.shopDoneWhy || '' });
    let logged = 0;
    log.forEach((e, i) => { const q = Math.round(Number(e.qty)); logged += q; row(e.at, q, '', e.by, 'accepted', i); });
    /* The log keeps the last 20 receipts; a line handed over through the bucket that is short of its log is an older
     * receipt that fell off, still the shipping team's. With no log at all it was the Completed button. */
    if (l.handedAt && logged < l.qty) {
      if (log.length) row(l.handedAt, l.qty - logged, '', l.handedBy, 'accepted', 'old');
      else row(l.handedAt, l.qty - logged, l.handedBy, '', 'console', 'all');
    }
  });
  return out.sort((a, b) => b.ms - a.ms || a.key.localeCompare(b.key));
}
/** Shopify's word on an order: the Order Console's read of both stores, else the Shopify tab's own fetch. */
function shpShopWord(id) {
  id = String(id || '');
  if (!id) return null;
  const t = typeof ordShopTrkOf === 'function' ? ordShopTrkOf(id) : null;
  if (t) return t;
  const r = (typeof SO_ALL_ROWS !== 'undefined' && Array.isArray(SO_ALL_ROWS) ? SO_ALL_ROWS : []).find(x => x && String(x.id) === id);
  return r ? { ff: String(r.ff || 'unfulfilled').toLowerCase(), trk: r.trk || [], trkCo: r.trkCo || '', trkUrl: r.trkUrl || '', cancelledAt: r.cancelledAt || '' } : null;
}
/** Shipped, cancelled, still with shipping, or not known yet — for one register row. */
function shpHandShip(h) {
  const w = shpShopWord(h.shopOrderId);
  const trk = w ? (w.trk || []) : [];
  if (h.shopDoneAt) {
    const gone = /^(cancelled|refunded)$/.test(h.shopDoneWhy);
    return { state: gone ? 'cancelled' : 'shipped', word: typeof SHP_DONE_TXT === 'function' ? SHP_DONE_TXT(h.shopDoneWhy) : 'Fulfilled by shipping team', trk, w };
  }
  if (!w) return { state: 'unknown', word: 'Shopify not read yet', trk, w };
  if (w.cancelledAt) return { state: 'cancelled', word: 'Cancelled on Shopify', trk, w };
  if (/^ful/.test(w.ff)) return { state: 'shipped', word: 'Shipped', trk, w };
  return { state: 'waiting', word: /^partial/.test(w.ff) ? 'Part shipped' : 'Not shipped', trk, w };
}
/** Today, this week (Sunday on, as the reports count it) and what is handed over but has not left. */
function shpHandTotals(rows) {
  const today = dToday();
  const wk = typeof repWeekStart === 'function' ? (d => repWkIso(repWeekStart(new Date(d[0], d[1] - 1, d[2]).getTime())))(today.split('-').map(Number)) : today;
  const t = { todayPcs: 0, todayN: 0, weekPcs: 0, weekN: 0, waitPcs: 0, waitLines: 0, unknown: 0 };
  const lines = new Set(), unk = new Set();
  (rows || []).forEach(h => {
    if (h.day === today) { t.todayPcs += h.pcs; t.todayN++; }
    if (h.day && h.day >= wk) { t.weekPcs += h.pcs; t.weekN++; }
    const s = shpHandShip(h).state;
    if (s === 'waiting') { t.waitPcs += h.pcs; lines.add(h.orderNo + '|' + h.sku); }
    if (s === 'unknown') unk.add(h.orderNo + '|' + h.sku);
  });
  t.waitLines = lines.size; t.unknown = unk.size; t.weekFrom = wk;
  return t;
}
const SHP_HAND_COLS = ['Date', 'Time', 'Shopify order', 'Order no', 'Store', 'SKU', 'Item', 'Pcs', 'By (Order Console)', 'Accepted by (shipping)', 'How', 'Line complete', 'Shopify status', 'Tracking'];
function shpHandSheetRows(rows) {
  return [SHP_HAND_COLS].concat((rows || shpHandRegister()).map(h => {
    const s = shpHandShip(h);
    return [h.day, String(h.at || '').slice(11, 16), h.shop, h.orderNo, h.store, h.sku, h.item, h.pcs, ordWho(h.by), ordWho(h.acceptedBy),
      h.how === 'console' ? 'Completed in Order Console' : 'Accepted from the bucket', h.lineDone ? 'yes' : 'no', s.word, (s.trk || []).join(', ')];
  }));
}

/** A line with pieces still to make is closed only by an admin who says why (28 Nov: "Completed" closed 2 of 3). Returns
 *  { err } when it stays open, else {} or { short } to keep on the record. */
function spShortClose(line) {
  const done = spNum(line && line.pressed), want = spNum(line && line.qty);
  if (!line || done >= want) return {};
  const left = `${line.sku}: only ${nf(done)} of ${nf(want)} piece(s) are done`;
  if (!ME.admin) return { err: left + '. Finish the rest, or ask an admin to close it short.' };
  const why = String(prompt(left + ' on ' + line.orderNo + '. To close it short, say why:') || '').trim();
  return why ? { short: { done, of: want, why, by: ME.email, at: new Date().toISOString() } } : { err: left + '. Not closed — no reason was given.' };
}

async function spHandover(orderNo, sku, on) {
  if (!ptCanEdit()) return PT_NO_EDIT;
  let short = null;
  const key = spKey(orderNo, sku);
  const was = spOf(orderNo, sku);
  if (on) {
    const line = (ordLines() || []).find(l => obUC(l.orderNo) === obUC(orderNo) && obUC(l.sku) === obUC(sku));
    /* NOTHING IS HANDED OVER THAT WAS NEVER MADE. Otherwise the one act that closes a line would
     * also be the way to make work disappear without doing it. */
    /* The LINE's figures, not the record's counters: a karigar-issued line keeps its received and
     * pressed in Base Data and the press register, and only a quilt keeps them on the record. */
    /* The line's figures — registers, plus a quilt's old counters (ordLinesBuild takes the larger). */
    const recv = line ? spNum(line.received) : spNum(was && was.received);
    const pressed = line ? spNum(line.pressed) : spNum(was && was.pressed);
    if (!(recv > 0)) {
      return 'Nothing has been received against this line yet, so there is nothing to hand over.';
    }
    if (pressed < recv) {
      return `${nf(recv - pressed)} piece(s) have not passed QC yet. Record the QC first, or say how many really are going.`;
    }
    const asked = spShortClose(line);
    if (asked.err) return asked.err;
    short = asked.short || null;
  }
  const rec = Object.assign({}, was || { orderNo: obUC(orderNo), sku: obUC(sku) }, on
    ? { handedAt: new Date().toISOString(), handedBy: ME.email }
    : { handedAt: '', handedBy: '' }, short || (was && was.shortClose) ? { shortClose: short } : {});   // an undo or a full hand-over clears an old note
  try { await ptPut('pt_shopProd/' + key, rec); }
  catch (e) { return 'Not saved: ' + (e.message || e); }
  PTG.shopProd = PTG.shopProd || {};
  PTG.shopProd[key] = rec;
  ORD_IX = {};
  renderOrd();
  return '';
}

function ordLines() {
  const ob = PTG.ob || [], base = PT.base || [], cut = PT.cut || [], press = PTG.press || [];
  const mdbSrc = PTG.mdb || [];
  /* The QC checks too (2026-10-05): a QC pass is made now, so a check saved must move the line. */
  const qcSrc = (typeof QC !== 'undefined' && QC.checks) || PTG.qc || [];
  if (ORD_IX.rows && ORD_IX.ob === ob && ORD_IX.obN === ob.length
      && ORD_IX.mdb === mdbSrc && ORD_IX.mdbN === mdbSrc.length
      && ORD_IX.base === base && ORD_IX.baseN === base.length
      && ORD_IX.cut === cut && ORD_IX.cutN === cut.length
      && ORD_IX.press === press && ORD_IX.pressN === press.length
      && ORD_IX.qc === qcSrc && ORD_IX.qcN === qcSrc.length
      /* The hand-overs and a quilt's old counters live on pt_shopProd — a changed record must move the line. */
      && ORD_IX.sp === (PTG.shopProd || null)
      /* …and the Custom SKUs list (15 Nov): lines built before it arrived read a custom SKU as "not known — cutting required"
       * (CPCFP011-24, an embroidery placemat, showed Cut on the SHP board) and kept that until something else changed. */
      && ORD_IX.cust === ((typeof MDBX !== 'undefined' && MDBX.custom) || null)) return ORD_IX.rows;
  const out = ordLinesBuild();
  ORD_IX = { ob, obN: ob.length, base, baseN: base.length, cut, cutN: cut.length,
    press, pressN: press.length, mdb: mdbSrc, mdbN: mdbSrc.length, qc: qcSrc, qcN: qcSrc.length, sp: PTG.shopProd || null,
    cust: (typeof MDBX !== 'undefined' && MDBX.custom) || null, rows: out };
  return out;
}
function ordLinesBuild() {
  const byKey = {};
  (PTG.ob || []).forEach(r => {
    const no = obUC(r.orderNo), sku = obUC(r.sku);
    if (!no || !sku) return;
    const k = no + '|' + sku;
    const e = byKey[k] || (byKey[k] = Object.assign({ orderNo: no, sku, qty: 0, orderDate: r.orderDate || '',
      src: r.src || '', addedMs: 0 }, obWhat(r), {
      // Where an order line came from, when it came from a Shopify order that had to be made.
      shopOrderNo: r.shopOrderNo || '', shopOrderId: r.shopOrderId || '', adjId: r.adjId || '',
      shopImg: r.shopImg || '', packs: 0, pcsPer: 1, shopDoneAt: '', shopDoneWhy: '', shopSays: '', shopSaysAt: '',
      /* WHAT THE ORDER CALLED IT (2026-09-26): a B2B custom SKU is in no master, so its article is blank — the name
       * and material the order came in with are what say what it is. */
      itemName: r.itemName || ordCustomName(r.sku), material: r.material || '' }));
    /* COMPLETED BY THE SHIPPING TEAM (2026-09-26): Shopify says the parcel went (or never will). */
    if (r.shopDoneAt) { e.shopDoneAt = r.shopDoneAt; e.shopDoneWhy = r.shopDoneWhy || 'fulfilled'; }
    /* WHAT SHOPIFY SAYS about a line still open — told, never acted on. */
    if (r.shopSays) { e.shopSays = r.shopSays; e.shopSaysAt = r.shopSaysAt || ''; }
    /* SENT BACK BY PPC (flow/flow-back.js): the newest word on any row of the line. */
    if (r.ppcBack && r.ppcBack.at && (!e.ppcBack || String(r.ppcBack.at) > String(e.ppcBack.at))) e.ppcBack = r.ppcBack;
    /* WHEN IT WAS PUT ON THE BOOK — the newest first on screen. */
    { const ms = ptDtMs(r.openedAt || r.uploadedAt); if (ms > e.addedMs) e.addedMs = ms; }
    /* OPENED IN PRODUCTION — the first time any row of the line was put on the book; the 5 working days run from here. */
    { const d = ptIsoDate(r.openedAt || r.uploadedAt) || pdIso(r.orderDate); if (d && (!e.openIso || d < e.openIso)) e.openIso = d; }
    /* PIECES, not packs. A Shopify line keeps what the customer ordered alongside, so the screen can
     * say "1 pack of 2" rather than leave somebody wondering where the second piece came from. */
    e.qty += obPieces(r);
    e.fromStock = (e.fromStock || 0) + (parseInt(r.stockDone, 10) || 0);   // pieces completed from ready stock (orders/complete-from-stock.js)
    if (obIsShop(r)) { e.packs += obShopUnits(r); e.pcsPer = e.packs ? Math.round(e.qty / e.packs) : 1; }
    if (!e.orderDate && r.orderDate) e.orderDate = r.orderDate;
  });
  return Object.values(byKey).map(l => {
    /* ONLY A SHOPIFY QUILT KEEPS ITS OWN COUNTERS. Everything else is issued to a named karigar and
     * read from the registers — cutting data, Base Data, press inventory.
     *
     * This used to be "any Shopify line with a record of its own", and assigning a printer writes that
     * record. So putting a printer on a line hid every karigar issue booked for it and showed counters
     * nobody fills in any more. The record still carries the printer and the handovers; it just no
     * longer decides the figures, unless the line is a quilt. */
    /* A PRINTER CAN BE PUT ON ANY LINE — a sales order or a B2B order is block printed the same way
     * a Shopify one is. The handover to shipping and a quilt's own counters stay Shopify's. */
    const sp0 = spOf(l.orderNo, l.sku);
    /* MADE TO ORDER (Shopify and Online, 2026-10-05): the hand-over to shipping is theirs. A quilt's own counters stay Shopify's. */
    const mto = ordIsMto(l.orderNo);
    const shp0 = mto ? sp0 : null;
    /* QUILTS FLOW FROM THE REGISTERS TOO (Ravi, 2026-10-05: "Q.C, ISSUE, RECEIVED YE JOB WORK SE FLOW HONA CHAHIYE").
     * Cutting Data, Job Work and QC are read for every line. A quilt's old counters (the quilt form, 18 Sep – 5 Oct:
     * 269 cut, 268 issued, 249 received, none of it in the registers) still count — the larger of the two per
     * stage, never the sum — so that work does not vanish; the form is closed and new quilt work goes in Job Work. */
    const sp = l.src === 'SHP' && shp0 && spIsQuilt(l) ? shp0 : null;
    const own = k => (sp ? spNum(sp[k]) : 0);
    const cut = Math.max(own('cut'), obCutQty(l.orderNo, l.sku));
    const pressed = Math.max(own('pressed'), obPressQty(l.orderNo, l.sku));
    // Issued is the gross that went out, not the allowance figure — this screen reports work done,
    // it does not re-derive the cap.
    /* Was a full pass over Base Data for every order line — 1,669 rows × 1,300 lines. */
    const b = obBaseIndex().get(obKeyOf(l.orderNo, l.sku));
    const issued = Math.max(own('issued'), b ? b.issued : 0);
    const received = Math.max(own('received'), b ? b.received : 0);
    const rejected = b ? b.rejected || 0 : 0;   // rejected at karigar receive — goes back to Issue on the board
    /* NO CUTTING OWED (Ravi, 24 Oct: "legacy order se entry ki thi kareegaro ki usme bhi koi glitch"): a legacy order is pieces
     * already made on the floor before the app had an order for them (LEG-17102026-01, 1–15 Oct) — 59 of its lines, all made,
     * read "to cut" for ever because no cutting entry was ever made for them; and a line PPC sent straight to Job Work skips the
     * cutting table by its plan (bdGuard reads the same route). */
    const cutReq = ordCutReq(l.sku) && !/^LEG-/i.test(l.orderNo)
      && !(typeof flowPlanRouteOf === 'function' && flowPlanRouteOf(l.orderNo, l.sku) === 'jobwork');
    /* A SCRAPPED PIECE IS CUT AGAIN (Ravi, 27 Nov; switch lineHold): what is still to cut counts only the good cut pieces. The
     * "cut" column stays what was cut. */
    const goodCut = Math.max(0, cut - (typeof flowRejOf === 'function' ? flowRejOf(l.orderNo, l.sku).scrap : 0));
    const cutPct = l.qty > 0 ? ((goodCut + Math.min(l.qty, l.fromStock || 0)) / l.qty) * 100 : 0;
    const cutDone = !cutReq || cutPct >= ORD_THRESHOLD(l.qty);
    /* MADE IS WHAT CAME BACK — the received figure from Base Data, and nothing else.
     *
     * Ravi's rule, chosen knowingly. 97 order-and-SKU lines have more pressed than received, so 1,934
     * pressed pieces now count as still to make: nothing in Base Data says anybody received them, and
     * a press entry with no receipt behind it is a hole in the register rather than a piece that made
     * itself. Counting it as made would hide the hole; counting it as outstanding sends somebody to
     * find the missing receipt.
     *
     * Pressing is NOT added in here. It still decides "Complete" below, which is the other question:
     * whether the line can ship. */
    /* PIECES COMPLETED FROM READY STOCK count as made and pressed, and as cut — the floor owes nothing for them. */
    const stk = Math.min(l.qty, l.fromStock || 0), made = received + stk;
    return Object.assign({}, l, {
      cut, pressed: pressed + stk, issued, received, rejected, made, cutReq, cutPct, cutDone,
      pendingCut: cutReq ? Math.max(0, l.qty - goodCut - stk) : 0,
      pendingMake: Math.max(0, l.qty - made),
      /* MORE CAME BACK THAN WAS ORDERED. "Still to make" is floored at zero per line, because extra
       * pieces of one SKU cannot fill a shortfall in another — so the line totals do not equal
       * Ordered − Received, and this is the difference. Seven lines carry 74 pieces of it today.
       * Naming it lets the panel's own arithmetic close instead of inviting the question. */
      overRecv: Math.max(0, received - l.qty),
      /* Made, and waiting on the press. made − pressed, NOT ordered − pressed: the second counts
       * pieces nobody has made yet, which on a line is invisible (the pill only appears once the
       * line is fully made) and in a total is simply wrong — it once read 140,129 against 16,525
       * pieces actually made. */
      madeToPress: Math.max(0, made - pressed - stk),
      /* HANDED OVER IS THE END. Pressed alone is not: a pressed piece still sitting on the table is
       * not off this screen's list, and the shipping team taking it is the moment it is. For
       * everything that is not a Shopify line, nothing changes — there is no handover to wait for. */
      /* THE REST OF THE RECORD IS EVERY SHOPIFY LINE'S, quilt or not: who prints it, and whether the
       * shipping team has it. Only the counters above are a quilt's alone. Reading these from the
       * quilt-only record made every handed-over tablecloth come back as open. */
      printer: sp0 ? String(sp0.printer || '') : '',
      printed: sp0 ? spNum(sp0.printed) : 0,
      printedAt: sp0 ? (sp0.printedAt || '') : '',
      /* Printing is a stage, so it has its own outstanding figure. Only a line that HAS a printer can
       * be waiting on printing — one nobody prints is not behind, it simply does not print. */
      pendingPrint: sp0 && sp0.printer ? Math.max(0, l.qty - spNum(sp0.printed)) : 0,
      handedAt: shp0 ? (shp0.handedAt || '') : '',
      handedBy: shp0 ? (shp0.handedBy || '') : '',
      spRemarks: shp0 ? String(shp0.remarks || '') : '',
      /* A SHOPIFY LINE IS OPEN UNTIL PRODUCTION HANDS IT OVER (2026-10-05) — with or without its own record. It used to
       * close on "made in full" when nobody had written a record for it (20 lines), skipping the hand-over.
       *
       * A B2B/AMAZON/SPY LINE USED TO WAIT ON PRESSED HERE, back when pressing was its own entry (press.js). Since
       * 5 Oct 2026 that entry screen is off — a piece counts as made once QC passes it, nothing writes pt_pressInventory
       * any more — so a line finished after that date could never clear "pressed + stk < qty" and sat open forever
       * (Ravi, 9 Dec: four Piping Pillow Cover lines and a Metered Corner Napkin line, all QC passed in full, stuck
       * 14-16 days waiting on a press entry nobody could make). This follows the same made/received figure QC already
       * drives everywhere else on this line. */
      open: l.shopDoneAt ? false : (mto ? !spHanded(shp0) : made < l.qty),
      mto, mtoOpen: mto ? (l.openIso || '') : '', mtoDue: mto && l.openIso ? mtoAddWorkDays(l.openIso, MTO_DAYS) : '',
    });
  }).map(l => {
    /* HANDED OVER IS THE END. The goods are with a customer, so nothing on this line is outstanding
     * whatever the registers say — leaving it in "still to make" asks the floor to make pieces that
     * have gone. What the registers never recorded is not swept away with it: it is carried here, shown
     * on the row and counted in its own tile, because a register hole is worth seeing. */
    /* AND SO IS COMPLETE (Ravi, 2026-09-24: "jo item handed over ya complete ho gya ho wo to make me nahi
     * aana chahiye"). A line pressed in full is finished, so it owes nothing to cut or make even when
     * Base Data never recorded the receipt. That hole is still shown — as "never recorded" beside the
     * status, never as work for the floor. */
    if (!l.handedAt && l.open) return Object.assign(l, { unrecorded: 0 });
    /* A line the shipping team fulfilled from stock was never owed by the floor — not a register hole. */
    return Object.assign(l, { unrecorded: l.shopDoneAt && !l.handedAt ? 0 : Math.max(0, l.qty - l.made),
      pendingCut: 0, pendingMake: 0, madeToPress: 0 });
  }).map(l => Object.assign(l, { mtoLate: l.mto && l.open && l.mtoDue ? mtoLateDays(l.mtoDue) : 0 }))
    .sort((a, b) => String(a.orderDate).localeCompare(String(b.orderDate)) || a.orderNo.localeCompare(b.orderNo) || a.sku.localeCompare(b.sku));
}

/**
 * A date as the registers write it, turned into YYYY-MM-DD - or an empty string when it is not a
 * date at all.
 *
 * TWO SHAPES ARE IN THE DATA and only one of them parsed. Sales orders write ISO; the production
 * workbook and the vendor orders write DD-MM-YYYY. Handing the second to new Date gives Invalid
 * Date, which is how 234,847 units came to be marked "no date" while every row had one.
 */
function pdIso(v) {
  const d = String(v == null ? '' : v).trim();
  if (!d) return '';
  let m = d.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  m = d.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})/);   // day first, as India writes it
  if (m) return m[3] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[1]).padStart(2, '0');
  return '';
}

/**
 * Order + SKU -> the date that order promised, earliest first.
 *
 * The line's own delivery date where it has one, else the order's. This is a PROMISE, not a guess:
 * a line whose order said nothing gets nothing here and is shown as undated.
 */
function ordDueIndex() {
  const m = new Map();
  (SOX.rows || []).forEach(o => {
    if (!o) return;
    const no = obUC(o._id || o._key), ord = pdIso(o.deliveryDate);
    soLines(o).forEach(l => {
      const d = pdIso(l.deliveryDate) || ord;
      if (!d) return;
      const k = no + '|' + obUC(l.sku);
      const cur = m.get(k);
      if (!cur || d < cur) m.set(k, d);
    });
  });
  return m;
}

/**
 * WHAT IS BEING MADE RIGHT NOW, read off the Order Console.
 *
 * One row per open order line, in the shape the In Production list has always had, so everything
 * downstream - the map, the forecast, the India Stock projection, the exports - is unchanged.
 *
 * ORDERED MINUS PRESSED. Pressing is the last stage inside the factory and the console closes a line
 * at it, so a piece that is through the press is finished goods, not production. A Shopify line stays
 * open until shipping takes it; if its pieces are already pressed it contributes nothing here, which
 * is right - it is waiting to go out, not waiting to be made.
 *
 * The supplier field carries the ORDER NUMBER. That is what the floor asks about now that everything goes by
 * order, and it means the cell can say which orders a total is made of instead of one bare figure.
 */
function ordProdRows() {
  const due = ordDueIndex();
  const out = [];
  ordLines().forEach(r => {
    if (!r.open) return;
    const left = Math.max(0, r.qty - r.pressed);
    if (!left) return;
    out.push({ sku: r.sku, qty: left, start: pdIso(r.orderDate),
      ready: due.get(r.orderNo + '|' + r.sku) || '',
      supplier: r.orderNo, orderNo: r.orderNo,
      /* Which stage it is sitting at, from the line's own figures - no vendor or finished-goods read,
       * so this stays a cheap screen to open. */
      stage: r.pendingCut > 0 ? 'to cut' : (r.pendingMake > 0 ? 'to make' : (r.madeToPress > 0 ? 'waiting for QC' : 'made')) });
  });
  return out;
}

