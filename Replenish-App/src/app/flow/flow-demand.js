/* ================= PRODUCTION FLOW · DEMAND — fabric ready, accessories reserved =================
 * A planned line waits here until (a) its fabric is ready — the store says so, with what and how much — and (b) every
 * accessory PPC raised for it is RESERVED: held for this line so no other order takes it.
 *
 * A RESERVATION LETS GO BY ITSELF as the line is issued to karigars: the zipper is taken off the shelf at issue
 * (ptConsumeZippers), so what is still held is the reservation × the share of the line not yet issued. Counting the
 * full reservation AND the issue would hold the same zipper twice.
 *   pt_flowDemand/<line> = { fabricReady: { at, by, what, metres, note } }
 *   pt_accReserve/<line> = { orderNo, sku, items: { CODE: qty }, at, by } */

/** What a reservation still holds now: its items × the share of the line not yet issued. */
function flowHeld(key, issued, qty) {
  const res = (FLOW.res || {})[key]; if (!res || !res.items) return {};
  const left = qty > 0 ? Math.max(0, 1 - (+issued || 0) / qty) : 0, out = {};
  Object.entries(res.items).forEach(([code, n]) => { const h = Math.ceil((+n || 0) * left); if (h > 0) out[accCode(code)] = h; });
  return out;
}
/** Every accessory: on the shelf, held for lines, free to reserve. */
function flowAccFree() {
  const held = {};
  flowRows().forEach(({ r, s }) => Object.entries(flowHeld(s.key, s.issued, +r.qty || 0)).forEach(([c, n]) => { held[c] = (held[c] || 0) + n; }));
  const out = {};
  (accBalances() || []).forEach(b => { const c = accCode(b.code); out[c] = { name: b.name || c, shelf: +b.qty || 0, held: held[c] || 0, free: (+b.qty || 0) - (held[c] || 0) }; });
  Object.keys(held).forEach(c => { if (!out[c]) out[c] = { name: c, shelf: 0, held: held[c], free: -held[c] }; });
  return out;
}

/** Reserve every accessory this line's plan raised — all of it, or none, with what is short named. */
async function flowReserve(r, s) {
  const items = {};
  ((s.plan && s.plan.acc) || []).forEach(a => { if (a.code && +a.qty > 0) items[accCode(a.code)] = (items[accCode(a.code)] || 0) + (+a.qty); });
  if (!Object.keys(items).length) return 'Nothing to reserve: the plan raised no accessory from the shelf.';
  /* Only for the pieces not yet issued (27 Oct): those issued took their zippers already — the hold is that share too (flowHeld). */
  const q = +r.qty || 0, left = q > 0 ? Math.max(0, 1 - (+s.issued || 0) / q) : 0;
  const free = flowAccFree(), short = Object.entries(items).map(([c, n]) => [c, Math.ceil(n * left)]).filter(([c, n]) => n > 0 && (!free[c] || free[c].free < n));
  if (short.length) return 'Short: ' + short.map(([c, n]) => `${c} needs ${n}, ${free[c] ? Math.max(0, free[c].free) : 0} free`).join(' · ') + ' — buy or free some first.';
  const rec = { orderNo: r.orderNo, sku: obUC(r.sku), items, at: new Date().toISOString(), by: ME.email || '' };
  const g = await flowGuard('acc'); if (g) return g;   // the shelf is shared: two reservations at once must not both take the same zips
  try { await ptPatch({ ['pt_accReserve/' + s.key]: rec }); } catch (e) { return 'Could not save: ' + (e.message || e); }
  FLOW.res = Object.assign({}, FLOW.res, { [s.key]: rec });
  return '';
}
async function flowUnreserve(s) {
  const g = await flowGuard('acc'); if (g) return g;
  try { await ptPatch({ ['pt_accReserve/' + s.key]: null }); } catch (e) { return 'Could not save: ' + (e.message || e); }
  FLOW.res = Object.assign({}, FLOW.res); delete FLOW.res[s.key];
  return '';
}

