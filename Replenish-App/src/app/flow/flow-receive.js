/* ================= PRODUCTION FLOW · DEMAND HISTORY — challans, and the printed fabric received against them =================
 * Ravi, 10 Oct: the challans do not belong in Demand; they go to a Demand history tab, and "jab mal aay to yahin se
 * challan guy entry kare ki ye mal aaya h ya nahi, then move ho store me, or yahan se open challan close ho jay".
 *   pt_flowChallans/<no>/receipts/<id> = { date, items: { LINEKEY: metres }, note, at, by, dateAsk? }   (dateAsk: a changed day waiting for accounts)
 *   pt_flowChallans/<no>/closed = { at, by, why }   — set by itself when every line is back, or by hand ("close short")
 * A line on a challan IS given to that printer (Vendor allocation is done by the challan). Its printed fabric is back
 * in the share received of what was sent; a closed challan sends its lines on to the store (cutting) whatever came. */

/* RECEIVED IN THE UNIT IT WAS GIVEN (Ravi, 10 Oct: "jis form me order de raha hu printing ke liye, usi form me milna
 * chahiye"). A line printed on the SKU itself (cutting not required) goes out as PIECES and comes back as pieces —
 * 10 given, 10 back — whatever cloth they take (shown beside, for information). Printed cloth goes and comes in metres.
 * A challan made before lines knew what they print is metres, as it was. */
const flowChUnit = l => (l && l.print && l.print.kind === 'sku' ? 'pcs' : 'm');
const flowChSent = l => (flowChUnit(l) === 'pcs' ? (+l.pcs || 0) : (+l.metres || 0));
const flowQtyTxt = (q, u) => nf(flowR2(q)) + (u === 'pcs' ? ' pcs' : ' m');
/** Totals in mixed units, each said in its own: "105.75 m · 45 pcs". */
/* CLOTH MAY COME 10% OVER THE ORDER (Ravi, 21 Nov: "change from 5% to 10%"). The allowance is 10% of what was ORDERED on the line, not of
 * what is left: ordered 100 m with 50 m in may still take 60 m (it was 55 m — only 5% of the order). Pieces never come over. */
const FLOW_CLOTH_OVER = 0.1;
/** The most a line may still take in: pieces what is left; cloth what is left plus 10% of the order. */
const flowMostOf = (unit, ordered, back) => flowR2(Math.max(0, unit === 'pcs' ? ordered - back : ordered * (1 + FLOW_CLOTH_OVER) - back));
const flowMixTxt = parts => { const t = { m: 0, pcs: 0 }; parts.forEach(([q, u]) => { t[u] += +q || 0; });
  return [t.m ? flowQtyTxt(t.m, 'm') : '', t.pcs ? flowQtyTxt(t.pcs, 'pcs') : ''].filter(Boolean).join(' · ') || '0'; };
/** Every challan's lines, by line key: { no, vendor, sent, recv, closed } — cached on FLOW.ch. */
let FLOW_CHX = { src: null, map: {} };
/* MOVED TO ANOTHER PRINTER (Ravi, 22 Oct: "me yaha printer change kar saku … us fabric ko stand dikhay ki ye order diya tha
 * ab cancel ho gya but fabric abhi stand h"). pt_flowChallans/<no>/moved/<line key> = { at, by, from, to, metres, unit,
 * fabric, sku, orderNo, why }: the line is off that challan — the order line goes back to Demand · RFD for its new printer —
 * and the cloth it took stays with the old printer, STANDING: given against an order that no longer has it (flowStanding). */
const flowChMoved = (c, l) => !!(c && l && !l.ruffleOnly && c.moved && c.moved[l.key]);
/* WHAT COMES BACK, BY ITS OWN NAME (Ravi, 22 Oct: "yaha mere pas printed fabric print hokar aayega to printed fabric sku and
 * color name show hona chahiye"): running cloth is said as the printed fabric SKU and its colour (the product it is for after
 * it); pieces printed on the SKU as the SKU and its colour; a ruffle as its printed ruffle cloth. */
function flowChLineWhat(l, big) {
  const p = (l && l.print) || {}, lab = String(p.label || '').split(' · ');
  let m = {}; try { m = (typeof cutSkuOf === 'function' && cutSkuOf(l.sku)) || {}; } catch (e) { m = {}; }
  const colour = String((p.kind === 'fabric' && lab[0]) || m.color || String(l.item || '').split(' · ')[1] || '').trim();
  const b = t => big ? `<b>${esc(t)}</b>` : `<b style="font-weight:600">${esc(t)}</b>`;
  if (l.ruffleOnly) { const x = (l.extras || [])[0] || {}; return `${b((l.extras || []).map(e => e.code).filter(Boolean).join(' + ') || l.fabric || 'ruffle cloth')} · ${esc(String(x.label || '').split(' · ')[0] || colour)} <span class="muted">(ruffle, for ${esc(l.sku)})</span>`; }
  if (p.kind === 'fabric') {
    const code = p.sides && p.sides.length ? p.sides.map(sd => sd.side + ' ' + sd.code).join(' + ') : (p.code || '');
    return `${code ? b(code) : `<b style="color:#b91c1c">no fabric SKU</b>`} · ${esc(colour)}${l.fabric ? ` <span class="muted">${esc(l.fabric)}</span>` : ''} <span class="muted">for ${esc(l.sku)}</span>`;
  }
  return `${b(l.sku)}${colour ? ' · ' + esc(colour) : ''}`;
}
function flowChIndex() {
  if (FLOW_CHX.src === FLOW.ch) return FLOW_CHX.map;
  const map = {};
  Object.values(FLOW.ch || {}).forEach(c => {
    if (c.cancelled) return;   // a cancelled challan gave nothing to anybody
    const recv = flowChRecv(c);
    (c.lines || []).forEach(l => { if (flowChMoved(c, l)) return;
      const k = l.ruffleOnly ? l.key + FLOW_RUF : l.key, e = map[k] || (map[k] = { no: c.no, vendor: c.vendor && c.vendor.name, sent: 0, recv: 0, closed: true });
      e.no = c.no; e.vendor = c.vendor && c.vendor.name; e.sent += flowChSent(l); e.recv += recv[l.key] || 0; e.closed = e.closed && !!c.closed; });
  });
  FLOW_CHX = { src: FLOW.ch, map };
  return map;
}
/* SEEN IN HISTORY (Ravi, 11 Oct: "dekhne ke liye hum History tab use karenge, Printed fabric in ko hata dete h"). Every
 * receipt on a flow challan is a row of Vendors & printers → History (voLogRows) — accepted as it was received, by who
 * received it — and so, like a printer's delivery, printed cloth / printed pieces IN at the store, which reads the same
 * log. Preview only (FLOW_ON); a TEST challan's rows say TEST. History does not change them: they are changed on the
 * challan (Demand history: undo receipt). */
function flowVlogRows() {
  if (typeof FLOW_ON === 'undefined' || !FLOW_ON || !FLOW.ch) return [];
  const out = [];
  Object.values(FLOW.ch).forEach(c => {
    if (!c || c.cancelled) return;
    Object.entries(c.receipts || {}).forEach(([rid, rc]) => Object.entries((rc && rc.items) || {}).forEach(([key, q]) => {
      const qty = +q || 0, l = (c.lines || []).find(x => x.key === key); if (!qty || !l) return;
      const u = flowChUnit(l), run = u === 'm';
      let m = {}; try { m = cutSkuOf(l.sku) || {}; } catch (e) { m = {}; }
      const colour = String(m.color || String(l.item || '').split(' · ')[1] || '').trim();
      const code = l.ruffleOnly ? (l.extras || []).map(x => x.code).filter(Boolean).join(' + ')
        : l.print && l.print.sides && l.print.sides.length ? l.print.sides.map(sd => sd.code).join(' + ') : ((l.print && l.print.code) || '');
      const day = voDayOf(rc.date || String(rc.at || '').slice(0, 10)), test = /^T/.test(String(c.no));
      out.push({ day, key: voDayKey(day), raw: String(rc.date || ''), li: -1, di: -1, del: { qty, date: rc.date, by: rc.by || '', at: rc.at || '' },
        ok: { qty, at: rc.at || '', by: rc.by || '', note: (test ? 'TEST · ' : '') + (c.recordOnly ? 'record of cloth given earlier · ' : '') + 'received on challan ' + c.no + (rc.note ? ' · ' + rc.note : '') },
        key2: 'flow/' + c.no + '/' + rid + '/' + key, vendorCode: (c.vendor && c.vendor.code) || '', vendor: (c.vendor && c.vendor.name) || '',
        orderNo: (test ? 'TEST · ' : '') + c.no + ' · ' + (l.orderNo || c.orderNo || ''), ordNo: String(l.orderNo || c.orderNo || ''), id: c.no, run, unit: u, printing: true,
        sku: run ? code : obUC(l.sku), fabric: run ? (l.fabric || '') : '', colour,
        what: run ? [code, l.fabric, colour].filter(Boolean).join(' · ') + (l.ruffleOnly ? ' (ruffle)' : '') + ' — for ' + obUC(l.sku) : (l.item || l.sku),
        qty, by: rc.by || '', at: rc.at || '', flow: true, test });
    }));
  });
  return out;
}
/** Received so far, per line key, on one challan — in the line's own unit (metres, or pieces). */
function flowChRecv(c) {
  const out = {};
  Object.values(c.receipts || {}).forEach(rc => Object.entries(rc.items || {}).forEach(([k, m]) => { out[k] = flowR2((out[k] || 0) + (+m || 0)); }));
  return out;
}
function flowChState(c) {
  if (c.cancelled) return 'cancelled';
  if (c.closed) return 'closed';
  const recv = flowChRecv(c), any = Object.values(recv).some(m => m > 0);
  return any ? 'part' : 'open';
}

/** The Demand history list: open challans first, then the closed ones. */
/* A CHALLAN OF MANY ORDERS (Ravi, 22 Oct: "it's looking very odd" — RFD-202610-038 carries 20+ Shopify orders, written on one
 * line that pushed every other column off the screen). The first few are shown, the rest open under "+N more"; the lines
 * the same way. */
function flowHistMore(items, n, what) {
  if (items.length <= n + 1) return items.join('<br>');
  return items.slice(0, n).join('<br>') + `<details style="margin-top:2px"><summary style="cursor:pointer;color:var(--accent,#4f46e5);font-size:11.5px">+${nf(items.length - n)} more ${what}s</summary>`
    + `<div style="margin-top:2px">${items.slice(n).join('<br>')}</div></details>`;
}
function flowHistOrders(c) {
  const os = (c.orders && c.orders.length ? c.orders : String(c.orderNo || '').split(/,\s*/)).filter(Boolean);
  if (os.length <= 1) return esc(os[0] || c.orderNo || '');
  return `<div style="font-size:11.5px;color:var(--muted,#64748b)">${nf(os.length)} orders</div>` + flowHistMore(os.map(o => esc(o)), 3, 'order');
}
/** Every cloth standing with a printer: given on a challan against an order line that has since gone to another printer. */
/* SETTLING IT (Ravi, 22 Oct: "is fabric ka sattlement bhi kar saku" — back to the store, or used for another order; admins
 * only). moved/<key>/settles/<id> = { at, by, how: 'store' | 'order', qty (in the line's unit), metres (cloth), as: 'rfd' |
 * 'printed' (store), toNo, toKey (order), note }. Part of it may be settled at a time; what is left still stands. */