/** The store says the fabric for a line is ready: what, how much, a note. */
function flowFabricOpen(r, s) {
  const p = s.plan || {}, cur = s.demand && s.demand.fabricReady;
  ptOpenDialog({
    title: `Fabric ready — ${r.orderNo} · ${obUC(r.sku)}`,
    subtitle: (() => { const st = p.fabric && p.fabric.name ? flowRfdStock(p.fabric.name) : 0;
      return `PPC raised: ${p.fabric ? `${p.fabric.name || '?'} · ${nf(p.fabric.metres)} m` : 'no fabric'}${p.print && p.print.need ? ' · to be printed by a vendor' : ' · no printing'}.`
        + ` RFD in stock for this fabric: ${nf(flowR2(st))} m${p.fabric && st < +p.fabric.metres ? ' — LESS than this line needs' : ''}.`; })(),
    html: `<div class="ptgrid" style="grid-template-columns:1fr">
      <label>Fabric<input id="flfWhat" value="${esc((cur && cur.what) || (p.fabric && p.fabric.name) || '')}"></label>
      <label>Metres ready<input id="flfM" type="number" step="0.01" value="${esc((cur && cur.metres) || (p.fabric && p.fabric.metres) || '')}"></label>
      <label>Note (where it is: RFD in store, sent to the printer, greige ordered…)<input id="flfNote" value="${esc((cur && cur.note) || '')}"></label>
      ${cur ? '<label style="display:flex;gap:6px;align-items:center"><input id="flfUndo" type="checkbox" style="width:auto"> Not ready after all — take it back</label>' : ''}</div>`,
    saveLabel: 'Fabric is ready',
    onSave: async () => {
      const undo = $('flfUndo') && $('flfUndo').checked;
      const metres = +($('flfM').value || 0), need = (p.fabric && +p.fabric.metres) || 0;
      if (!undo && need && metres < need) return `PPC raised ${nf(need)} m; ${nf(metres)} m is not all of it. Ready means all of it.`;
      const val = undo ? null : { at: new Date().toISOString(), by: ME.email || '', what: $('flfWhat').value.trim(), metres, note: $('flfNote').value.trim() };
      try { await ptPatch({ [`pt_flowDemand/${s.key}/fabricReady`]: val }); } catch (e) { return 'Could not save: ' + (e.message || e); }
      FLOW.dem = Object.assign({}, FLOW.dem, { [s.key]: Object.assign({}, FLOW.dem[s.key] || {}, { fabricReady: val }) });
      renderFlow();
      return '';
    },
  });
}

/* ---- RFD fabric: what is in stock against what the waiting lines need (Ravi, 10 Oct: "instock rfd kitna h and us
 * particular order me kitna fabric use hoga, if short it will give me a red flag") ----
 * Stock is the Fabric register's RFD balance for that fabric (fabStockOf). Lines already marked ready whose cloth has
 * not moved yet (nothing given to a printer, cut or issued) still sit in that balance, so they are taken off it first —
 * otherwise two orders would be shown the same metres. The rest is handed out oldest order first; a line the stock
 * does not reach is short by what it misses. */
const flowFabKey = n => String(n || '').trim().toUpperCase();
/* ---- RFD STOCK, ONE RULE (Ravi, 16 Oct: "ye problem kal humko sheeting 72 ke sath bhi aaya tha please fix it permanent") ----
 * Sheeting 72 read 21,782 m on 15 Oct (the old ledger's count added to the desk's) and Voil 92 read 0 on 16 Oct (the desk
 * not read on that computer, so the old ledger alone, which had sent all of it to printers). And the flow's own RFD
 * challans to printers took nothing off any stock: the cloth "came back" into stock once it was printed. Now:
 *   STOCK of a fabric = its count                — the Greige Desk's opening count where the desk counted it, plus what
 *                                                   the old ledger moved after that day; else the old ledger
 *                     − what left on the flow's RFD challans to printers since that count (cancelled challans give it
 *                       back; a challan edited to fewer metres gives the rest back)
 *   BALANCE (PPC)     = stock − what earlier planned lines still have to take (flowCommitted)
 *   The desk not read on this computer → the stock is NOT KNOWN (flowRfdKnown) and is said so — never shown as 0 / short.
 * Worked out each time from the records, never stored. */
function flowGdState() {
  try { return FLOW_ON && typeof GD !== 'undefined' ? (GD.state ? GD.state() : 'ok') : 'none'; } catch (e) { return ''; }
}
/** Can the RFD stock be trusted on this computer? Only once the Greige Desk has been read (or there is no desk at all). */
const flowRfdKnown = () => { const st = flowGdState(); return st === 'ok' || st === 'none'; };
/** The day RFD counting starts for a fabric in the old ledger: its first RFD opening stock, else the first of any. */
function flowLedgerStart(name) {
  try { const st = fabRfdStart(FAB.rows || []); return String(ptIsoDate(st.by[fabKey(name)] || st.first) || ''); } catch (e) { return ''; }
}
/** RFD that left on the flow's own challans to printers for one fabric, from a day on (that day counted). */
function flowRfdChallanOut(name, fromDay) {
  return flowR2(flowRfdChallanMoves(name, fromDay).reduce((a, m) => a + m.metres, 0));
}
/* THE SAME CHALLANS, ONE BY ONE (Ravi, 24 Nov: "these transactions of these fabrics to only be shown in stock history"). The
 * Greige Desk's stock history lists each one as an "out" of RFD on the shelf; flowRfdChallanOut is their sum, so the history
 * closes on the shelf figure. [{ no, date, vendor, metres }] — metres > 0 left the shelf, < 0 came back to it unprinted. */
function flowRfdChallanMoves(name, fromDay) {
  const k = flowFabKey(name), out = [];
  Object.values(FLOW.ch || {}).forEach(c => {
    if (!c || c.cancelled) return;
    const d = String(c.date || ptIsoDate(c.at) || '').slice(0, 10), vendor = String((c.vendor && c.vendor.name) || c.vendor || '');
    /* standing cloth that came back to the store unprinted is RFD again (flowStandBackOpen) — dated the challan's own day,
     * as the sum always counted it */
    let back = 0;
    Object.values(c.moved || {}).forEach(m => Object.values((m && m.settles) || {}).forEach(x => {
      if (x && x.how === 'store' && x.as === 'rfd' && flowFabKey(m.fabric) === k) back += +x.metres || 0; }));
    if (fromDay && d < fromDay) return;
    /* a challan made from cloth already standing with the printer took nothing from the store (flowStandUseOpen) */
    /* …nor a record of cloth given earlier without a challan (flowRecordEarlier) — it left the store then — unless asked to */
    let m = 0;
    /* …nor cut pieces: their cloth left when they were sent to Cut to size (flow-cutpiece.js) */
    /* …nor a held challan ("use the fabric you already hold"): the cloth was the printer's own, set aside in the Printer ledger */
    if (!c.standing && !c.fromCut && flowChFromShelf(c) && !(c.recordOnly && !c.deduct)) (c.lines || []).forEach(l => { if (l && flowFabKey(l.fabric) === k) m += +l.metres || 0; });
    if (m) out.push({ no: c.no || '', date: d, vendor, metres: flowR2(m) });
    if (back) out.push({ no: c.no || '', date: d, vendor, metres: -flowR2(back) });
  });
  return out.sort((a, b) => a.date.localeCompare(b.date) || String(a.no).localeCompare(String(b.no)));
}
function flowRfdStock(name) {
  const known = flowGdState() === 'ok';
  let desk = 0, opened = '';
  try { if (known) { desk = +GD.rfdShelf(name) || 0; opened = (GD.rfdOpened && GD.rfdOpened(name)) || ''; } } catch (e) { desk = 0; opened = ''; }
  if (opened) { try { return Math.max(0, flowR2(desk + flowLedgerAfter(name, opened) - flowRfdChallanOut(name, opened))); } catch (e) { return desk; } }
  try { return Math.max(0, flowR2((+fabStockOf(name, 'RFD') || 0) - flowRfdChallanOut(name, flowLedgerStart(name)))) + desk; } catch (e) { return desk; }
}
/** RFD the old fabric ledger moved (in +, out −) for one fabric after a day (ISO), the day itself not counted. */
function flowLedgerAfter(name, day) {
  const k = flowFabKey(name);
  return fabAll().reduce((a, r) => {
    if (!r || flowFabKey(r.fabricType) !== k || fabState(r) !== 'RFD' || !fabKnown(r.txnType)) return a;
    const d = String(ptIsoDate(r.createdAt || r.date) || '');
    return d > day ? a + fabMove(r) : a;
  }, 0);
}
/** WHO GETS FREE CLOTH FIRST (owner, 28 Nov 2026): Shopify board orders (SHP-…) before every other order, then the oldest.
 *  Only cloth nobody holds is shared this way: what is marked ready or on a challan stays with its line.
 *  By order number only, not obIsShop: a TEST copy (TEST-SHP-…) must not take free cloth ahead of real orders. All SHP- orders
 *  count, older ones too, not only the board's (flowBoardOwns). */
const flowIsShpOrder = orderNo => /^SHP-/i.test(String(orderNo || '').trim());
const flowClothOrder = (a, b) => (flowIsShpOrder(b.orderNo) - flowIsShpOrder(a.orderNo))
  || String(a.orderDate || '').localeCompare(String(b.orderDate || '')) || String(a.orderNo).localeCompare(String(b.orderNo));