const flowStandSettled = m => flowR2(Object.values((m && m.settles) || {}).reduce((a, x) => a + (+(x && x.qty) || 0), 0));
function flowStanding(all) {
  const out = [];
  Object.values(FLOW.ch || {}).forEach(c => {
    if (!c || c.cancelled || !c.moved) return;
    (c.lines || []).forEach(l => { const m = flowChMoved(c, l) ? c.moved[l.key] : null; if (!m) return;
      const qty = +m.metres || flowChSent(l), settled = flowStandSettled(m), left = flowR2(Math.max(0, qty - settled));
      if (!all && left <= 0) return;
      out.push({ printer: (c.vendor && c.vendor.name) || '', code: (c.vendor && c.vendor.code) || '', fabric: l.fabric || m.fabric || '', qty: left, total: qty, settled, unit: m.unit || flowChUnit(l),
        clothPer: qty > 0 ? (+l.metres || 0) / qty : 0, key: l.key, line: l,
        no: c.no, orderNo: m.orderNo || String(l.key).split('__')[0], sku: l.sku, to: (m.to && m.to.name) || '', at: String(m.at || '').slice(0, 10), why: m.why || '' }); });
  });
  return out.sort((a, b) => a.printer.localeCompare(b.printer) || a.fabric.localeCompare(b.fabric) || b.at.localeCompare(a.at));
}
function flowStandingHtml() {
  const st = flowStanding(); if (!st.length) return '';
  const tot = new Map(); st.forEach(x => { const k = x.printer + '|' + x.fabric + '|' + x.unit; tot.set(k, flowR2((tot.get(k) || 0) + x.qty)); });
  return `<details style="margin-top:8px;flex-basis:100%"><summary style="cursor:pointer;font-weight:600;color:#b45309">Standing with printers — ${[...tot.entries()].map(([k, q]) => { const [p, f, u] = k.split('|'); return `${esc(p)}: ${esc(f || '—')} ${flowQtyTxt(q, u)}`; }).join(' · ')}</summary>`
    + `<div class="muted" style="font-size:12px;margin:4px 0">Cloth given to a printer against an order line that was then moved to another printer. It is still with them.</div>`
    + `<table class="xl" style="width:auto"><thead><tr><th style="text-align:left">Printer</th><th style="text-align:left">Fabric</th><th>Standing</th><th style="text-align:left">Given on</th><th style="text-align:left">Order · SKU</th><th style="text-align:left">Moved to</th><th>On</th>${ME.admin ? '<th>Settle</th>' : ''}</tr></thead><tbody>`
    + st.map(x => `<tr><td style="text-align:left"><b>${esc(x.printer)}</b></td><td style="text-align:left">${esc(x.fabric || '—')}</td><td class="num">${flowQtyTxt(x.qty, x.unit)}${x.settled ? `<div class="muted" style="font-size:10.5px">of ${flowQtyTxt(x.total, x.unit)} · ${flowQtyTxt(x.settled, x.unit)} settled</div>` : ''}</td>`
      + `<td style="text-align:left"><a href="#" data-flchp="${esc(x.no)}">${esc(x.no)}</a></td><td style="text-align:left">${esc(x.orderNo)} · ${esc(x.sku)}</td><td style="text-align:left" title="${esc(x.why)}">${esc(x.to)}</td><td>${esc(x.at)}</td>`
      + (ME.admin ? `<td style="white-space:nowrap"><button class="ghost" data-flstb="${esc(x.no + '|' + x.key)}" style="width:auto;padding:2px 8px;font-size:11.5px" title="The printer sent it back to the store">Back to store</button> `
        + `<button class="ghost" data-flstu="${esc(x.no + '|' + x.key)}" style="width:auto;padding:2px 8px;font-size:11.5px" title="Give it to another order line of this printer and fabric — no RFD leaves the store">Use for another order</button></td>` : '') + '</tr>').join('')
    + '</tbody></table></details>';
}
const flowStandOf = (no, key) => flowStanding().find(x => x.no === no && x.key === key) || null;
/** Write one settlement on the moved line (and whatever goes with it). */
async function flowStandWrite(x, rec, extra) {
  const id = 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), path = `pt_flowChallans/${x.no}/moved/${x.key}/settles/${id}`;
  const patch = Object.assign({ [path]: rec }, extra || {});
  try { await ptPatch(patch); } catch (e) { return 'Could not save: ' + (e.message || e); }
  const c = FLOW.ch[x.no], m = c.moved[x.key];
  FLOW.ch = Object.assign({}, FLOW.ch, { [x.no]: Object.assign({}, c, { moved: Object.assign({}, c.moved, { [x.key]: Object.assign({}, m, { settles: Object.assign({}, m.settles, { [id]: rec }) }) }) }) });
  return '';
}
/** Back to the store: unprinted → RFD again (the RFD count adds it back); printed → recorded, put in Store stock by hand. */
async function flowStandBack(no, key, qty, as, note) {
  if (!ME.admin) return 'Only an admin can settle standing cloth.';
  const x = flowStandOf(no, key); if (!x) return 'That standing cloth is not here any more — press Refresh.';
  const q = flowR2(+qty || 0);
  if (!(q > 0) || q > x.qty + 1e-9) return `Type how much came back — at most the ${flowQtyTxt(x.qty, x.unit)} still standing.`;
  if (x.unit === 'pcs' && q !== Math.round(q)) return 'Pieces are whole.';
  return flowStandWrite(x, { at: new Date().toISOString(), by: ME.email || '', how: 'store', as: as === 'printed' ? 'printed' : 'rfd', qty: q, metres: flowR2(x.unit === 'pcs' ? q * x.clothPer : q), note: note || '' });
}
/** The order lines this standing cloth can go to: waiting for RFD, planned to this printer, the same fabric and unit. */
function flowStandTargets(x) {
  return flowRows().filter(y => flowInView('drfd', y.s) && y.s.route !== 'stitch' && String(flowPlanPrinter(y.s)) === String(x.code)
    && !(typeof flowCpActive === 'function' && flowCpActive(y.s.key))
    && flowFabKey((y.s.plan && y.s.plan.fabric && y.s.plan.fabric.name) || '') === flowFabKey(x.fabric) && (y.s.fabUnit || 'm') === x.unit && flowFabOwed(y.r, y.s).left > 0);
}
/** Used for another order: a challan to the same printer for that line, made from the standing cloth — nothing leaves the store. */
async function flowStandUse(no, key, toKey, qty, note) {
  if (!ME.admin) return 'Only an admin can settle standing cloth.';
  const x = flowStandOf(no, key); if (!x) return 'That standing cloth is not here any more — press Refresh.';
  const y = flowStandTargets(x).find(z => z.s.key === toKey); if (!y) return 'Pick the order line it goes to.';
  const o = flowFabOwed(y.r, y.s), q = flowR2(+qty || 0), most = flowR2(Math.min(x.qty, o.left));
  if (!(q > 0) || q > most + 1e-9) return `Type how much — at most ${flowQtyTxt(most, x.unit)} (what stands, and what the line still needs).`;
  if (x.unit === 'pcs' && q !== Math.round(q)) return 'Pieces are whole.';
  const now = new Date().toISOString(), date = dToday(), metres = flowR2(x.unit === 'pcs' ? (o.left ? o.metres * q / o.left : 0) : q);
  let cno = await flowServerNo(flowChallanNo(date, false));
  const ch = { no: cno, date, orderNo: y.r.orderNo, orders: [y.r.orderNo], vendor: { code: x.code, name: x.printer }, at: now, by: ME.email || '',
    standing: { from: no, key, sku: x.sku }, note: `From cloth standing with ${x.printer} (${no}, ${x.orderNo} · ${x.sku})${note ? ' — ' + note : ''}`,
    lines: [{ key: y.s.key, sku: obUC(y.r.sku), item: flowChItem(y.r), print: flowPrintWhat(y.r, y.s.plan), extras: [], fabric: (y.s.plan.fabric && y.s.plan.fabric.name) || x.fabric, pcs: x.unit === 'pcs' ? q : +y.r.qty || 0, metres }] };
  for (let k = 0, taken = []; ; k++) {
    let er = ''; try { er = await flowClaim('pt_flowChallans/' + cno, ch); } catch (e) { return 'Could not save: ' + (e.message || e); }
    if (!er) break;
    if (k === 0) await flowChSeenFresh();   // the number was taken: read the numbers the server holds (18 Nov)
    if (k >= 15) return 'Could not get a free challan number — press Refresh and try again.';
    taken.push(cno); cno = flowChallanNo(date, false, taken); ch.no = cno;
  }
  const extra = typeof ptCas === 'function' ? {} : { ['pt_flowChallans/' + cno]: ch };
  extra[`pt_flowDemand/${y.s.key}/fabricReady`] = { at: now, by: ME.email || '', what: ch.lines[0].fabric, metres, note: `Challan ${cno} — standing cloth with ${x.printer}`, challan: cno, vendor: x.printer };
  const er = await flowStandWrite(x, { at: now, by: ME.email || '', how: 'order', qty: q, metres, toNo: cno, toKey: y.s.key, toOrder: y.r.orderNo, note: note || '' }, extra);
  if (er) return er;
  FLOW.ch = Object.assign({}, FLOW.ch, { [cno]: ch });
  FLOW.dem = Object.assign({}, FLOW.dem, { [y.s.key]: Object.assign({}, (FLOW.dem || {})[y.s.key], { fabricReady: extra[`pt_flowDemand/${y.s.key}/fabricReady`] }) });
  flowStandUse.no = cno;
  return '';
}
function flowStandBackOpen(no, key) {
  const x = flowStandOf(no, key); if (!x) return;
  ptOpenDialog({
    title: `Back to store — ${x.printer}`,
    subtitle: `${x.fabric} · ${flowQtyTxt(x.qty, x.unit)} standing (${no}, ${x.orderNo} · ${x.sku}). Unprinted cloth is RFD again; printed cloth is recorded here — put it in Store stock by hand.`,
    html: `<div class="ptgrid" style="grid-template-columns:1fr 1fr 2fr"><label>Came back (${esc(x.unit)})<input id="flstQ" type="number" min="0" step="${x.unit === 'pcs' ? 1 : 0.01}" value="${esc(x.qty)}"></label>
      <label>As<select id="flstAs"><option value="rfd">Unprinted RFD — back in RFD stock</option><option value="printed">Printed — put it in Store stock by hand</option></select></label>
      <label>Note<input id="flstN" placeholder="challan / vehicle"></label></div>`,
    saveLabel: 'Settle',
    onSave: async () => { const er = await flowStandBack(no, key, $('flstQ').value, $('flstAs').value, ($('flstN').value || '').trim()); if (er) return er; renderFlow(); return ''; },
  });
}
function flowStandUseOpen(no, key) {
  const x = flowStandOf(no, key); if (!x) return;
  const ts = flowStandTargets(x);
  if (!ts.length) { $('flMsg').className = 'err'; $('flMsg').textContent = `No order line waits for ${x.fabric} with ${x.printer} in Demand · RFD — plan one to this printer first.`; return; }
  ptOpenDialog({
    title: `Use for another order — ${x.printer}`,
    subtitle: `${x.fabric} · ${flowQtyTxt(x.qty, x.unit)} standing (${no}). A challan to ${x.printer} is made for the line picked — from the cloth they already have; nothing leaves the store.`,
    html: `<label>Order line<select id="flstT">${ts.map(y => `<option value="${esc(y.s.key)}">${esc(y.r.orderNo)} · ${esc(obUC(y.r.sku))} — needs ${esc(flowQtyTxt(flowFabOwed(y.r, y.s).left, x.unit))}</option>`).join('')}</select></label>
      <div class="ptgrid" style="grid-template-columns:1fr 2fr;margin-top:8px"><label>How much (${esc(x.unit)})<input id="flstQ" type="number" min="0" step="${x.unit === 'pcs' ? 1 : 0.01}" value="${esc(Math.min(x.qty, flowFabOwed(ts[0].r, ts[0].s).left))}"></label>
      <label>Note<input id="flstN"></label></div>`,
    saveLabel: 'Make the challan',
    onSave: async () => { const er = await flowStandUse(no, key, $('flstT').value, $('flstQ').value, ($('flstN').value || '').trim()); if (er) return er;
      renderFlow(); $('flMsg').className = 'muted'; $('flMsg').textContent = `Challan ${flowStandUse.no} made from the standing cloth — the line has its fabric with ${x.printer}.`; return ''; },
  });
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('click', e => {
  const t = e.target; if (!t || !t.closest) return;
  const b = t.closest('[data-flstb]'), u = t.closest('[data-flstu]'); if (!b && !u) return;
  e.preventDefault(); const [no, key] = (b || u).getAttribute(b ? 'data-flstb' : 'data-flstu').split('|');
  if (b) flowStandBackOpen(no, key); else flowStandUseOpen(no, key);
});
/* (end of standing cloth) */
function flowHistTable(q, testOnly) {
  /* A cancelled challan is not shown (Ravi, 19 Oct: "cancel order yaha show hi n ho") — it moved nothing and owes nothing. */
  const list = Object.values(FLOW.ch || {}).filter(c => c && !c.cancelled && (!testOnly || flowIsTest(c.orderNo)))
    .filter(c => !q || [c.no, c.orderNo, c.vendor && c.vendor.name].concat((c.lines || []).map(l => l.sku)).join(' ').toLowerCase().includes(q))
    .sort((a, b) => (['closed', 'cancelled'].includes(flowChState(a))) - (['closed', 'cancelled'].includes(flowChState(b))) || String(b.no).localeCompare(String(a.no)));
  const pill = st => st === 'cancelled' ? '<span class="jw-st" style="background:#f1f5f9;color:#64748b">cancelled</span>' : st === 'closed' ? '<span class="jw-st done">closed</span>' : st === 'part' ? '<span class="jw-st prog">part received</span>' : '<span class="jw-st pend">open</span>';
  const body = list.map(c => { const recv = flowChRecv(c), st = flowChState(c);
    const sent = flowMixTxt((c.lines || []).map(l => [flowChSent(l), flowChUnit(l)])), got = flowMixTxt((c.lines || []).map(l => [recv[l.key] || 0, flowChUnit(l)]));
    return `<tr><td class="frz" style="text-align:left"><b>${esc(c.no)}</b>${flowIsTest(c.orderNo) ? ' <span class="navbadge" style="background:#7c3aed;position:static">TEST</span>' : ''}<div class="muted" style="font-size:10.5px">${esc(c.date || '')}</div></td>
      <td style="text-align:left;white-space:normal;min-width:150px;max-width:240px;vertical-align:top">${flowHistOrders(c)}${(c.orders || [c.orderNo]).map(o => typeof ordBuyerOf === 'function' ? ordBuyerOf(o) : '').filter(Boolean).filter((b, i, a) => a.indexOf(b) === i).map(b => `<div style="font-size:12px;font-weight:600">${esc(b)}</div>`).join('')}</td><td style="text-align:left"><b>${esc(c.vendor && c.vendor.name)}</b></td>
      <td style="text-align:left;font-size:11.5px;white-space:normal;min-width:200px;vertical-align:top">${flowHistMore((c.lines || []).map(l => `${flowChLineWhat(l)} · ${flowQtyTxt(flowChSent(l), flowChUnit(l))}${recv[l.key] ? ` <span style="color:#166534">(${flowQtyTxt(recv[l.key], flowChUnit(l))} back)</span>` : ''}`
        + (flowChMoved(c, l) ? ` <span style="color:#b45309" title="${esc((c.moved[l.key] || {}).why || '')}">· order moved to ${esc(((c.moved[l.key] || {}).to || {}).name || '')} — cloth standing</span>` : '')), 5, 'line')}</td>
      <td class="num">${sent}</td><td class="num">${got}</td>
      <td>${pill(st)}${(c.cancelled || c.closed) && (c.cancelled || c.closed).why ? `<div class="muted" style="font-size:10.5px">${esc((c.cancelled || c.closed).why)}</div>` : ''}</td>
      <td style="white-space:nowrap">${flowChActions(c, st)}</td></tr>`; }).join('');
  return `<thead><tr><th class="frz" style="text-align:left">Challan</th><th style="text-align:left">Order</th><th style="text-align:left">Vendor</th><th style="text-align:left">Lines · sent</th><th>Sent</th><th>Received</th><th>Status</th><th></th></tr></thead><tbody>`
    + (body || '<tr><td colspan="8" class="muted" style="padding:16px">No challan yet — they are made in Demand · RFD fabric.</td></tr>') + '</tbody>';
}

/* RECEIVED BY DATE (Ravi, 22 Oct: "yaha date wise printing history bhi ban jay jisme dekhle ki aaj ki date me ye goods received
 * hua h"). Every receipt line on an RFD challan, on the date typed when it was received: what came, from which printer, on
 * which challan and order, how much and who took it in. A day, or a span of days; today when opened. */
const FLOW_HD = { from: '', to: '' };
function flowRecvRows(q, testOnly) {
  const out = [];
  Object.values(FLOW.ch || {}).forEach(c => {
    if (!c || c.cancelled || (testOnly && !flowIsTest(c.orderNo))) return;
    Object.entries(c.receipts || {}).forEach(([rid, rc]) => Object.entries((rc && rc.items) || {}).forEach(([key, v]) => {
      const qty = +v || 0, l = (c.lines || []).find(x => x.key === key); if (!(qty > 0) || !l) return;
      const p = l.print || {}, code = l.ruffleOnly ? (l.extras || []).map(x => x.code).filter(Boolean).join(' + ')
        : p.sides && p.sides.length ? p.sides.map(sd => sd.side + ' ' + sd.code).join(' + ') : (p.code || '');
      const day = String(rc.date || String(rc.at || '').slice(0, 10)).slice(0, 10);
      let time = ''; try { time = rc.at ? new Date(rc.at).toTimeString().slice(0, 5) : ''; } catch (e) { time = ''; }
      const orderNo = l.orderNo || String(key).split('__')[0] || c.orderNo || '';
      out.push({ day, time, at: String(rc.at || ''), rid, no: c.no, printer: (c.vendor && c.vendor.name) || '', printerCode: String((c.vendor && c.vendor.code) || ''), orderNo, sku: obUC(l.sku), code, fabric: l.fabric || '',
        l, unit: flowChUnit(l), qty: flowR2(qty), by: String(rc.by || '').split('@')[0], note: [rc.note, flowDateAskNote(rc)].filter(Boolean).join(' · '), test: flowIsTest(c.orderNo) });
    }));
  });
  const hay = r => [r.no, r.printer, r.orderNo, r.sku, r.code, r.fabric, r.note].join(' ').toLowerCase();
  return out.filter(r => !q || hay(r).includes(q))
    .sort((a, b) => b.day.localeCompare(a.day) || b.at.localeCompare(a.at) || a.no.localeCompare(b.no));
}
const flowHdSpan = () => { const t = dToday(), f = FLOW_HD.from || t, to = FLOW_HD.to || f; return f <= to ? [f, to] : [to, f]; };
const flowHdShift = (iso, d) => { const x = new Date(iso + 'T00:00:00'); x.setDate(x.getDate() + d);
  return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
/** The controls over the list: the span, a day back / on, the last days anything came, Excel. */
function flowRecvDayBar(q, testOnly) {
  const [f, t] = flowHdSpan(), all = flowRecvRows(q, testOnly), days = new Map();
  all.forEach(r => days.set(r.day, (days.get(r.day) || 0) + 1));
  const btn = (attr, label, tip) => `<button type="button" class="ghost" ${attr} title="${esc(tip || '')}" style="width:auto;padding:3px 9px;font-size:12px">${label}</button>`;
  return `<span style="display:inline-flex;gap:6px;align-items:center;flex-wrap:wrap;margin-left:10px">`
    + btn('data-flhdgo="-1"', '‹', 'A day back') + `<label style="font-size:12px">From <input type="date" data-flhd="from" value="${esc(f)}" style="width:auto;padding:2px 6px"></label>`
    + `<label style="font-size:12px">To <input type="date" data-flhd="to" value="${esc(t)}" style="width:auto;padding:2px 6px"></label>` + btn('data-flhdgo="1"', '›', 'A day on')
    + btn('data-flhdgo="0"', 'Today') + btn('data-flhdxl="1"', 'Download Excel', 'The receipts of the days shown')
    + `</span><div style="flex-basis:100%;font-size:11.5px;margin-top:4px" class="muted">Last days something came: ${[...days.entries()].slice(0, 10).map(([d, n]) =>
      `<a href="#" data-flhdday="${esc(d)}" style="margin-right:8px${d >= f && d <= t ? ';font-weight:700' : ''}">${esc(d.slice(8, 10) + '-' + d.slice(5, 7))} (${nf(n)})</a>`).join('') || 'nothing yet'}</div>`;
}
function flowRecvDayTable(q, testOnly) {
  const [f, t] = flowHdSpan(), rows = flowRecvRows(q, testOnly).filter(r => r.day >= f && r.day <= t);
  const by = new Map(); rows.forEach(r => { const e = by.get(r.printer) || by.set(r.printer, { parts: [], ch: new Set() }).get(r.printer); e.parts.push([r.qty, r.unit]); e.ch.add(r.no); });
  const span = f === t ? f : f + ' to ' + t;
  const sum = rows.length ? `<tr><td colspan="8" style="text-align:left;background:#f0fdf4;font-size:12.5px;white-space:normal"><b>${esc(span)}</b> — ${flowMixTxt(rows.map(r => [r.qty, r.unit]))} received on ${nf(new Set(rows.map(r => r.no)).size)} challan(s): `
    + [...by.entries()].map(([p, e]) => `<b>${esc(p || '—')}</b> ${flowMixTxt(e.parts)} (${nf(e.ch.size)})`).join(' · ') + '</td></tr>' : '';
  const body = rows.map(r => `<tr><td class="frz" style="text-align:left;white-space:nowrap">${esc(r.day)}<div class="muted" style="font-size:10.5px">${esc(r.time)}</div></td>
    <td style="text-align:left"><a href="#" data-flchp="${esc(r.no)}" title="Print the challan"><b>${esc(r.no)}</b></a>${r.test ? ' <span class="navbadge" style="background:#7c3aed;position:static">TEST</span>' : ''}</td>
    <td style="text-align:left"><b>${esc(r.printer)}</b></td><td style="text-align:left">${esc(r.orderNo)}</td>
    <td style="text-align:left;font-size:12px;white-space:normal;min-width:220px">${flowChLineWhat(r.l)}</td>
    <td class="num"><b>${flowQtyTxt(r.qty, r.unit)}</b></td><td style="text-align:left">${esc(r.by)}</td>
    <td style="text-align:left;font-size:11.5px;white-space:normal;max-width:200px">${esc(r.note)}</td></tr>`).join('');
  return `<thead><tr><th class="frz" style="text-align:left">Received on</th><th style="text-align:left">Challan</th><th style="text-align:left">Printer</th><th style="text-align:left">Order</th>`
    + `<th style="text-align:left">What came</th><th>Qty</th><th style="text-align:left">Taken in by</th><th style="text-align:left">Note</th></tr></thead><tbody>` + sum
    + (body || `<tr><td colspan="8" class="muted" style="padding:16px">Nothing was received on ${esc(span)}${q ? ` for “${esc(q)}”` : ''}.</td></tr>`) + '</tbody>';
}
function flowRecvDayXl(q, testOnly) {
  const [f, t] = flowHdSpan(), rows = flowRecvRows(q, testOnly).filter(r => r.day >= f && r.day <= t);
  if (!rows.length) return 'Nothing was received on those days.';
  const colour = r => { const p = r.l.print || {}; let m = {}; try { m = cutSkuOf(r.l.sku) || {}; } catch (e) { m = {}; }
    return String((p.kind === 'fabric' && String(p.label || '').split(' · ')[0]) || m.color || String(r.l.item || '').split(' · ')[1] || '').trim(); };
  const out = [['Received on', 'Time', 'Challan', 'Printer', 'Order', 'For SKU', 'Printed fabric SKU', 'Colour', 'Fabric', 'Qty', 'Unit', 'Taken in by', 'Note']];
  rows.forEach(r => out.push([r.day, r.time, r.no, r.printer, r.orderNo, r.sku, r.unit === 'm' ? r.code : '', colour(r), r.fabric, r.qty, r.unit, r.by, r.note]));
  const bytes = recipeXlsx(out, { name: 'Printed fabric in', freeze: 1, cols: {} });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = 'printed-fabric-in-' + (f === t ? f : f + '-to-' + t) + '.xlsx';
  a.click(); URL.revokeObjectURL(a.href);
  return '';
}
/* COMING FROM THE PRINTERS (Ravi, 23 Oct: "yaha challan wale bande ko always pata rahe ki printing se ye mal aane wala h chah rfd
 * wala band bheje ya n bheje"). Every order line PPC gave to a printer and not yet back in full — whether the cloth went on a
 * challan or the RFD team has not sent it yet — so whoever takes printed goods in knows what each printer owes. Printed
 * stock taken and cloth already in hand are not owed by anybody, so they are not here. */
function flowDueRows(q, testOnly) {
  const out = [];
  flowRows().forEach(({ r, s }) => {
    const p = s.plan; if (!p || !flowPrinted(s.route) || s.fromStock || flowInHand(p) || (testOnly && !r.__t)) return;
    const pr = p.printer || {}; if (!pr.code && !pr.name) return;
    /* EXTRA AN ADMIN APPROVED (16 Nov, vpVsCounts): the printer sent more than ordered and it was approved, so the line owes that
     * much more and stays here until it is in. Pieces only — cloth already has its 10% allowance. */
    const unit = s.fabUnit || 'm', extra = unit === 'pcs' && !r.__t && typeof vpVsApproved === 'function' ? flowR2(flowVsOfKey(s.key, false, unit, s.po, vpVsApproved) || 0) : 0;
    const qty = +r.qty || 0; if (s.back >= qty + extra) return;
    const cx = s.challan || null, need = flowR2((+s.fabNeed || 0) + extra), sent = flowR2(+s.fabSent || 0), back = flowR2(cx ? +cx.recv || 0 : 0);
    const left = flowR2(need - back); if (!(left > 0.001)) return;
    const l = { key: s.key, sku: obUC(r.sku), item: flowChItem(r), print: flowPrintWhat(r, p), fabric: (p.fabric && p.fabric.name) || '' };
    const tp = flowToPrint(r, p), mPerPc = tp.pcs ? flowR2(tp.metres / tp.pcs) : (+(p.fabric && p.fabric.perPc) || 0);
    out.push({ printer: pr.name || String(pr.code), code: String(pr.code || ''), orderNo: r.orderNo, sku: obUC(r.sku), orderDate: ptIsoDate(r.orderDate) || '', l, r, mPerPc,
      unit, extra, need, sent, back, left, withPrinter: flowR2(Math.max(0, sent - back)), notSent: flowR2(Math.max(0, need - Math.max(sent, back))),
      challan: cx ? cx.no : '', po: s.po || '', test: !!r.__t, due: String((p.dates && p.dates.cut) || '').slice(0, 10) });
  });
  /* the colour, the article and the size too (Ravi, 4 Nov: "search bar me color name dale to bhi … printer receive window me") */
  const hay = x => [x.printer, x.orderNo, x.sku, x.challan, x.po, x.l.fabric, (x.l.print && x.l.print.code) || '', x.l.item,
    x.r.color, x.r.articleSubtype, x.r.articleType, x.r.size, x.r.shopOrderNo].join(' ').toLowerCase();
  return out.filter(x => !q || hay(x).includes(q))
    .sort((a, b) => a.printer.localeCompare(b.printer) || String(a.orderDate).localeCompare(String(b.orderDate)) || a.orderNo.localeCompare(b.orderNo));
}
/* RECEIVING MOVED TO THE PRINTER'S VIEW (Ravi, 19 Nov: "merge these two pages … receive from this page"). Printed fabric in keeps the
 * reminders, the challans and what came by date; its button opens Vendors → Printer's portal (view), where printed goods are taken in
 * (vendors/portal/printer-receive.js). The Excel of what every printer still owes stays here. An old "Orders with printers" choice opens
 * the reminders. */
const flowDhistAngle = () => (['challan', 'day'].includes(FLOW_ANGLE.dhist) ? FLOW_ANGLE.dhist : 'remind');
function flowDhistReceiveBar() {
  return (flowMay('flchl') ? ` <button type="button" data-flvpgo="1" style="width:auto;padding:4px 12px;font-size:12.5px;margin-left:10px;background:#166534;border-color:#166534" title="Printed goods are received on the printer's view now">Receive printed goods → Printer's view</button>` : '')
    + ' <button type="button" class="ghost" data-fldxl="1" style="width:auto;padding:4px 12px;font-size:12.5px;margin-left:6px">What printers owe · Excel</button>';
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('click', e => {
  const t = e.target; if (!t || !t.closest || !t.closest('[data-flvpgo]')) return;
  e.preventDefault(); showTab('vend');
});
/** Every vendor order by printer and id, built once per list of vendor orders: what a printer sent is asked for every line. */
let FLOW_VOIX = { src: null, map: new Map() };
function flowVoIndex() {
  const rows = (typeof VO !== 'undefined' && VO.rows) || [];
  if (FLOW_VOIX.src !== rows) FLOW_VOIX = { src: rows, map: new Map(rows.filter(Boolean).map(o => [o.vendorCode + '/' + o.id, o])) };
  return FLOW_VOIX.map;
}
/** What the printer says it sent for one flow line — its key, the ruffle cloth or not, in the unit it was given — from the batches
 * on its portal (vSent), shared over the vendor-order lines that stand for it; null when no vendor order of this line is known. */
function flowVsOfKey(key, ruffle, unit, poNo, sumOf) {
  try {
    if (typeof vpVsOf !== 'function' || typeof VO === 'undefined' || !VO.rows) return null;
    // sumOf: what counts as sent when asked for something else; vpVsApproved gives the extra an admin approved (16 Nov)
    const ik = ruffle ? key + FLOW_RUF : key, kOf = p => { const [k, part] = String(p).split('|'); return part === 'ruffle' ? k + FLOW_RUF : k; };
    const pos = poNo && (FLOW.po || {})[poNo] ? [FLOW.po[poNo]] : Object.values(FLOW.po || {}).filter(o => o && !o.cancelled && o.items && o.items[ik]);
    let sum = 0, hit = false;
    pos.forEach(po => {
      const ref = po && po.vo && po.vo[unit === 'pcs' ? 'cut' : 'running']; if (!ref) return;
      const o = flowVoIndex().get(ref.code + '/' + ref.id); if (!o) return;
      if (!sumOf && !flowVsNewOrder(o)) return;   // the receive rule is for orders from FLOW_VS_FROM on (asked for something else, every order counts)
      voLines(o).forEach(l => {
        const keys = (Array.isArray(l.parts) ? l.parts : String(l.flowPart || '').split('+')).filter(Boolean).map(kOf);
        if (!keys.includes(ik)) return;
        hit = true; sum += (sumOf ? sumOf(vpVsOf(o, l)) : (typeof vpSentKept === 'function' ? vpSentKept(o, l) : vpVsSum(vpVsOf(o, l)))) / new Set(keys).size;   // default: what the printer sent, less what we rejected
      });
    });
    return hit ? flowR2(sum) : null;
  } catch (e) { return null; }
}
/* ONLY WHAT THE PRINTER SAYS IT SENT (Ravi, 12 Nov: "instead of giving them option to put how much amount they have received it only
 * gives the fix amount of what the printer has sent"). On every receive screen — the printer's view, Receive from a printer and
 * Receive against a challan — a line offers what the printer put on its portal as sent, less what we have already taken in for that
 * line on any challan. The challan person may take in less (short, damaged) but never more; a line the printer has said nothing about
 * cannot be received until they enter it. A TEST line keeps the old free typing (the automated flow tests). */
/* The automated flow tests take goods in on lines no printer ever wrote on; they set recvFree. The app never sets it. */
/* FROM TODAY ONLY (Ravi, 15 Dec: "can we do it from today's date"): the rule holds for vendor orders dated 15 Dec 2026 or later. Older orders keep
 * the free receiving they had, so what was already with the printers is not stopped for want of an entry nobody was asked to make. */
const FLOW_VS_FROM = '2026-12-15';
/** A vendor order the rule applies to: its order date (DD/MM/YYYY, or ISO) is on or after FLOW_VS_FROM. No readable date = an old order. */
function flowVsNewOrder(o) {
  const t = String((o && o.orderDate) || '').trim(), m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/) || null, iso = m ? m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0') : (/^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : '');
  return !!iso && iso >= FLOW_VS_FROM;
}
function flowVsRuleOn() { try { return localStorage.getItem('recvFree') !== '1'; } catch (e) { return true; } }
function flowVsPending(key, ruffle, unit, poNo) {
  const vs = flowVsOfKey(key, ruffle, unit, poNo);
  if (vs === null) return { vs: 0, pending: 0, blocked: false, free: true };   // no vendor order is known for this line, so there is nobody to say it sent: the rule does not apply
  if (!(vs > 0)) return { vs: 0, pending: 0, blocked: true };
  const e = flowChIndex()[ruffle ? key + FLOW_RUF : key], got = e ? +e.recv || 0 : 0;
  return { vs, pending: flowR2(Math.max(0, vs - got)), blocked: false };
}
/** The Received cell for one line under the rule above: a tick that fills the printer's figure, and the box (at most that much). */
/* NOT MANDATORY ANY MORE (Ravi, 16 Nov: "jab tak vendor nahi bhej raha h me receive nahi kar pa rha hu — isko mandatory mat karo"). What
 * the printer said it sent is still offered as a tick that fills the box; but a line it said nothing about, or more than it said, can be
 * typed — up to what is still to come on the line, which every save checks. */
function flowVsRecvCell(attr, id, pv, unit, value, extra) {
  const box = `<input ${attr}="${esc(id)}" type="number" min="0" step="${unit === 'pcs' ? 1 : 0.01}" value="${esc(String(value || ''))}" placeholder="0" onfocus="this.select()" style="width:72px;padding:3px 6px;font-size:12px;text-align:right"${extra || ''}>`;
  if (pv.free) return box;   // no vendor order known: typed as before
  /* 15 Dec: nothing sent (or all of it in) = no box at all, only the reason — there is nothing to take in */
  if (pv.blocked || !(pv.pending > 0)) return `<div style="font-size:10.5px;color:#b45309;white-space:normal">${pv.blocked ? 'waiting — the printer has not sent it yet' : 'all the printer sent is in'}</div>`;
  return `<label style="display:inline-flex;gap:4px;align-items:center;margin:0 6px 0 0;font-size:12px;white-space:nowrap" title="Take in what the printer says it sent"><input type="checkbox" data-flfill="${esc(String(pv.pending))}" style="width:auto;margin:0"${+value >= pv.pending ? ' checked' : ''}>${esc(flowQtyTxt(pv.pending, unit))}</label>`
    + box;
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  /* the tick fills the box with the printer's figure (or clears it); a figure typed over it comes back down to it */
  document.addEventListener('change', e => { const t = e.target; if (!t || !t.dataset || t.dataset.flfill == null) return;
    const td = t.closest && t.closest('td'), inp = td && td.querySelector('input[type="number"]'); if (!inp) return;
    inp.value = t.checked ? t.dataset.flfill : ''; inp.dispatchEvent(new Event('input', { bubbles: true })); });
  document.addEventListener('input', e => { const t = e.target; if (!t || t.type !== 'number' || !t.max || !(t.dataset && (t.dataset.fldq != null || t.dataset.flrm != null))) return;
    if (+t.value > +t.max) t.value = t.max;
    const td = t.closest && t.closest('td'), tick = td && td.querySelector('[data-flfill]'); if (tick) tick.checked = +t.value >= +t.max && +t.value > 0; }, true);
}
/** The save-side check of the same rule: '' when fine, else what is wrong with this line. */
function flowVsCheck(key, ruffle, unit, poNo, q, what) {
  /* 12 Nov mandatory; 16 Nov not mandatory (Ravi: "jab tak vendor nahi bhej raha h me receive nahi kar pa rha hu"); 15 Dec mandatory again
   * (Ravi: "when a vendor sends an article only then can the receiving be done — until then it cannot"). recvFree (tests only) still switches it off. */
  const must = true;
  if (!must) return '';
  const pv = flowVsPending(key, ruffle, unit, poNo);
  if (pv.free) return '';
  if (pv.blocked) return `${what}: the printer has not said it sent this — ask them to enter it on their portal`;
  if (q > pv.pending + 1e-9) return `${what}: ${flowQtyTxt(q, unit)} is more than the ${flowQtyTxt(pv.pending, unit)} the printer says it sent and we have not taken in`;
  return '';
}
const flowDueDay = iso => { const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? m[3] + '-' + m[2] + '-' + m[1] : ''; };
/* EXTRA PIECES TO APPROVE (Ravi, 16 Nov: "if it's more than that, don't count them until approved by Ravi"; any admin may answer).
 * Every batch a printer entered beyond its order (vSent ask, vendor-portal.js) that nobody has answered. Approve: it counts as sent and
 * the line's order grows by it, so the challan person can receive it. Reject: it never counts. The answer is written on the batch itself,
 * so the printer's portal shows it at once. Errors: a failed save is said in the window in red and nothing changes.
 * Since 19 Nov it is asked on the printer's view, for the printer on screen (vendors/portal/printer-receive.js). */
function flowExtraAsks(code) {
  if (typeof vpVsAll !== 'function' || typeof VO === 'undefined' || !VO.rows) return [];
  const out = [];
  VO.rows.forEach(o => { if (!o || (code && obUC(o.vendorCode) !== obUC(code))) return;
    vpVsAll(o).filter(vpVsWaits).forEach(b => {
      const l = voLines(o).find(x => vpVsOf(o, x).some(y => y.key === b.key)) || null;
      out.push({ o, b, l: l || {}, ord: l ? vpOrdOf(o, l) : 0, before: l ? vpVsSum(vpVsOf(o, l)) : 0 });
    }); });
  return out.sort((a, b) => String(a.b.at).localeCompare(String(b.b.at)));
}
function flowExtraHtml(code) {
  const asks = flowExtraAsks(code);
  if (!asks.length) return '<div class="muted" style="padding:16px;text-align:center">Nothing is waiting for approval.</div>';
  return `<table class="xl" style="width:100%"><thead><tr><th style="text-align:left">Printer</th><th style="text-align:left">Order</th><th style="text-align:left">Item</th><th>Ordered</th><th>Sent before</th><th>Extra asked</th><th></th></tr></thead><tbody>`
    + asks.map(a => { const k = a.o.vendorCode + '|' + a.o.id + '|' + a.b.key, u = a.b.unit || 'pcs';
      return `<tr><td style="text-align:left"><b>${esc(a.o.vendorName || a.o.vendorCode)}</b></td><td style="text-align:left">${esc(a.o.orderNo || a.o.id)}<div class="muted" style="font-size:11px">${esc(vpVsWhen(a.b.at))}</div></td>`
        + `<td style="text-align:left">${esc(a.l.articleSubtype || a.l.articleType || a.l.fabricType || '')}<div class="muted" style="font-size:11px">${esc([a.l.color, a.b.sku].filter(Boolean).join(' · '))}</div></td>`
        + `<td class="num">${esc(flowQtyTxt(a.ord, u))}</td><td class="num">${esc(flowQtyTxt(a.before, u))}</td><td class="num"><b style="color:#b45309">+${esc(flowQtyTxt(+a.b.qty, u))}</b></td>`
        + `<td style="white-space:nowrap"><button type="button" data-flxok="${esc(k)}" style="width:auto;padding:4px 12px;font-size:12px;background:#166534;border-color:#166534">Approve</button> `
        + `<button type="button" class="ghost" data-flxno="${esc(k)}" style="width:auto;padding:4px 12px;font-size:12px">Reject</button></td></tr>`; }).join('') + '</tbody></table>';
}
async function flowExtraAnswer(k, yes) {
  if (!ME.admin) return 'Only an admin can approve extra pieces.';
  const [code, id, key] = String(k).split('|'), o = flowVoIndex().get(code + '/' + id), b = o && o.vSent && o.vSent[key];
  if (!b || !vpVsWaits(b)) return 'That request is not waiting any more — press Refresh.';
  const val = { at: new Date().toISOString(), by: ME.email || '' }, field = yes ? 'approved' : 'rejected';
  try { await ptPut(`pt_vendorOrders/${code}/${id}/vSent/${key}/${field}`, val); } catch (e) { return 'Could not save: ' + (e.message || e); }
  /* A new order and a new list, not a changed one: what is worked out from the list (what each line may still take in) is worked out again. */
  const now = Object.assign({}, o, { vSent: Object.assign({}, o.vSent, { [key]: Object.assign({}, b, { [field]: val }) }) });
  VO.rows = VO.rows.map(r => (r === o ? now : r));
  flowExtraAnswer.said = `${yes ? 'Approved' : 'Rejected'}: +${flowQtyTxt(+b.qty, b.unit || 'pcs')} on ${o.orderNo || o.id}${yes ? ' — it can be received now.' : ' — it does not count.'}`;
  return '';
}
/** The window for one printer's extras; `after` runs when it is closed (the printer's view reads that printer's orders again). */
function flowExtraOpen(code, after) {
  ptOpenDialog({ title: 'Extra pieces to approve',
    subtitle: 'The printer entered more than was ordered. The extra does not count, and cannot be received, until it is approved.',
    html: `<div id="flxBody" data-code="${esc(code || '')}">` + flowExtraHtml(code) + '</div><div id="flxMsg" class="muted" style="margin-top:8px"></div>',
    saveLabel: 'Done', onSave: async () => { if (after) await after(); return ''; }, onCancel: after || null });   // closed any way, the answers are read again
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('click', async e => {
  const t = e.target; if (!t || !t.closest) return;
  const b = t.closest('[data-flxok], [data-flxno]'); if (!b || b.disabled) return;
  e.preventDefault(); b.disabled = true;
  const yes = b.hasAttribute('data-flxok'), er = await flowExtraAnswer(b.getAttribute(yes ? 'data-flxok' : 'data-flxno'), yes);
  const body = document.getElementById('flxBody'), msg = document.getElementById('flxMsg');
  if (body) body.innerHTML = flowExtraHtml(body.getAttribute('data-code') || '');
  if (msg) { msg.className = er ? 'err' : 'muted'; msg.textContent = er || flowExtraAnswer.said; }
});
/* RECEIVED HERE, AGAINST THE ORDER (Ravi, 23 Oct: "printed fabric in me wo sare order dikhne chahiye jo mene printero ko order
 * kiye hue h and bahi par challan wala banda receiving le"). Receive from a printer: every line it owes, each starting at 0.
 * What came is put on the line's open challans, oldest first, up to what each still owes. What came beyond the cloth on
 * challans — the RFD team never made one — goes on ONE record challan for that printer (noChallan): its cloth given and
 * received in the same breath, closed, and taken off RFD stock unless the box is cleared. */
const flowDueOf = key => flowDueRows('', false).filter(x => (x.code || x.printer) === key);
function flowDueOpenChs(lineKey) {
  return Object.values(FLOW.ch || {}).filter(c => c && !c.cancelled && !c.closed).map(c => {
    const l = (c.lines || []).find(y => y.key === lineKey && !y.ruffleOnly && !flowChMoved(c, y)); if (!l) return null;
    return { c, l, rem: flowR2(Math.max(0, flowChSent(l) - (flowChRecv(c)[lineKey] || 0))) };
  }).filter(y => y && y.rem > 0).sort((a, b) => String(a.c.date || '').localeCompare(String(b.c.date || '')) || String(a.c.no).localeCompare(String(b.c.no)));
}
/* RECEIVED ON THE DAY IT CAME (Vishesh, 23 Nov: "any date of issue is to be fixed but receiving date can be changed"): a
 * receipt can be dated back to the day the goods came — never after today, never before they were given (the challan's date).
 * '' when the date is fine. */
function flowRecvDateErr(date, given) {
  if (date > dToday()) return `The goods cannot have come after today (${dToday()}). Put the day they came.`;
  if (given && date < given) return `The goods cannot have come before ${given}, the day they were given. Put the day they came.`;
  return '';
}
/* A CHANGED RECEIVE DATE WAITS FOR ACCOUNTS (Vishesh, 23 Nov). A receipt typed for any day but today is saved on TODAY and carries
 * the typed day as a request: dateAsk = { date, status: 'waiting' | 'approved' | 'refused', by, at, decidedBy, decidedAt, why }.
 * Until it is approved every screen counts the receipt on today. Deciding is Ravi's or the accounts head's (right gdpoappr);
 * the decision is a compare-and-set on the request (put back if the date cannot be written), so two people deciding at once cannot both win: the second is told
 * "already decided". Saving the receipt fails loudly (the dialog says so); the bell only reads. */
const flowDateMay = () => flowMay('gdpoappr');
/** The request for a typed day, or null when the day is today (nothing to ask). */
function flowDateAsk(typed) {
  if (!typed || typed === dToday()) return null;
  return { at: new Date().toISOString(), by: ME.email || '', date: typed, status: 'waiting' };   // keys in the database's own order, so the compare-and-set below matches
}
/** The small note on a receipt whose changed day is still waiting: '' for every other receipt. */
function flowDateAskNote(rc) {
  return rc && rc.dateAsk && rc.dateAsk.status === 'waiting' ? `asked: ${rc.dateAsk.date} — waiting for accounts` : '';
}
/** Every receipt whose changed day waits for accounts: [{ no, id, rc, ask, ch }], oldest ask first. */
function flowDateAsksWaiting(chs) {
  const out = [];
  Object.entries(chs || FLOW.ch || {}).forEach(([no, ch]) => Object.entries((ch && ch.receipts) || {}).forEach(([id, rc]) => {
    if (rc && rc.dateAsk && rc.dateAsk.status === 'waiting') out.push({ no, id, rc, ask: rc.dateAsk, ch });
  }));
  return out.sort((a, b) => String(a.ask.at || '').localeCompare(String(b.ask.at || '')));
}
/** Approve (the receipt moves to the asked day) or refuse (it stays today; the reason is kept). '' when done, else what stopped it. */
async function flowDateDecide(no, id, ok, why) {
  if (!flowDateMay()) return 'Only Ravi, or the accounts head, can decide a changed receive date.';
  const rc = (((FLOW.ch || {})[no] || {}).receipts || {})[id], ask = rc && rc.dateAsk;
  if (!ask || ask.status !== 'waiting') return 'Already decided — press Refresh.';
  if (!ok && !String(why || '').trim()) return 'Type why the date is refused, so the store knows.';
  const decided = Object.assign({}, ask, { status: ok ? 'approved' : 'refused', decidedBy: ME.email || '', decidedAt: new Date().toISOString() }, ok ? {} : { why: String(why).trim() });
  const path = `pt_flowChallans/${no}/receipts/${id}`, moves = ok ? { [path + '/date']: ask.date } : {};
  try {
    if (typeof ptCas === 'function') {
      if (await ptCas(path + '/dateAsk', ask, decided)) { await flowLoad(true); return 'Already decided by someone else — the screen has been read again.'; }
      try { if (ok) await ptPatch(moves); } catch (e) { try { await ptCas(path + '/dateAsk', decided, ask); } catch (e2) { /* it stays decided; the message below says the date did not move */ } throw e; }   // the date did not move: the ask waits again
    } else await ptPatch(Object.assign({ [path + '/dateAsk']: decided }, moves));
  } catch (e) { return 'Could not save: ' + (e.message || e); }
  const nr = Object.assign({}, rc, { dateAsk: decided }, ok ? { date: ask.date } : {});
  FLOW.ch = Object.assign({}, FLOW.ch, { [no]: Object.assign({}, FLOW.ch[no], { receipts: Object.assign({}, FLOW.ch[no].receipts, { [id]: nr }) }) });
  return '';
}
async function flowDueRecvSave(key, got, o) {
  const rows = flowDueOf(key); if (!rows.length) return 'Nothing is owed by that printer any more — press Refresh.';
  const typed = (o && o.date) || dToday(), note = (o && o.note) || '', deduct = !(o && o.deduct === false), now = new Date().toISOString();
  const badDay = flowRecvDateErr(typed, ''); if (badDay) return badDay;
  const date = dToday(), dateAsk = flowDateAsk(typed);   // a changed day is saved as today, with the ask beside it
  const per = new Map(), extra = [], bad = [];
  rows.forEach(x => {
    const q = flowR2(+got[x.l.key] || 0); if (!(q > 0)) return;
    if (x.unit === 'pcs' && q !== Math.round(q)) return bad.push(`${x.sku}: pieces are whole`);
    const most = flowMostOf(x.unit, x.need, x.back);
    if (q > most + 1e-9) return bad.push(`${x.orderNo} ${x.sku}: ${flowQtyTxt(q, x.unit)} is more than the ${flowQtyTxt(most, x.unit)} still to come`);
    if (!x.test && flowVsRuleOn()) { const vb = flowVsCheck(x.l.key, false, x.unit, x.po, q, `${x.orderNo} ${x.sku}`); if (vb) return bad.push(vb); }
    let rest = q, last = '';
    flowDueOpenChs(x.l.key).forEach(({ c, rem }) => { last = c.no; if (rest <= 0) return; const t = flowR2(Math.min(rest, rem)); rest = flowR2(rest - t);
      const e = per.get(c.no) || per.set(c.no, {}).get(c.no); e[x.l.key] = flowR2((e[x.l.key] || 0) + t); });
    /* ONLY CLOTH THAT NEVER WENT ON A CHALLAN IS "NO RFD CHALLAN". The up-to-10% over on cloth that did go on one
     * (shrinkage, roll ends) is that challan's: its cloth already left RFD stock with the challan, and putting the over
     * on a no-challan record took it off RFD stock a second time. */
    const noCh = flowR2(Math.min(rest, x.notSent)), over = flowR2(rest - noCh);
    if (over > 0 && last) { const e = per.get(last) || per.set(last, {}).get(last); e[x.l.key] = flowR2((e[x.l.key] || 0) + over); }
    const ex = flowR2(noCh + (over > 0 && !last ? over : 0));
    if (ex > 0) extra.push({ x, q: ex });
  });
  if (bad.length) return bad.join(' · ');
  if (!per.size && !extra.length) return 'Type what came back for at least one line.';
  for (const no of per.keys()) { const g = await flowGuard('ch_' + no); if (g) return g; }
  const patch = {}, made = [], chNew = Object.assign({}, FLOW.ch);
  per.forEach((items, no) => {
    const c = FLOW.ch[no], recv = flowChRecv(c), id = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const rc = { date, items, note, at: now, by: ME.email || '', via: 'printed fabric in' };
    if (dateAsk) rc.dateAsk = dateAsk;
    patch[`pt_flowChallans/${no}/receipts/${id}`] = rc;
    const allBack = (c.lines || []).every(l => flowChMoved(c, l) || (recv[l.key] || 0) + (items[l.key] || 0) >= flowChSent(l) - 0.01);
    const nc = Object.assign({}, c, { receipts: Object.assign({}, c.receipts, { [id]: rc }) });
    if (allBack) { nc.closed = patch[`pt_flowChallans/${no}/closed`] = { at: now, by: ME.email || '', why: 'all received' }; }
    chNew[no] = nc;
  });
  if (extra.length) {
    const x0 = extra[0].x, test = extra.every(e => e.x.test), orders = [...new Set(extra.map(e => e.x.orderNo))];
    const lines = extra.map(({ x, q }) => Object.assign({}, x.l, { orderNo: x.orderNo, extras: [], pcs: x.unit === 'pcs' ? q : (x.mPerPc ? Math.round(q / x.mPerPc) : 0), metres: flowR2(x.unit === 'pcs' ? q * x.mPerPc : q) }));
    let no = await flowServerNo(flowChallanNo(date, test));
    const ch = { no, date, orderNo: orders.join(', '), orders, vendor: { code: x0.code, name: x0.printer }, at: now, by: ME.email || '',
      recordOnly: true, noChallan: true, deduct, note: 'Printed goods received with no RFD challan — the cloth went without one' + (note ? ' · ' + note : ''),
      lines, receipts: { r0: Object.assign({ date, at: now, by: ME.email || '', items: Object.fromEntries(extra.map(({ x, q }) => [x.l.key, q])), note, via: 'printed fabric in' }, dateAsk ? { dateAsk } : {}) },
      closed: { at: now, by: ME.email || '', why: 'received with no RFD challan — record' } };
    for (let k = 0, taken = []; ; k++) {
      let er = ''; try { er = await flowClaim('pt_flowChallans/' + no, ch); } catch (e) { return 'Could not save: ' + (e.message || e); }
      if (!er) break;
      if (k === 0) await flowChSeenFresh();   // the number was taken: read the numbers the server holds (18 Nov)
      if (k >= 15) return 'Could not get a free challan number — press Refresh and try again.';
      taken.push(no); no = flowChallanNo(date, test, taken); ch.no = no;
    }
    if (typeof ptCas !== 'function') patch['pt_flowChallans/' + no] = ch;
    chNew[no] = ch; made.push(no);
  }
  try { if (Object.keys(patch).length) await ptPatch(patch); } catch (e) { return 'Could not save: ' + (e.message || e); }
  FLOW.ch = chNew;
  flowDueRecvSave.said = `Received from ${rows[0].printer}${per.size ? ` on ${[...per.keys()].join(', ')}` : ''}${made.length ? `${per.size ? '; ' : ' — '}no RFD challan for some of it, recorded on ${made.join(', ')}` : ''}.`;
  return '';
}
function flowDueRecvOpen(key, only) {
  /* ONE ORDER ONLY (Ravi, 16 Nov: "SHP board me yadi kisi printer se receive kare to only bahi order receive ho n ki sabhi orders show ho"):
   * opened from a board row, the dialog holds that order's lines from this printer — its own SKU first, else every line of the order. */
  let rows = flowDueOf(key);
  if (only && only.orderNo) {
    const U = s => String(s || '').trim().toUpperCase(), ord = rows.filter(x => U(x.orderNo) === U(only.orderNo));
    const mine = ord.filter(x => U(x.sku) === U(only.sku));
    rows = mine.length ? mine : ord;
    if (!rows.length) { if (typeof only.none === 'function') only.none(); return; }
  }
  if (!rows.length) return;
  const pic = sku => (typeof ptImgSpan === 'function' ? ptImgSpan(sku, 40) : '');
  ptOpenDialog({
    title: `Receive from ${rows[0].printer}`,
    subtitle: `${nf(rows.length)} line(s) this printer owes. Each line offers only what the printer says it sent on its portal — tick it, or type less if fewer came. Never more. A line left empty stays owed.`,
    /* SEARCH (Ravi, 23 Oct: "add search bar in this bucket jisase sku ya color name dal kar receiving qty add kar sake abhi scroll
     * karke dekhna padega"): typing hides the lines that do not match — what was typed in a hidden line stays and is saved. The
     * figures sit in one column so the box to type in is on screen without scrolling sideways. */
    html: `<div class="ptgrid" style="grid-template-columns:1fr 2fr"><label>Date<input id="fldrDate" type="date" value="${esc(dToday())}" max="${esc(dToday())}" title="The day the goods came — today or earlier"></label>
      <label>Search<input id="fldrQ" type="search" placeholder="SKU, colour, order, printed fabric…" autocomplete="off"></label></div>
      <div id="fldrN" class="muted" style="font-size:12px;margin-top:6px">${nf(rows.length)} line(s)</div>
      <div class="xlwrap" style="max-height:52vh;margin-top:4px"><table class="xl" style="width:100%;table-layout:fixed"><colgroup><col style="width:52px"><col><col style="width:130px"><col style="width:120px"></colgroup>
      <thead><tr><th>Photo</th><th style="text-align:left">Order · what comes back</th><th>Still to come</th><th>Received now</th></tr></thead><tbody>
      ${rows.map((x, i) => `<tr data-fldrow="${i}" data-hay="${esc(flowDueHay(x))}"><td>${pic(x.sku)}</td><td style="text-align:left;white-space:normal"><b>${esc(x.orderNo)}</b> · ${flowChLineWhat(x.l, true)}</td>
        <td class="num"><b>${flowQtyTxt(x.left, x.unit)}</b>${x.withPrinter ? `<div class="muted" style="font-size:10.5px">${flowQtyTxt(x.withPrinter, x.unit)} cloth with printer</div>` : ''}${x.notSent ? `<div style="font-size:10.5px;color:#b45309">${flowQtyTxt(x.notSent, x.unit)} RFD not sent</div>` : ''}</td>
        <td class="num" style="white-space:nowrap">${x.test || !flowVsRuleOn() ? `<input data-fldq="${i}" type="number" min="0" step="${x.unit === 'pcs' ? 1 : 0.01}" value="0" onfocus="this.select()" style="width:72px;padding:3px 6px;font-size:12px"> ${x.unit}`
          : flowVsRecvCell('data-fldq', i, flowVsPending(x.l.key, false, x.unit, x.po), x.unit, '')}</td></tr>`).join('')}
      </tbody></table></div>
      <label style="display:flex;gap:6px;align-items:center;margin-top:8px"><input id="fldrDed" type="checkbox" checked style="width:auto"> Where no RFD challan was made, take that cloth off RFD stock (it left the store without one)</label>
      <label style="display:block;margin-top:8px">Note (lot, vehicle, quality…)<input id="fldrNote"></label>`,
    memory: 'flowReceive',  // my previous entry in grey (core/form-memory.js)
    saveLabel: 'Received',
    onSave: async () => {
      const got = {}; rows.forEach((x, i) => { const v = +((document.querySelector(`[data-fldq="${i}"]`) || {}).value || 0); if (v > 0) got[x.l.key] = v; });
      const er = await flowDueRecvSave(key, got, { date: $('fldrDate').value, note: ($('fldrNote').value || '').trim(), deduct: !!$('fldrDed').checked });
      if (er) return er;
      renderFlow(); $('flMsg').className = 'muted'; $('flMsg').textContent = flowDueRecvSave.said;
      if (only && typeof only.after === 'function') only.after(flowDueRecvSave.said);
      return '';
    },
  });
  const qb = typeof document !== 'undefined' && document.getElementById && document.getElementById('fldrQ');
  if (qb && qb.addEventListener) { qb.addEventListener('input', () => flowDueRecvFilter(qb.value)); try { qb.focus(); } catch (e) { /* no focus */ } }
  if (typeof ptImgFill === 'function') ptImgFill(rows.map(x => x.sku), false, typeof ptImgPatch === 'function' ? ptImgPatch : null);
}
/** What a receive line is found by: order, SKU, colour, printed fabric SKU, fabric, item. */
function flowDueHay(x) {
  const p = (x.l && x.l.print) || {}; let m = {}; try { m = cutSkuOf(x.sku) || {}; } catch (e) { m = {}; }
  return [x.orderNo, x.sku, m.color, x.l && x.l.item, p.code, (p.sides || []).map(sd => sd.code).join(' '), p.label, x.l && x.l.fabric].filter(Boolean).join(' ').toLowerCase();
}
/** Show only the lines matching every word typed; the count says how many, and how many have a figure typed. */
function flowDueRecvFilter(q) {
  if (typeof document === 'undefined' || !document.querySelectorAll) return;
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean); let shown = 0, typed = 0, all = 0;
  document.querySelectorAll('[data-fldrow]').forEach(tr => { all++;
    const on = words.every(w => String(tr.getAttribute('data-hay') || '').includes(w)); tr.style.display = on ? '' : 'none'; if (on) shown++;
    const inp = tr.querySelector && tr.querySelector('[data-fldq]'); if (inp && +inp.value > 0) typed++; });
  const n = document.getElementById('fldrN'); if (n) n.textContent = (words.length ? `${nf(shown)} of ${nf(all)} line(s)` : `${nf(all)} line(s)`) + (typed ? ` · ${nf(typed)} with a figure typed` : '');
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('input', e => {
  const t = e.target; if (t && t.dataset && t.dataset.fldq != null) { const q = document.getElementById && document.getElementById('fldrQ'); flowDueRecvFilter(q ? q.value : ''); }
});
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('click', e => {
  const t = e.target; const b = t && t.closest && t.closest('[data-fldrc]'); if (!b) return; e.preventDefault(); flowDueRecvOpen(b.getAttribute('data-fldrc'));
});
/* DUE DATES · REMIND (Ravi, 3 Nov: "vendor portal me due date ka kya hota h, kyu uski koi notification nahi aati"). The due date of a
 * line is the cut date PPC planned (plan.dates.cut — the same date the printer's vendor order carries). Per printer: what is past it
 * with the cloth already with them, what falls due today or in the next FLOW_REM_SOON days, and what is held up because our RFD has not
 * gone — that last is not the printer's delay and is never put in their reminder. "WhatsApp reminder" opens WhatsApp with the late
 * lines typed in (wa.me: there is no WhatsApp API key), to the cellphone on the printer's Vendors record; a person presses Send.
 * When it was opened is kept on this computer only, and is said as "opened", not "sent". */
const FLOW_REM = { open: '' };
/** Days from one ISO day to another (vendor-orders.js has voDays; this screen can load without it). */
const flowRemDays = (a, b) => { const x = Date.parse(String(a || '').slice(0, 10) + 'T00:00:00'), y = Date.parse(String(b || '').slice(0, 10) + 'T00:00:00'); return isFinite(x) && isFinite(y) ? Math.round((y - x) / 864e5) : null; };
const FLOW_REM_SOON = 3;   // the same three days the printer's portal calls "due soon" (VO_SOON)
const FLOW_REM_KEY = 'flowRemOpened';
function flowRemOf(x, today) {
  if (!(x.withPrinter > 0.001)) return 'wait';
  if (!x.due) return '';
  const d = flowRemDays(x.due, today); if (d == null) return '';
  return d > 0 ? 'late' : d === 0 ? 'today' : -d <= FLOW_REM_SOON ? 'soon' : 'later';
}
function flowRemPrinters(testOnly) {
  const today = dToday(), by = new Map();
  flowDueRows('', testOnly).forEach(x => {
    const k = x.code || x.printer, st = flowRemOf(x, today);
    const e = by.get(k) || by.set(k, { code: k, name: x.printer, late: [], today: [], soon: [], later: [], wait: [], none: [], max: 0 }).get(k);
    const days = st === 'late' ? flowRemDays(x.due, today) : 0;
    e[st || 'none'].push(Object.assign({}, x, { st, days }));
    if (days > e.max) e.max = days;
  });
  return [...by.values()].sort((a, b) => b.late.length - a.late.length || b.max - a.max || a.name.localeCompare(b.name));
}
/** The printer's cellphone from its Vendors record (then its sign-in), as wa.me wants it: country code and digits only. */
function flowRemPhone(code) {
  const v = ptList((PTG.masters || {}).vendor).find(y => y && String(y.code) === String(code)) || {};
  const m = (typeof VO !== 'undefined' && VO.map && VO.map[code]) || {};
  let d = String(v.phone || m.phone || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '0') d = d.slice(1);
  if (d.length === 10) d = '91' + d;
  return d.length >= 11 && d.length <= 13 ? d : '';
}
const flowRemWhat = x => { const p = (x.l && x.l.print) || {}; let m = {}; try { m = cutSkuOf(x.sku) || {}; } catch (e) { m = {}; }
  const colour = x.r.color || m.color || '';
  return x.unit === 'm' ? [p.code || x.sku, colour, x.l.fabric].filter(Boolean).join(' ') : [x.sku, colour, x.r.size || m.size].filter(Boolean).join(' '); };
/** The reminder's text: the late lines, oldest first, ten at most — the rest are on their portal. */
function flowRemText(g) {
  const late = g.late.slice().sort((a, b) => b.days - a.days || a.orderNo.localeCompare(b.orderNo));
  const soon = g.today.length + g.soon.length;
  const dm = iso => flowDueDay(iso).slice(0, 5);
  const lines = late.slice(0, 10).map(x => `• ${x.orderNo} · ${flowRemWhat(x)} — ${flowQtyTxt(x.withPrinter, x.unit)}, due ${dm(x.due)} (${nf(x.days)} day${x.days === 1 ? '' : 's'} late)`);
  return `${g.name} — reminder from Ridhi Home & Living (${flowDueDay(dToday())})\n\n`
    + (late.length ? `${nf(late.length)} line(s) are past their due date. The cloth is already with you:\n\n${lines.join('\n')}`
      + (late.length > 10 ? `\n…and ${nf(late.length - 10)} more — every line is on your portal.` : '') : 'Nothing is past its due date.')
    + (soon ? `\n\n${nf(soon)} more line(s) fall due in the next ${FLOW_REM_SOON} days.` : '')
    + '\n\nPlease send them and record each batch under "Vendor sent" on the portal.';
}
function flowRemSeen() { try { return JSON.parse(localStorage.getItem(FLOW_REM_KEY) || '{}') || {}; } catch (e) { return {}; } }
function flowRemOpen(code, testOnly) {
  const g = flowRemPrinters(testOnly).find(y => y.code === code); if (!g) return 'Nothing is owed by that printer any more — press Refresh.';
  if (!g.late.length) return `Nothing of ${g.name}'s is past its due date.`;
  const ph = flowRemPhone(code); if (!ph) return `${g.name} has no cellphone on its Vendors record (Setup → Masters → Vendors).`;
  const url = 'https://wa.me/' + ph + '?text=' + encodeURIComponent(flowRemText(g));
  try { window.open(url, '_blank', 'noopener'); } catch (e) { return 'Could not open WhatsApp: ' + (e.message || e); }
  const seen = flowRemSeen(); seen[code] = new Date().toISOString();
  try { localStorage.setItem(FLOW_REM_KEY, JSON.stringify(seen)); } catch (e) { /* not kept */ }
  FLOW.said = `WhatsApp opened for ${g.name} with ${nf(g.late.length)} late line(s) — press Send there.`;
  return '';
}
/** How many lines are late at every printer — the count on the tab. */
const flowRemLateN = testOnly => flowRemPrinters(testOnly).reduce((t, g) => t + g.late.length, 0);
function flowRemTable(testOnly) {
  const gs = flowRemPrinters(testOnly), seen = flowRemSeen(), sum = k => gs.reduce((t, g) => t + g[k].length, 0);
  const when = iso => { const d = new Date(iso); if (isNaN(d)) return ''; const t = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    return (ptIsoDate(iso) === dToday() ? 'today ' : flowDueDay(ptIsoDate(iso)) + ' ') + t; };
  const tile = (n, label, bg, fg) => `<div style="background:${bg};border-radius:8px;padding:6px 2px;text-align:center"><div style="font-size:18px;font-weight:700;color:${fg}">${nf(n)}</div><div style="font-size:11px;color:${fg}">${label}</div></div>`;
  const strip = `<div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;font-size:13px;padding:2px 2px 10px">`
    + `<span><b style="color:var(--bad);font-size:17px">${nf(sum('late'))}</b> line(s) late at printers</span>`
    + `<span><b style="font-size:17px">${nf(sum('today'))}</b> due today</span><span><b style="font-size:17px">${nf(sum('soon'))}</b> due in the next ${FLOW_REM_SOON} days</span>`
    + `<span style="color:#92400e"><b style="font-size:17px">${nf(sum('wait'))}</b> waiting for our RFD cloth — not the printer's delay</span>`
    + `<span class="muted" style="font-size:12px">Due date = the cut date PPC planned · today ${esc(flowDueDay(dToday()))}</span></div>`;
  const cards = gs.map(g => { const ph = flowRemPhone(g.code), at = seen[g.code];
    return `<div style="background:#fff;border:1px solid var(--line,#e5e8ee);border-radius:12px;padding:12px 14px;display:flex;flex-direction:column;gap:9px">
      <div style="display:flex;gap:8px;align-items:baseline"><b style="font-size:14.5px">${esc(g.name)}</b><span class="muted" style="font-size:12px">${esc(g.code)}${ph ? ' · ••••' + esc(ph.slice(-4)) : ' · no cellphone'}</span></div>
      <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px">${tile(g.late.length, g.late.length ? 'late · up to ' + nf(g.max) + ' d' : 'late', '#fdecec', '#991b1b')}${tile(g.today.length, 'due today', '#f1f5f9', '#334155')}${tile(g.soon.length, 'next ' + FLOW_REM_SOON + ' days', '#f1f5f9', '#334155')}${tile(g.wait.length, 'our cloth due', '#fdf3e2', '#92400e')}</div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <button type="button" data-flrem="${esc(g.code)}" style="width:auto;padding:6px 12px;font-size:12.5px;background:#166534;border-color:#166534"${g.late.length && ph ? '' : ' disabled'} title="${ph ? 'Opens WhatsApp with the late lines typed in — you press Send' : 'No cellphone on this printer\'s Vendors record'}">WhatsApp reminder</button>
        <button type="button" class="${FLOW_REM.open === g.code ? '' : 'ghost'}" data-flremshow="${esc(g.code)}" style="width:auto;padding:6px 12px;font-size:12.5px">${FLOW_REM.open === g.code ? 'Hide lines' : 'Show lines'}</button>
        <span class="muted" style="font-size:11.5px">${at ? 'WhatsApp opened ' + esc(when(at)) + ' on this computer' : g.late.length ? 'not reminded from this computer' : 'nothing late'}</span></div></div>`; }).join('');
  const g = gs.find(y => y.code === FLOW_REM.open);
  let lines = '';
  if (g) {
    const ls = g.late.concat(g.today, g.soon).sort((a, b) => String(a.due).localeCompare(String(b.due)) || a.orderNo.localeCompare(b.orderNo));
    lines = `<div style="background:#fff;border:1px solid var(--line,#e5e8ee);border-radius:12px;overflow:hidden;margin-top:12px">
      <div style="background:#fdf0e8;padding:8px 14px;font-weight:700;font-size:13px">${esc(g.name)} — ${nf(g.late.length)} late, ${nf(g.today.length + g.soon.length)} due soon <span style="font-weight:500;color:#6b7686;font-size:12px;margin-left:8px">oldest due first · cloth already with them</span></div>
      <table class="xl" style="width:100%"><thead><tr><th style="text-align:left">Order ID</th><th style="text-align:left">Item</th><th>Size</th><th class="num">With printer</th><th style="text-align:left">Due date</th><th style="text-align:left">Challan</th></tr></thead><tbody>`
      + (ls.map(x => { let m = {}; try { m = cutSkuOf(x.sku) || {}; } catch (e) { m = {}; }
        return `<tr><td style="text-align:left"><b>${esc(x.orderNo)}</b></td><td style="text-align:left;font-size:12px">${flowChLineWhat(x.l, true)}</td>
          <td style="font-size:12px">${esc(x.r.size || m.size || '') || '<span class="muted">—</span>'}</td><td class="num"><b>${flowQtyTxt(x.withPrinter, x.unit)}</b></td>
          <td style="text-align:left;font-size:12px">${typeof voDueHtml === 'function' ? voDueHtml({ due: x.due, st: x.st, days: x.days }) : esc(flowDueDay(x.due))}</td><td style="text-align:left;font-size:12px">${esc(x.challan) || '<span class="muted">—</span>'}</td></tr>`; }).join('')
        || '<tr><td colspan="6" class="muted" style="padding:14px">Nothing of theirs is late or due in the next days.</td></tr>') + '</tbody></table></div>';
  }
  return `<tbody><tr><td style="text-align:left;padding:4px 2px;border:0;background:transparent">${strip}`
    + (gs.length ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:12px">${cards}</div>` : '<div class="muted" style="padding:16px">Nothing is owed by a printer.</div>')
    + lines + '</td></tr></tbody>';
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('click', e => {
  const t = e.target; if (!t || !t.closest) return;
  const r = t.closest('[data-flrem]'), s = t.closest('[data-flremshow]'); if (!r && !s) return;
  e.preventDefault();
  if (s) { const k = s.getAttribute('data-flremshow'); FLOW_REM.open = FLOW_REM.open === k ? '' : k; renderFlow(); return; }
  if (r.disabled) return;
  const er = flowRemOpen(r.getAttribute('data-flrem'), FLOW.testOnly != null ? FLOW.testOnly : flowTestOnly());
  renderFlow(); $('flMsg').className = er ? 'err' : 'muted'; $('flMsg').textContent = er || FLOW.said;
});
function flowDueXl(q, testOnly) {
  const rows = flowDueRows(q, testOnly); if (!rows.length) return 'Nothing is owed by a printer.';
  const out = [['Printer', 'Order', 'Order date', 'For SKU', 'Printed fabric SKU', 'Fabric', 'Unit', 'To print', 'Cloth with printer', 'RFD not sent yet', 'Back so far', 'Still to come', 'Challan', 'Print order']];
  rows.forEach(x => out.push([x.printer, x.orderNo, x.orderDate, x.sku, x.unit === 'm' ? ((x.l.print && x.l.print.code) || '') : '', x.l.fabric, x.unit, x.need, x.withPrinter, x.notSent, x.back, x.left, x.challan, x.po]));
  const bytes = recipeXlsx(out, { name: 'Coming from printers', freeze: 1, cols: {} });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = 'coming-from-printers-' + dToday() + '.xlsx';
  a.click(); URL.revokeObjectURL(a.href);
  return '';
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('click', e => { const t = e.target; if (!t || !t.closest || !t.closest('[data-fldxl]')) return; e.preventDefault();
    const er = flowDueXl(String($('flQ').value || '').trim().toLowerCase(), FLOW.testOnly != null ? FLOW.testOnly : flowTestOnly());
    if (er) { $('flMsg').className = 'err'; $('flMsg').textContent = er; } });
  document.addEventListener('change', e => { const t = e.target; if (!t || !t.dataset || !t.dataset.flhd) return;
    FLOW_HD[t.dataset.flhd] = t.value || ''; if (t.dataset.flhd === 'from' && FLOW_HD.to && FLOW_HD.to < FLOW_HD.from) FLOW_HD.to = FLOW_HD.from; renderFlow(); });
  document.addEventListener('click', e => { const t = e.target; if (!t || !t.closest) return;
    const g = t.closest('[data-flhdgo]'), d = t.closest('[data-flhdday]'), x = t.closest('[data-flhdxl]'); if (!g && !d && !x) return;
    e.preventDefault();
    if (x) { const er = flowRecvDayXl(String($('flQ').value || '').trim().toLowerCase(), FLOW.testOnly != null ? FLOW.testOnly : flowTestOnly());
      if (er) { $('flMsg').className = 'err'; $('flMsg').textContent = er; } return; }
    if (d) { FLOW_HD.from = FLOW_HD.to = d.dataset.flhdday; renderFlow(); return; }
    const step = +g.dataset.flhdgo;
    if (!step) { FLOW_HD.from = FLOW_HD.to = dToday(); } else { const [f, to] = flowHdSpan(); FLOW_HD.from = flowHdShift(f, step); FLOW_HD.to = flowHdShift(to, step); }
    renderFlow(); });
}

/** What can be done to a challan in its state — and, to put a mistake right, Edit / Cancel / Undo receipt / Reopen. */
function flowChActions(c, st) {
  const b = (attr, label, main) => `<button ${main ? '' : 'class="ghost" '}${attr}="${esc(c.no)}" style="width:auto;padding:${main ? '3px 10px;font-size:12px' : '2px 8px;font-size:11.5px'}">${label}</button>`;
  if (st === 'cancelled') return '';
  const out = [];
  if (st !== 'closed') out.push(b('data-flchr', 'Receive', true), b('data-flchc', 'Close short'));
  if (!flowChHasRecv(c) && st !== 'closed') out.push(b('data-flche', 'Edit'), b('data-flchx', 'Cancel'));
  if (flowChHasRecv(c)) out.push(b('data-flchu', 'Undo last receipt'));
  if (st === 'closed' && c.closed.short) out.push(b('data-flcho', 'Reopen'));
  out.push(b('data-flchp', 'Print'));
  return out.join(' ');
}
/* NOT RECEIVED THIS TIME (Ravi, 20 Oct, design A): a ✕ at the end of a line marks it "Not received" for this receipt
 * only — the line stays on the challan, still owed, and comes up again next time. ↶ undoes it. The lines crossed are kept
 * on the receipt (notCame) so the history says what was missing that day. */
let FLOW_RX = new Set();
const FLOW_RX_WAS = new Map();     // what was typed before the cross, put back by ↶
function flowRecvCross(i) {
  const on = !FLOW_RX.has(i);
  if (on) FLOW_RX.add(i); else FLOW_RX.delete(i);
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return;
  const q = s => document.querySelector(s);
  const inp = q(`[data-flrm="${i}"]`), box = q(`[data-flrin="${i}"]`), pill = q(`[data-flrno="${i}"]`), tr = q(`[data-flrrow="${i}"]`), b = q(`[data-flrx="${i}"]`);
  if (inp) { if (on) { FLOW_RX_WAS.set(i, inp.value); inp.value = ''; } else if (FLOW_RX_WAS.has(i)) inp.value = FLOW_RX_WAS.get(i); }
  if (box) box.style.display = on ? 'none' : '';
  if (pill) pill.style.display = on ? '' : 'none';
  if (tr) tr.style.opacity = on ? '0.55' : '';
  if (b) { b.textContent = on ? '↶' : '✕'; b.title = on ? 'Undo — it came after all' : 'Not received this time — the line stays on the challan'; }
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('click', e => {
  const b = e.target && e.target.closest && e.target.closest('[data-flrx]');
  if (b) { e.preventDefault(); flowRecvCross(+b.dataset.flrx); }
});
/** Printed fabric back from the printer against a challan: metres per line. Closes by itself when all of it is back. */
function flowReceiveOpen(no) {
  const c = (FLOW.ch || {})[no]; if (!c) return;
  const recv = flowChRecv(c), test = /^T/.test(String(c.no)) || !!c.test || !flowVsRuleOn();
  FLOW_RX = new Set(); FLOW_RX_WAS.clear();
  /* the picture of each line (20 Oct), from wherever the app has it — master, Shopify, the B2B sheet */
  const pic = sku => (typeof ptImgSpan === 'function' ? ptImgSpan(sku, 40) : '');
  ptOpenDialog({
    title: `Receive against ${no}`,
    subtitle: `${c.orderNo} · ${c.vendor && c.vendor.name}. Each line offers only what the printer says it sent on its portal — tick it, or type less if fewer came. Never more. When every line is back the challan closes and the lines move to the store by themselves.`,
    html: `<label>Date<input id="flrDate" type="date" value="${esc(dToday())}" max="${esc(dToday())}" min="${esc(c.date || '')}" title="The day the goods came back — today or earlier, not before the challan"></label>
      <table class="xl" style="margin-top:8px;width:100%"><thead><tr><th style="width:52px">Photo</th><th style="text-align:left">SKU</th><th>Given as</th><th>Sent</th><th>Back so far</th><th>Received now</th></tr></thead><tbody>
      ${/* STARTS AT 0 (Ravi, 22 Oct: "received now me auto 0 aana chahiye jisase cross krne ki need hi n pade jisme aayega usme qty
         fill kar denge"): only the lines typed in are received; a line left at 0 stays owed on the challan. */ ''}
      ${(c.lines || []).map((l, i) => { const u = flowChUnit(l), left = flowChMoved(c, l) ? 0 : flowR2(Math.max(0, flowChSent(l) - (recv[l.key] || 0)));
        /* only what the printer says it sent (12 Nov) — and never more than this challan still owes on the line */
        const pv = test || !(left > 0) ? null : (p => Object.assign({}, p, { pending: flowR2(Math.min(p.pending, flowMostOf(u, flowChSent(l), recv[l.key] || 0))) }))(flowVsPending(l.key, !!l.ruffleOnly, u, null));
        return `<tr data-flrrow="${i}"><td>${pic(l.sku)}</td><td style="text-align:left">${flowChLineWhat(l, true)}<div class="muted" style="font-size:10.5px">${esc(l.item || '')}</div></td>
          <td style="text-align:left;font-size:11.5px">${u === 'pcs' ? 'Cut pieces' : l.ruffleOnly ? 'Printed ruffle cloth' : 'Printed cloth'}</td>
          <td class="num"><b>${flowQtyTxt(flowChSent(l), u)}</b>${u === 'pcs' ? `<div class="muted" style="font-size:10.5px">${flowQtyTxt(l.metres, 'm')} cloth</div>` : ''}</td><td class="num">${flowQtyTxt(recv[l.key] || 0, u)}</td>
          <td class="num" style="white-space:nowrap"><span data-flrin="${i}">${pv ? flowVsRecvCell('data-flrm', i, pv, u, '') : `<input data-flrm="${i}" type="number" step="${u === 'pcs' ? '1' : '0.01'}" min="0" value="${left > 0 ? '0' : ''}" ${left > 0 ? `title="still to come: ${esc(flowQtyTxt(left, u))}" onfocus="this.select()"` : 'disabled'} style="width:85px;padding:3px 6px;font-size:12px"> ${u}`}</span>`
          + `<span data-flrno="${i}" class="pill bad" style="display:none;font-size:11px">Not received</span>`
          + (flowChMoved(c, l) ? ` <span class="pill" style="font-size:11px" title="the printer was changed — the cloth stands with ${esc(c.vendor && c.vendor.name)}">moved → ${esc(((c.moved[l.key] || {}).to || {}).name || '')}</span>` : '')
          /* the ✕ sits in the same cell as the figure: a column of its own ran off the right of the window (20 Oct) */
          + `${left > 0 ? ` <button type="button" class="ghost" data-flrx="${i}" title="Not received this time — the line stays on the challan" style="width:auto;padding:2px 9px;font-size:13px;margin-left:4px">✕</button>` : ''}</td></tr>`; }).join('')}
      </tbody></table><label style="display:block;margin-top:8px">Note (lot, vehicle, quality…)<input id="flrNote"></label>`,
    saveLabel: 'Received',
    onSave: async () => {
      const items = {};
      const frac = [];
      (c.lines || []).forEach((l, i) => { if (FLOW_RX.has(i) || flowChMoved(c, l)) return;       // not received this time / moved
        const m = +((document.querySelector(`[data-flrm="${i}"]`) || {}).value || 0);
        if (m > 0) { items[l.key] = flowR2(m); if (flowChUnit(l) === 'pcs' && m !== Math.round(m)) frac.push(l.sku); } });
      if (!Object.keys(items).length) return 'Type what came back for at least one line.';
      if (frac.length) return `Pieces are whole: ${frac.join(', ')}.`;
      const typed = $('flrDate').value || dToday(), badDay = flowRecvDateErr(typed, c.date); if (badDay) return badDay;
      if (!test) { const vb = (c.lines || []).filter(l => items[l.key] > 0).map(l => flowVsCheck(l.key, !!l.ruffleOnly, flowChUnit(l), null, items[l.key], l.sku)).filter(Boolean);
        if (vb.length) return vb.join(' · '); }
      /* Pieces back are pieces given — never more. Cloth may come back a little over (shrinkage, roll ends): up to 10%. */
      const over = (c.lines || []).filter(l => (recv[l.key] || 0) + (items[l.key] || 0) > flowChSent(l) * (flowChUnit(l) === 'pcs' ? 1 : 1.1) + 1e-9).map(l => l.sku);
      if (over.length) return `More came back than was given for ${over.join(', ')} — check the figure.`;
      const g = await flowGuard('ch_' + no); if (g) return g;   // two people receiving on one challan at once
      const now = new Date().toISOString(), id = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const rc = { date: dToday(), items, note: $('flrNote').value.trim(), at: now, by: ME.email || '' };
      const dateAsk = flowDateAsk(typed); if (dateAsk) rc.dateAsk = dateAsk;   // a changed day waits for accounts; the receipt counts today meanwhile
      const notCame = (c.lines || []).filter((l, i) => FLOW_RX.has(i)).map(l => l.key);
      if (notCame.length) rc.notCame = notCame;
      const allBack = (c.lines || []).every(l => flowChMoved(c, l) || (recv[l.key] || 0) + (items[l.key] || 0) >= flowChSent(l) - 0.01);
      const patch = { [`pt_flowChallans/${no}/receipts/${id}`]: rc };
      if (allBack) patch[`pt_flowChallans/${no}/closed`] = { at: now, by: ME.email || '', why: 'all received' };
      try { await ptPatch(patch); } catch (e) { return 'Could not save: ' + (e.message || e); }
      const nc = Object.assign({}, c, { receipts: Object.assign({}, c.receipts, { [id]: rc }) });
      if (allBack) nc.closed = patch[`pt_flowChallans/${no}/closed`];
      FLOW.ch = Object.assign({}, FLOW.ch, { [no]: nc });
      renderFlow();
      return '';
    },
  });
  if (typeof ptImgFill === 'function') ptImgFill((c.lines || []).map(l => l.sku), false, typeof ptImgPatch === 'function' ? ptImgPatch : null);
}
/** Close a challan that will not come back in full — the reason is kept, and its lines move on with what came. */
function flowCloseShortOpen(no) {
  const c = (FLOW.ch || {})[no]; if (!c) return;
  ptOpenDialog({
    title: `Close ${no} short`,
    subtitle: 'What has not come back will not come. The lines move on to the store with what was received.',
    html: '<label>Why (shortage, damage, the printer kept it…)<input id="flcWhy"></label>',
    saveLabel: 'Close the challan',
    onSave: async () => {
      const why = $('flcWhy').value.trim(); if (!why) return 'Say why it is closed short.';
      const g = await flowGuard('ch_' + no); if (g) return g;
      const val = { at: new Date().toISOString(), by: ME.email || '', why, short: true };
      try { await ptPatch({ [`pt_flowChallans/${no}/closed`]: val }); } catch (e) { return 'Could not save: ' + (e.message || e); }
      FLOW.ch = Object.assign({}, FLOW.ch, { [no]: Object.assign({}, c, { closed: val }) });
      renderFlow();
      return '';
    },
  });
}

/* ---- the printer PPC gives a printed line to — suggested from the current planning ----
 * 1. Printer Allocation: the printer fed against that brand + colour (the colour IS the design)
 * 2. else the printer this colour was last given to — a vendor order with one of its SKUs, or an earlier challan
 * Nothing found → blank, and PPC picks. */
/** A date as YYYY-MM-DD, whichever way it was written: a vendor order says 24/10/2026, a challan 2026-10-24 (comparing the two as text put
 * 30/09/2026 after 24/10/2026 — Ravi, 28 Oct: Apatite Blue was last given to A R Textile Printer, and PPC still suggested Bhavya). */
function flowIsoDay(v) {
  const t = String(v || '').trim(); let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return m[0];
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? m[3] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[1]).padStart(2, '0') : '';
}
function flowPrinterFor(r) {
  const m = cutSkuOf(r.sku) || {}, color = String(m.color || r.color || '').trim(), brand = m.brand || '';
  let vens = []; try { vens = flowChVendors(); } catch (e) { vens = []; }
  const find = x => { const k = String(x || '').trim().toLowerCase(); if (!k) return null;
    return vens.find(v => [v.code, v.desc, v.name].some(y => String(y || '').trim().toLowerCase() === k)) || null; };
  const as = (v, why) => ({ code: v.code, name: v.desc || v.name || v.code, why });
  if (color) {
    try { const info = palInfoOf(palKey(brand, color)); const v = find(info && info.printer); if (v) return as(v, `Printer Allocation: ${color} is allocated to this printer`); } catch (e) { /* allocation not read */ }
    let best = null;
    try { (VO.rows || []).forEach(o => voLines(o).forEach(l => { const lm = l.sku && cutSkuOf(l.sku);
      if (lm && String(lm.color || '').trim() === color && (!best || flowIsoDay(o.orderDate) > best.date)) best = { code: o.vendorCode, date: flowIsoDay(o.orderDate) }; })); } catch (e) { /* vendor orders not read */ }
    Object.values(FLOW.ch || {}).forEach(c => (c.lines || []).forEach(l => { const lm = cutSkuOf(l.sku);
      if (lm && String(lm.color || '').trim() === color && (!best || flowIsoDay(c.date) > best.date)) best = { code: c.vendor && c.vendor.code, date: flowIsoDay(c.date) }; }));
    const v = best && find(best.code); if (v) return as(v, `last given ${color} (${best.date.slice(0, 10)})`);
  }
  return { code: '', name: '', why: color ? `no printer allocated to ${color} yet` : 'no colour on the master' };
}