/** A list already in its own order, with the Shopify board lines moved ahead (a stable sort keeps the rest as it was). */
const flowShpFirst = (list, noOf) => list.slice().sort((a, b) => flowIsShpOrder(noOf(b)) - flowIsShpOrder(noOf(a)));
function flowRfdCover() {
  const rows = flowRows(), fab = {}, line = {};
  const F = name => { const k = flowFabKey(name); return fab[k] || (fab[k] = { name: String(name || '').trim(), stock: flowRfdStock(name), held: 0, need: 0, lines: 0 }); };
  rows.forEach(({ s }) => {
    const fr = s.demand && s.demand.fabricReady, p = s.plan;
    /* A line on a challan has already come off the stock (flowRfdChallanOut) — it is not held a second time. Nor is one the
     * Greige Desk sent to cutting (cutEntry): its thans left the shelf in that entry. Cloth made ready by hand (no challan)
     * is held until the line is cut or issued. */
    if (!fr || !p || fr.challan || fr.cutEntry || s.route === 'outsource' || s.cut || s.issued || s.given) return;
    const name = fr.what || (p.fabric && p.fabric.name); if (!name) return;
    F(name).held += +fr.metres || +(p.fabric && p.fabric.metres) || 0;
  });
  /* a line in Cut to size has its cloth off the shelf already: it needs no more */
  rows.filter(x => flowInView('drfd', x.s) && !(typeof flowCpActive === 'function' && flowCpActive(x.s.key)))
    .sort((a, b) => flowClothOrder(a.r, b.r))
    .forEach(({ s }) => {
      const p = s.plan || {}, name = p.fabric && p.fabric.name;
      const need = flowPrinted(s.route) ? flowFabOwed({ qty: p.qty || 0 }, s).metres : flowR2(flowToPrint({ qty: p.qty || 0 }, p).metres * flowRemFrac({ qty: p.qty || 0 }, s));
      if (!name) { line[s.key] = { name: '', need, short: need, avail: 0 }; return; }
      const f = F(name), avail = Math.max(0, f.stock - f.held - f.need);
      line[s.key] = { name: f.name, need, avail: flowR2(avail), short: flowR2(Math.max(0, need - avail)) };
      f.need = flowR2(f.need + need); f.lines++;
    });
  Object.values(fab).forEach(f => { f.free = flowR2(f.stock - f.held); f.short = flowR2(Math.max(0, f.need - Math.max(0, f.free))); });
  return { fab, line };
}
/* ---- SEND TO CUTTING FROM THE GREIGE DESK, LINKED TO THE LINES (Ravi, 21 Nov: "Link it to the lines") ----
 * The no-printing lines of one RFD fabric that cloth off the shelf may go for: still waiting on Demand → RFD, or marked
 * ready by hand and not cut yet (their cloth is held on the shelf). Printed lines go by printer challan, never here.
 * metres = what a waiting line still needs, or what was made ready for a held one. Shopify board orders first, then oldest. */
function flowCutLines(fabric) {
  const k = flowFabKey(fabric), cover = flowRfdCover().line;
  return flowRows().map(({ r, s }) => {
    const p = s.plan, fr = s.demand && s.demand.fabricReady;
    if (!p || s.route !== 'stitch' || s.bucket === 'done') return null;
    if (flowFabKey((fr && fr.what) || (p.fabric && p.fabric.name)) !== k) return null;
    const waiting = flowInView('drfd', s), held = !!fr && !fr.challan && !fr.cutEntry && !s.cut && !s.issued;
    if (!waiting && !held) return null;
    return { key: s.key, orderNo: r.orderNo, orderDate: r.orderDate || '', sku: obUC(r.sku), pcs: +r.qty || 0,
      metres: flowR2(waiting ? ((cover[s.key] || {}).need || 0) : (+fr.metres || 0)), ready: !waiting, was: fr || null };
  }).filter(Boolean).sort(flowClothOrder);
}
/** Accessories the same way, for the Accessories department: on the shelf, held, and what the lines waiting need. */
function flowAccCover() {
  const free = flowAccFree(), want = {};
  flowRows().filter(x => flowInView('dacc', x.s)).forEach(({ s }) => ((s.plan && s.plan.acc) || []).forEach(a => {
    if (!a.code || !(+a.qty > 0)) return; const c = accCode(a.code);
    want[c] = (want[c] || 0) + (+a.qty);
  }));
  return Object.keys(want).sort().map(c => { const f = free[c] || { name: c, shelf: 0, held: 0, free: 0 };
    return { code: c, name: f.name, shelf: f.shelf, held: f.held, free: f.free, need: want[c], short: Math.max(0, want[c] - Math.max(0, f.free)) }; });
}
