/* ================= PPC — PLANNED BY SKU, KEPT AS A LEDGER (R-one add-on, 24 Oct) =================
 *
 * Ravi, 24 Oct: "I want a ledger like system like we had created in the greige inventory … we don't plan according to the
 * order, we plan according to the article or SKU" — and then: "add where it actually is, work in progress at which stage,
 * and worked by whom, like the greige … by whom and when … the complete journey of the product till it is sent from the
 * production … and a completed tab which tells which product was in production and when, and lets us analyse the
 * frequency of the product".
 *
 * PRODUCTION, SIMPLE (Ravi, 24 Oct: after a Greige-Inventory-style table, "not refined — easy to use, all information on
 * a page, less complex but still actionable"): one line per SKU — ordered, where its pieces are and who has them (with
 * days), due, History, and a Plan button where pieces still wait for PPC's plan (Ravi, 27 Nov); a stage filter across the top; a line opens the SKU's card (p1DrawInv). The
 * movement ledger is the second view, "PPC ledger".
 *
 * THE LEDGER (Ravi, 24 Oct, after a board was drawn: "I want ledger format only"; of the five-view page: "looks plain,
 * hard to act on, too confusing"). One page, like the Greige Desk's fabric ledger:
 *   - "Add a movement" — Plan, Fabric to printer, Printed back, Cut, Give to karigar, Back from karigar, QC check, Into
 *     Finished Goods — each filters the page to that step: what is waiting for it, each with the button that opens the real
 *     entry form (the PPC plan form, the fabric challan, Cutting Data, the Job Work issue and receipt, QC, Finished Goods),
 *     and under it the ledger of that step only;
 *   - every movement, newest first and grouped by day, with who and when, and the SKU's running balance;
 *   - click a SKU and its card opens right under that row (Ravi, 24 Oct: "open when I click on the sku but down there only"):
 *     its balance, where its pieces are, who has them and since when, and its next steps.
 * Planned by SKU: Plan and Fabric to printer take all of a SKU's waiting order lines together.
 * Where the steps come from: order book (order in), pt_ppc (planned, by whom), flow challans (fabric to the printer and
 * printed back), Cutting Data (cutDate · addedBy), Job Work (issueDate / receivingDate · the karigar · addedBy), QC
 * checks (date · checkedBy), press, Finished Goods ledger (createdAt · createdBy), the shipping hand-over register.
 * The old PPC link is off the menu (ppc-one.css); its screen and code stay — the Demand buttons here open it. */
const P1 = { shown: false, built: false, loading: false, q: '',
  f: { from: '', to: '', kind: '', lot: '', sku: '', ord: '', party: '' }, lim: 300, at: '', openAt: '', act: '', view: 'inv', inv: '', stage: '', tab: '', ch: '', prn: '', kar: '', due: '', hist: '', histOrd: '', more: null, doneN: 0 };
const P1_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p1N = v => (Math.round(+v || 0)).toLocaleString('en-IN');
const p1Day = d => d ? (+String(d).slice(8, 10)) + ' ' + P1_MON[+String(d).slice(5, 7) - 1] + (String(d).slice(0, 4) !== String(new Date().getFullYear()) ? ' ' + String(d).slice(2, 4) : '') : '—';
const p1Who = v => String(v || '').split('@')[0];
const p1Iso = v => String(ptIsoDate(v) || '').slice(0, 10);
const p1Days = d => d ? Math.max(0, Math.round((Date.now() - Date.parse(d + 'T00:00:00')) / 864e5)) : null;
/** A printer as the plan keeps it — { code, name } — or a plain name (review, 26 Oct: it showed as "[object Object]"). */
const p1Pr = v => (v && typeof v === 'object' ? (v.name || v.code || '') : String(v || '')).trim();
/** Today's date as the clock on the wall says it (toISOString is UTC: from midnight to 5:30 it said yesterday). */
const p1Local = (ms = Date.now()) => { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const p1May = () => !!(ME && (ME.admin || (typeof flowScreenAllowed === 'function' && flowScreenAllowed().length)));
/* the movements of the ledger: label, colour class, which way the SKU's balance moves */
const P1_MV = { IN: ['Order in', 'mv-in'], PLAN: ['Planned', 'mv-plan'], BACK: ['Sent back to sales', 'mv-bad'], RFD: ['Fabric to printer', 'mv-mat'], PRN: ['Printed back', 'mv-mat'],
  CUT: ['Cut', 'mv-make'], ISS: ['Given to karigar', 'mv-make'], REC: ['Back from karigar', 'mv-make'], KREJ: ['Rejected at karigar', 'mv-bad'], QC: ['QC passed', 'mv-qc'], REJ: ['QC rejected', 'mv-bad'],
  PRESS: ['Pressed', 'mv-qc'], FG: ['Into Finished Goods', 'mv-done'], REPLAN: ['Re-planned', 'mv-plan'], FBA: ['Dispatched to FBA', 'mv-done'], SHIP: ['Handed to shipping', 'mv-done'], HELD: ['Printer told to use fabric it holds', 'mv-mat'] };
/* leaving production: into Finished Goods, or handed to shipping. A dispatch to FBA leaves Finished Goods, not production —
 * counting it too took the same pieces off twice (review, 26 Oct). */
const P1_END = new Set(['FG', 'SHIP']);

/* ---------- reading the registers ---------- */

/* ---------- PRODUCTION LOTS (Ravi, 28 Oct: "from the month starting the list will start as 001, and if the product
 * article is to start from greige its production lot will be 001-GR, if planned from cutting 001-CT and so on") ----------
 * One lot = one SKU's plan as it was saved (the orders planned together for it). Numbered 001, 002… from the 1st of each
 * month, in the order the plans were first saved; the ending says where production starts: GR from greige (Printing,
 * Printing + Embroidery, Quilt), CT cutting, JW Job Work, OS outsourced. A plan keeps the time it was first saved (lotAt,
 * written by flow-ppc.js) so a re-plan keeps its number. Worked out from the plans, nothing else stored: a plan deleted
 * earlier in the same month moves the later numbers of that month down by one. */
const P1_LOT_END = { inhouse: 'GR', emb: 'GR', quilt: 'GR', stitch: 'CT', jobwork: 'JW', outsource: 'OS' };
const P1_LOT_FROM = { GR: 'Greige', CT: 'Cutting', JW: 'Job Work', OS: 'Outsourced' };
let P1_LOTC = { key: null, byLine: new Map(), list: [] };
function p1Lots() {
  const src = FLOW.ppc || {}, key = [src, Object.keys(src).length];
  if (P1_LOTC.key && P1_LOTC.key[0] === key[0] && P1_LOTC.key[1] === key[1]) return P1_LOTC;
  const g = new Map();
  Object.entries(src).forEach(([k, p]) => { if (!p || !p.at) return;
    const at = String(p.lotAt || p.at), ms = ptDtMs(at) || 0, day = p1Iso(at) || (ms ? p1Local(ms) : ''); if (!day) return;
    const sku = obUC(p.sku || String(k).split('__').slice(1).join('__')), gk = sku + '|' + (ms ? Math.floor(ms / 6e4) : at);
    const e = g.get(gk) || g.set(gk, { sku, ms, day, month: day.slice(0, 7), by: p1Who(p.by), route: flowRouteOf(p), plan: p, keys: [] }).get(gk);
    e.keys.push(k); });
  const list = [...g.values()].sort((a, b) => a.ms - b.ms || a.sku.localeCompare(b.sku)), seq = {}, byLine = new Map();
  list.forEach(l => { seq[l.month] = (seq[l.month] || 0) + 1; l.n = seq[l.month]; l.end = P1_LOT_END[l.route] || 'GR';
    l.no = String(l.n).padStart(3, '0') + '-' + l.end; l.id = l.month.slice(2, 4) + l.month.slice(5, 7) + '-' + l.no; l.mon = P1_MON[+l.month.slice(5, 7) - 1];
    l.keys.forEach(k => byLine.set(k, l)); });
  P1_LOTC = { key, byLine, list }; return P1_LOTC;
}
const p1LotOf = (orderNo, sku) => p1Lots().byLine.get(flowKey(orderNo, sku)) || null;
/** The lot as the floor says it — 001-GR; one from another month with its month in front (Sep 014-GR). */
const p1LotTxt = l => l ? (l.month === p1Local().slice(0, 7) ? l.no : l.mon + ' ' + l.no) : '';
/** Where each step is done — the ledger's Process column (the WIP sheet's PROCESS). */
const P1_PROC = { IN: 'Order', BACK: 'Order', PLAN: 'Planning', REPLAN: 'Planning', RFD: 'Printing', HELD: 'Printing', PRN: 'Printing', CUT: 'Cutting', ISS: 'Stitching', REC: 'Stitching', KREJ: 'Stitching', PRESS: 'Press', QC: 'QC', REJ: 'QC', FG: 'Finished Goods', FBA: 'Finished Goods', SHIP: 'Shipping' };
const p1Vr = r => String((r && (r.vrNo || r.challanNo || r.slipNo || r.entryNo || r.id || r._id || r.key)) || '');

/** One karigar, one name: the register holds some more than once, differing only in capitals or spaces ("Ikram Khan",
 *  "Ikram  khan"; Ravi, 26 Nov). The report shows the spelling most pieces were issued under. Nothing stored is changed. */
function p1KarigarNames() {
  const key = n => String(n || '').toLowerCase().replace(/\s+/g, ''), issued = new Map(), best = new Map();
  (PT.base || []).forEach(b => { if (b && b.empName) issued.set(b.empName, (issued.get(b.empName) || 0) + ptNum(b.issuePieces)); });
  issued.forEach((q, name) => { const e = best.get(key(name)); if (!e || q > e.q) best.set(key(name), { name: name.trim(), q }); });
  return name => (best.get(key(name)) || {}).name || name;
}
/** The scrapped receives of one Job Work entry, oldest first, from its rejection log — in all never more than the entry says
 *  it rejected. */
function p1ScrapLog(r) {
  let room = obRowScrap(r);
  return Object.values(r.rejections || {}).filter(x => x && x.why).sort((a, b) => String(a.at).localeCompare(String(b.at)))
    .map(x => { const pcs = Math.min(room, ptNum(x.pcs)); room -= pcs; return Object.assign({}, x, { pcs }); });
}
/** Why a piece was scrapped, as the ledger says it (Ravi, 27 Nov). */
const p1ScrapTxt = (why, note) => 'scrapped · ' + why + (note ? ' · ' + note : '');
/** A QC rejection's line in the ledger: with a reason the piece is scrapped (switch lineHold), else it goes back to the karigar. */
const p1QcRejRef = c => 'QC check · ' + (c.rejWhy && lineHoldOn() ? p1ScrapTxt(c.rejWhy, c.rejNote) : 'back to the karigar');
/** Every step on record, oldest first: { k, ms, day, orderNo, sku, pcs, unit, by, party, ref }. Cached on its sources. */
let P1_EV = { key: null, list: [], last: new Map() };
function p1Events() {
  const src = [PTG.ob, PT.cut, PT.base, PTG.press, FLOW.ppc, FLOW.ch, typeof QC !== 'undefined' ? QC.checks : null, typeof FGI !== 'undefined' ? FGI.rows : null, PTG.shopProd];
  /* the lengths too: the order book and the registers get rows pushed in place, keeping the same array (review, 26 Oct) */
  src.push(...src.slice().map(x => Array.isArray(x) ? x.length : x && typeof x === 'object' ? Object.keys(x).length : 0));
  if (P1_EV.key && src.length === P1_EV.key.length && src.every((s, i) => s === P1_EV.key[i])) return P1_EV.list;
  const out = [], add = (k, at, r, pcs, by, party, ref, unit, vr) => {
    const q = +pcs || 0; if (!(q > 0)) return;
    const ms = ptDtMs(at) || 0, day = p1Iso(at) || (ms ? p1Local(ms) : '');
    out.push({ k, ms: ms || (day ? Date.parse(day + 'T12:00:00') : 0), t: /\d:\d\d/.test(String(at || '')), day, orderNo: obUC(r.orderNo || ''), sku: obUC(r.sku || ''), pcs: q, unit: unit || 'pcs', by: p1Who(by), party: String(party || '').trim(), ref: ref || '', vr: vr == null ? '' : String(vr) });
  };
  /* order in — one per order book row; sent back to sales */
  (PTG.ob || []).forEach(r => { if (!r) return; add('IN', r.openedAt || r.uploadedAt || r.orderDate, r, typeof obPieces === 'function' ? obPieces(r) : r.qty, r.uploadedBy || r.addedBy || '', r.buyerName || (r.src === 'SHP' ? 'Shopify' : r.src || ''), r.shopOrderNo ? 'Shopify ' + r.shopOrderNo : r.src === 'SHP' ? 'Shopify order' : 'Order book');
    if (r.ppcBack && r.ppcBack.at) add('BACK', r.ppcBack.at, r, typeof obPieces === 'function' ? obPieces(r) : r.qty, r.ppcBack.by, '', r.ppcBack.note ? '“' + r.ppcBack.note + '”' : 'sent back'); });
  /* planned — the plan record, keyed by line */
  const lineOf = new Map(); try { ordLines().forEach(l => lineOf.set(flowKey(l.orderNo, l.sku), l)); } catch (e) { /* no order book yet */ }
  Object.entries(FLOW.ppc || {}).forEach(([k, p]) => { const l = lineOf.get(k); if (!p || !l || !p.at) return;
    const rt = (FLOW_ROUTES.find(r => r[0] === flowRouteOf(p)) || [])[2] || '';
    add('PLAN', p.firstAt || p.lotAt || p.at, l, l.qty, p.by, p1Pr(p.printer) || p1Pr(p.emb) || p1Pr(p.outVendor), 'Plan · ' + rt + (p.dates && p.dates.ready ? ' · ready by ' + p1Day(p.dates.ready) : ''));
    /* what each re-plan changed (flow-ppc.js keeps plan.changes from 2 Nov): the ready date, the route, the printer, the fabric */
    (Array.isArray(p.changes) ? p.changes : []).forEach(c => { if (!c || !c.at) return;
      const txt = [['ready', 'ready', v => p1Day(v)], ['route', 'route', v => ((FLOW_ROUTES.find(r => r[0] === v) || [])[2] || v)], ['printer', 'printer', v => v], ['fabric', 'fabric', v => v]]
        .filter(([f]) => Array.isArray(c[f])).map(([f, t, fm]) => `${t} ${c[f][1] ? fm(c[f][1]) : '—'} (was ${c[f][0] ? fm(c[f][0]) : '—'})`).join(' · ');
      add('REPLAN', c.at, l, l.qty, c.by, '', txt || 'Plan saved again'); }); });
  /* fabric to the printer and printed back — the flow challans. Each challan line is the order line its KEY names (25 Nov: a challan for
   * several orders carries them all as its order number, so the cloth landed on no line); dated by the challan's own date. */
  const chLine = (c, l) => lineOf.get(l.key) || { orderNo: l.orderNo || String(l.key || '').split('__')[0] || c.orderNo, sku: l.sku };
  Object.values(FLOW.ch || {}).forEach(c => { if (!c || c.cancelled) return;
    (c.lines || []).forEach(l => { if (!l || l.ruffleOnly) return; const u = flowChUnit(l);
      add(flowChFromShelf(c) ? 'RFD' : 'HELD', c.date || c.at, chLine(c, l), flowChSent(l), c.by, c.vendor && c.vendor.name, 'Challan ' + c.no + (u === 'm' && l.fabric ? ' · ' + l.fabric : ''), u, c.no); });
    Object.values(c.receipts || {}).forEach(rc => Object.entries((rc && rc.items) || {}).forEach(([key, q]) => { const l = (c.lines || []).find(x => x && x.key === key); if (!l || l.ruffleOnly) return;
      add('PRN', rc.at || rc.date, chLine(c, l), q, rc.by, c.vendor && c.vendor.name, 'Challan ' + c.no + (rc.note ? ' · ' + rc.note : ''), flowChUnit(l), c.no); })); });
  /* cutting, job work, press */
  (PT.cut || []).forEach(r => { if (!r) return; add('CUT', r.cutDate || r.addedAt, r, (parseInt(r.pieces, 10) || 0) - (r.rejected === true ? parseInt(r.rejPieces, 10) || 0 : 0), r.addedBy, 'Cutting', 'Cutting Data', '', p1Vr(r)); });
  (PT.base || []).forEach(r => { if (!r) return;
    add('ISS', r.issueDate || r.addedAt, r, ptNum(r.issuePieces), r.addedBy, r.empName, 'Job Work · issue', '', p1Vr(r));
    /* what came back, as the Reports count it (repRecvDated): adding up to the row's Received, each part on its own date;
     * a row from before receipts were kept says what it rejected */
    const old = !Object.keys(r.receipts || {}).length;
    repRecvDated(r).forEach(x => add('REC', x.at, r, x.pcs, r.recvBy || (old ? r.lastEditedBy : '') || '', r.empName, 'Job Work · receipt' + (old && ptNum(r.rejectionPieces) ? ' · ' + p1N(r.rejectionPieces) + ' rejected' : ''), '', p1Vr(r)));
    if (r.rejections && lineHoldOn()) p1ScrapLog(r).forEach(x => add('KREJ', x.at, r, x.pcs, x.by, r.empName, 'Job Work · ' + p1ScrapTxt(x.why, x.note), '', p1Vr(r))); });
  (PTG.press || []).forEach(r => { if (r) add('PRESS', r.entryDate || r.addedAt, r, r.pieces, r.addedBy, 'Press', 'Press'); });
  /* QC */
  ((typeof QC !== 'undefined' && QC.checks) || PTG.qc || []).forEach(c => { if (!c || c.refId) return;
    add('QC', c.date || c.addedAt, c, c.ok, c.checkedBy || c.addedBy, c.checkedBy || '', 'QC check' + (+c.forAlteration ? ' · ' + p1N(c.forAlteration) + ' for alteration' : ''), '', p1Vr(c));
    add('REJ', c.date || c.addedAt, c, c.rejected, c.checkedBy || c.addedBy, '', p1QcRejRef(c)); });
  /* Finished Goods: received (from QC, a transfer counted in) and dispatched to FBA */
  ((typeof FGI !== 'undefined' && FGI.rows) || []).forEach(r => { if (!r || r.test) return; const t = r.txnType;
    if (t === 'RECEIVE' || (t === 'TRANSFER_IN' && r.confirmed === true && r.reversed !== true)) add('FG', r.createdAt || r.date, r, r.qty, r.createdBy, r.receivedFrom || '', 'Finished Goods ' + (r._id || ''), '', r._id || '');
    else if (t === 'FBA') add('FBA', r.createdAt || r.date, r, r.qty, r.createdBy, 'Amazon FBA', (r.shipmentId ? 'Shipment ' + r.shipmentId : 'FBA dispatch'), '', r.shipmentId || r._id || ''); });
  /* hand-overs to the shipping team (made-to-order lines) */
  try { shpHandRegister().forEach(h => add('SHIP', h.at, h, h.pcs, h.acceptedBy || h.by, 'Shipping team', h.shop ? 'Shopify ' + h.shop : 'Hand-over')); } catch (e) { /* not loaded */ }
  /* the WIP sheet's columns (Ravi, 28 Oct): the lot, what the SKU is (item, family, pattern), the order's date; a plan's
   * voucher is its lot number */
  const rowOf = new Map(); try { flowRows().forEach(x => rowOf.set(x.s.key, x.r)); } catch (e) { /* not read yet */ }
  const LB = p1Lots().byLine;   // once, not once a movement: it counted every plan again for each of them (2 Nov, 52,000 movements took 10 s)
  out.forEach(e => { const fk = flowKey(e.orderNo, e.sku), l = lineOf.get(fk) || rowOf.get(fk), lot = LB.get(fk);
    e.lot = lot ? lot.no : ''; e.lotMon = lot ? lot.mon : ''; e.lotId = lot ? lot.id : ''; if ((e.k === 'PLAN' || e.k === 'REPLAN') && lot && !e.vr) e.vr = lot.no;
    e.item = l ? String(l.articleType || l.itemName || '') : ''; e.fam = l ? String(l.articleSubtype || '') : ''; e.pat = l ? [l.color, l.size].filter(Boolean).join(' · ') : '';
    e.odate = l ? (p1Iso(l.orderDate) || l.openIso || '') : ''; });
  out.sort((a, b) => a.ms - b.ms);
  /* the newest step of each kind for each line, looked up in one go (Ravi, 26 Oct: "really slow" — "since when" used to
   * search every movement again for every line) */
  const last = new Map(); out.forEach(e => last.set(e.k + '|' + e.orderNo + '|' + e.sku, e));
  P1_EV = { key: src, list: out, last };
  return out;
}

/** Pieces of a printing line still waiting at the RFD store: its cloth or cut pieces not yet put on a challan (a part sent
 *  leaves the rest here). Cloth in metres is turned into pieces by the share of the line's metres still owed. */
function p1RfdLeft(x) {
  const s = x.s, q = +x.r.qty || 0;
  if (!q || s.route === 'stitch' || typeof flowInView !== 'function' || !flowInView('drfd', s)) return 0;
  let o = null; try { o = flowFabOwed(x.r, s); } catch (e) { o = null; }
  if (!o) return 0;
  if (o.unit === 'pcs') return Math.max(0, Math.round(+o.left || 0));
  return o.need > 0 ? Math.max(0, Math.min(q, Math.round(q * (+o.left || 0) / o.need))) : 0;
}
/** PASSED QC, WAITING FOR FINISHED GOODS — on every line, not only a finished one (Ravi, 26 Nov, after the test run: 9 of a
 *  50-piece line passed QC; the PPC line showed nothing of them and its history card called them "Not started", while the
 *  Finished Goods screen listed the same 9 to accept. Real lot Oct 1215-JW said "Nothing waiting" with 38 pieces waiting there).
 *  A line whose pieces are all made counts as it always did. A line still being made now counts what the Finished Goods
 *  screen itself lists for it (flowFgWaiting, flow-qcfg.js), so the two screens answer alike — and that rule answers 0 for a
 *  made-to-order line, which is handed to shipping, never accepted here. The page always has flow-qcfg.js; only a test that
 *  loads this file on its own goes without it, and then finished lines alone count, as before. */
function p1FgWaits(x) {
  const s = x.s;
  if (s.bucket === 'fgin') return Math.max(0, (s.made || 0) - (s.india || 0));
  return typeof flowFgWaiting === 'function' ? flowFgWaiting(x) : 0;
}
/* ---------- FABRIC WITH THE PRINTERS (Ravi, 25 Nov: "in ppc page the report column is showing wrong data especially for the data
 * of the fabric with work given"; then, of what is still out: "it should only show that data that the printer has not sent … the
 * printer has sent but not recived by us is not counted in that data also the orders that are against that data are to be accurate").
 * Read straight from the RFD challans, the way the Greige Desk reads them (flowRfdChallanMoves):
 *   - each challan line is the order line its key names. A challan for several orders carries them all as its order number
 *     ("AMZ-27102026-01-SEA, AMZ-27102026-06-AIR"), and matching on that put the cloth on no line at all — RFD-202610-091 sent 3,174 m
 *     for RPC72-2020 and its history said "Cloth sent: none yet", Production "Nothing waiting".
 *   - GIVEN in the days: the cloth on the challans dated in them (the challan's own date), ruffle cloth too. A challan made from cloth
 *     already standing with the printer gave nothing new (it was counted when it first went).
 *   - BACK in the days: printed cloth received on the challans, and standing cloth the printer sent back to the store unprinted.
 *   - STILL WITH THE PRINTER now, per order line: what the challans sent, less the more of what we received and what the printer has
 *     entered as sent on its portal (vpSentKept: its batches, less what we turned away). A challan closed short is not waited for.
 *     Cloth moved off its line and not settled is still with them ("standing"). A held challan (the printer uses fabric it
 *     already holds) is still with them too, though it was never given.
 *   - SENT BY THE PRINTER, NOT RECEIVED YET: said beside it, never counted as with them.
 *   - FINISHED ON THE VENDOR ORDER (Ravi, 26 Nov): when every vendor order line this printer has for the order line is marked
 *     Received or has reached us in full, none of its cloth is with them. What the challan still shows with no receipt
 *     is said apart as NOT BOOKED ON THE CHALLAN — so is a part delivery on the vendor order that no challan receipt covers.
 *   - PIECES ON THE CHALLAN, METRES ON THE VENDOR ORDER (Ravi, 26 Nov: cloth printed on the SKU, ordered from the printer as
 *     running cloth; SHP-8018, all 2.65 m entered, still showed 1 piece out): see p1SideOf. The other way round is left as it
 *     is — a metre challan against an order in pieces is for someone to check.
 *   - THE ORDER LINE HAS MOVED ON (Ravi, 26 Nov: "mark them received if the orders they were against are moved forward in
 *     production"; report only, no receipt is written): once the line's whole quantity is past printing (p1PastPrinting),
 *     none of its challan cloth is with the printer or on the way — what has no receipt is NOT BOOKED ON THE CHALLAN. A line
 *     only partly past printing is left as it is. Ruffle cloth goes with finished pieces only (cutting does not wait for it).
 *     Standing cloth stays with the printer.
 *   - THE PRODUCTION PAGE STILL SHOWS WHAT IS ON THE WAY (Ravi, 26 Nov: lines read "Nothing waiting" once the printer had
 *     entered their cloth as sent): it stays under At printer, marked "sent, to receive" (onWay), until we receive it. The
 *     report counts it in its own column, not as still out.
 * The portal's figures come with the vendor orders, read behind the page (flowEnsureData); until then the challans alone are used,
 * and the page says so. Nothing stored is changed. */
/** What part of a vendor order line's figure belongs to each order line it stands for: in proportion to the cloth on this
 *  printer's challans for each (a fabric line shared by two sizes carries different metres for each), equally when none has any. */
function p1Shares(ids, onChallans) {
  /* an order line's cloth in metres: its metre challans, and the metres its piece challans carry */
  const metresOf = id => ((onChallans.get(id) || {}).sent || 0) + ((id.endsWith('|m') && (onChallans.get(id.slice(0, -1) + 'pcs') || {}).cloth) || 0);
  const sent = ids.map(metresOf), total = sent.reduce((a, q) => a + q, 0);
  return sent.map(q => (total > 0 ? q / total : 1 / ids.length));
}
/** The vendor-order side of each order line, by printer, challan key and unit: { said, got, done, marked }. said — what the printer has
 *  entered as sent (not for ruffle cloth); got — delivered on the vendor order; done — every line for it is marked Received, or
 *  has reached us in full (its own deliveries, or this printer's challan receipts — never another printer's); marked — every
 *  line for it is marked Received. */
function p1VendorSide(onChallans) {
  const side = new Map();
  if (typeof VO === 'undefined' || !VO.rows || typeof vpRecvCnt !== 'function') return side;
  VO.rows.forEach(o => {
    if (!o || o.cancelled || /cancel/i.test(String(o.status || ''))) return;
    const u = voUnit(o), idOf = k => String(o.vendorCode || '') + '|' + k + '|' + u;
    voLines(o).forEach(l => {
      if (!l || l.cancelled) return;
      const keys = [...new Set((voParts(l).length ? voParts(l) : (l.flowKey ? [l.flowKey] : [])).map(vpRecvKey))]; if (!keys.length) return;
      const ids = keys.map(idOf), printed = vprKeys(l).map(idOf), cnt = vpRecvCnt(o, l), ord = voQty(o, l), got = voDone(l);
      const onOurChallans = keys.reduce((t, k, i) => t + ((onChallans.get(ids[i]) || {}).recv || 0) / (cnt[k] || 1), 0);
      const done = o.status === 'Received' || (ord > 0 && Math.max(got, onOurChallans) >= ord - 0.01);
      const at = id => side.get(id) || side.set(id, { said: 0, got: 0, done: true, marked: true }).get(id);
      p1Shares(ids, onChallans).forEach((part, i) => { const v = at(ids[i]); v.got += got * part; v.done = v.done && done; v.marked = v.marked && o.status === 'Received'; });
      if (printed.length) { const said = vpSentKept(o, l); p1Shares(printed, onChallans).forEach((part, i) => { at(printed[i]).said += said * part; }); }
    });
  });
  return side;
}
/** The vendor-order side of one printer's challan cloth. A challan counted in pieces whose vendor order lines are all in running
 *  metres takes, of its pieces, the share of its cloth the printer has entered as sent (or delivered): whole pieces, rounded
 *  down. Metre challans for the same order line take the metres first; the pieces get what is left over, and an order filled by
 *  those challans' receipts says nothing about the pieces — only one marked Received does (SS Hand Block, 26 Nov: 325 pieces
 *  sent after their order's metres had all come back). */
function p1SideOf(side, onChallans, id) {
  const own = side.get(id); if (own || !id.endsWith('|pcs')) return own;
  const metreId = id.slice(0, -3) + 'm', m = side.get(metreId), c = onChallans.get(id);
  if (!m || !(c.cloth > 0)) return undefined;
  const onMetre = (onChallans.get(metreId) || {}).sent || 0;
  const pieces = metres => Math.floor(c.sent * Math.min(1, Math.max(0, metres - onMetre) / c.cloth) + 1e-6);
  return { said: pieces(m.said), got: pieces(m.got), done: onMetre > 0 ? m.marked : m.done };
}
/** What the open challans sent and we have no receipt for, in its three places: with the printer (left), sent by them and not
 *  received (transit), and finished or delivered on the vendor order but not booked on the challan (unbooked). earlier — what
 *  was received on challans since closed: the vendor order's figures cover that cloth too, so it is taken off them first. */
function p1ClothSplit(sent, recv, v, earlier) {
  const open = Math.max(0, sent - recv);
  if (v && v.done) return { left: 0, transit: 0, unbooked: flowR2(open) };
  const onOpen = q => Math.min(sent, Math.max(0, q - earlier)), got = onOpen(v ? v.got : 0), said = onOpen(v ? v.said : 0);
  const unbooked = Math.max(0, got - recv), transit = Math.max(0, said - Math.max(recv, got));
  return { left: flowR2(open - unbooked - transit), transit: flowR2(transit), unbooked: flowR2(unbooked) };
}
/** Whether an order line's whole quantity is past printing: all of it cut, given to karigars or made, or the line is waiting
 *  for Finished Goods or shipping, or finished. For ruffle cloth only made or finished counts: the body is cut and given out
 *  without it, so those say nothing about the ruffle. */
function p1PastPrinting(line, state, ruffle) {
  const q = +(line && line.qty) || 0; if (!(q > 0) || !state) return false;
  const moved = ruffle ? +state.made || 0 : Math.max(+state.cut || 0, +state.issuedNet || 0, +state.made || 0);
  return ['fgin', 'ship', 'done'].includes(state.bucket) || moved >= q;
}
/** Where an order line stands: the PPC list's own figures, worked out afresh for a line that has left that list. If it cannot
 *  be read, the line counts as not moved on (its cloth stays out) and the console says why. */
function p1LineStates() {
  const known = new Map();
  try { flowRows().forEach(x => known.set(x.s.key, x.s)); } catch (e) { console.warn('PPC: line states not read (' + ((e && e.message) || e) + ').'); }
  return (key, line) => {
    if (known.has(key) || !line) return known.get(key);
    try { return flowState(line); } catch (e) { console.warn('PPC: state of ' + key + ' not read (' + ((e && e.message) || e) + ').'); return undefined; }
  };
}
function p1PrinterWork(from, to) {
  const inP = d => !!d && (!from || d >= from) && (!to || d <= to), day = (d, at) => String(d || p1Iso(at) || '').slice(0, 10);
  const lineOf = new Map(); try { ordLines().forEach(r => lineOf.set(flowKey(r.orderNo, r.sku), r)); } catch (e) { /* no order book yet */ }
  const P = new Map(), party = (code, name) => { const k = String(code || name || '—');
    return P.get(k) || P.set(k, { kind: 'Printer', code: String(code || ''), name: String(name || code || '—'), given: 0, gm: 0, back: 0, bm: 0, skus: new Set(), transit: 0, tm: 0, unbooked: 0, um: 0 }).get(k); };
  const inMetres = { given: 'gm', back: 'bm', transit: 'tm', unbooked: 'um' };
  const put = (e, unit, q, f) => { if (q > 0) e[unit === 'm' ? inMetres[f] : f] += q; };
  /* lines — what open challans still account for; onChallans — everything each order line was ever sent and has had received */
  const lines = new Map(), onChallans = new Map();
  Object.values(FLOW.ch || {}).forEach(c => {
    if (!c || c.cancelled) return;
    /* A HELD CHALLAN ("use the fabric you already hold", 3 Dec) gives no cloth from our store, but the work is with the printer
     * until it comes back printed, like any other challan (Ravi, 12 Dec: RBP-Bagru had 1,215 pcs on held challans that Production
     * showed as "Nothing waiting" while the PPC report had them at the printer). */
    const givesCloth = flowChFromShelf(c) && !c.standing;
    const v = c.vendor || {}, e = party(v.code, v.name), d = day(c.date, c.at), recv = flowChRecv(c), seen = new Set();
    (c.lines || []).forEach(l => {
      if (!l) return;
      const u = flowChUnit(l), q = flowChSent(l);
      if (givesCloth && inP(d)) { put(e, u, q, 'given'); if (q > 0) e.skus.add(obUC(l.sku)); }
      if (flowChMoved(c, l)) return;
      const id = String(v.code || '') + '|' + l.key + (l.ruffleOnly ? FLOW_RUF : '') + '|' + u;
      const got = seen.has(l.key + u) ? 0 : +recv[l.key] || 0; seen.add(l.key + u);   // a challan's receipts name the line once
      const all = onChallans.get(id) || onChallans.set(id, { sent: 0, cloth: 0, recv: 0, earlier: 0 }).get(id);
      all.sent += q; all.cloth += +l.metres || 0; all.recv += got;
      if (c.closed) { all.earlier += got; return; }
      const k = id + '|' + (v.code || v.name);
      const b = lines.get(k) || lines.set(k, { e, id, key: l.key, sku: obUC(l.sku), unit: u, ruffle: !!l.ruffleOnly, sent: 0, recv: 0, since: '', nos: [] }).get(k);
      b.sent += q; b.recv += got;
      if (d && (!b.since || d < b.since)) b.since = d; if (!b.nos.includes(c.no)) b.nos.push(c.no); });
    Object.values(c.receipts || {}).forEach(rc => { if (!rc || !inP(day(rc.date, rc.at))) return;
      Object.entries(rc.items || {}).forEach(([key, q]) => { const l = (c.lines || []).find(x => x && x.key === key); put(e, l ? flowChUnit(l) : 'm', +q || 0, 'back'); }); });
    Object.values(c.moved || {}).forEach(m => Object.values((m && m.settles) || {}).forEach(x => {
      if (x && x.how === 'store' && inP(day('', x.at))) put(e, m.unit === 'pcs' ? 'pcs' : 'm', +x.qty || 0, 'back'); }));
  });
  const side = p1VendorSide(onChallans), stateOf = p1LineStates(), holds = [], unbooked = [], onWay = [];
  lines.forEach(b => {
    const r = lineOf.get(b.key), movedOn = p1PastPrinting(r, stateOf(b.key, r), b.ruffle);
    const x = p1ClothSplit(flowR2(b.sent), b.recv, movedOn ? { done: true } : p1SideOf(side, onChallans, b.id), onChallans.get(b.id).earlier);
    put(b.e, b.unit, x.transit, 'transit'); put(b.e, b.unit, x.unbooked, 'unbooked');
    const row = qty => ({ stage: 'Printer', sku: r ? obUC(r.sku) : b.sku, orderNo: r ? obUC(r.orderNo) : obUC(String(b.key).split('__')[0]), pcs: qty,
      unit: b.unit, who: b.e.name, since: b.since, ref: (b.ruffle ? 'ruffle · ' : '') + 'Challan ' + b.nos.join(', '), key: b.key });
    if (x.left > 0.01) holds.push(row(x.left));
    if (x.transit > 0.01) onWay.push(Object.assign(row(x.transit), { onWay: true }));
    if (x.unbooked > 0.01) unbooked.push(row(x.unbooked));
  });
  /* standing: moved off its line and not settled — still with the printer, against the order it was given for */
  try { flowStanding().forEach(x => { if (!(x.qty > 0.01)) return;
    holds.push({ stage: 'Printer', sku: obUC(x.sku), orderNo: obUC(x.orderNo), pcs: x.qty, unit: x.unit, who: x.printer || x.code, since: x.at, ref: 'standing (moved off this order) · Challan ' + x.no, key: x.key }); }); }
  catch (e) { console.warn('PPC: standing cloth not counted (' + ((e && e.message) || e) + ').'); }
  return { parties: [...P.values()], holds, unbooked, onWay, vendorRead: typeof VO !== 'undefined' && !!VO.rows && !VO.err };
}
/** Every piece in production right now: { stage, sku, orderNo, pcs, unit, who, since, ref }. */
let P1_WIPC = { key: null, out: [] }, P1_INVC = { key: null, out: [] };
/** What both lists are worked out from: when none of it changes, neither does the answer. */
const p1SrcKey = () => [flowRows(), p1Events(), PT.base, (PT.base || []).length, typeof QC !== 'undefined' ? QC.checks : null, typeof FGI !== 'undefined' ? FGI.rows : null, FLOW.ch, typeof VO !== 'undefined' ? VO.rows : null];
const p1Same = (a, b) => !!a && a.length === b.length && a.every((x, i) => x === b[i]);
function p1Wip() {
  const key = p1SrcKey(); if (p1Same(P1_WIPC.key, key)) return P1_WIPC.out;
  const res = p1WipBuild(); P1_WIPC = { key, out: res }; return res;
}
/** How many of a line's pieces are past the printer: the furthest of cut, given to karigars, made and in stock. */
const p1MovedOn = s => Math.max(+s.cut || 0, +s.issuedNet || 0, +s.made || 0, +s.india || 0);
/** The challan cloth Production shows at the printer — with them or on the way. Cloth counted in pieces is cut down to what the
 *  order line has not already moved on (cut, given to karigars, made or in stock): those pieces show at their later step, not
 *  twice (Ravi, 26 Nov). A line with nothing moved on keeps every piece on its challans, extra ones too; once pieces have
 *  moved, no more than the rest of the order shows. What is on the way is taken off first. Metres stay: they do not say how many pieces they are. Ruffle
 *  cloth is left off, standing cloth stays. The report counts the challan cloth itself and is not changed. */
function p1StillAtPrinter(pw) {
  const room = new Map();
  flowRows().forEach(x => { const moved = p1MovedOn(x.s); if (moved > 0) room.set(x.s.key, Math.max(0, (+x.r.qty || 0) - moved)); });
  const out = [];
  /* with the printer first, so that what has to go comes off the cloth on the way */
  pw.holds.concat(pw.onWay).forEach(h => {
    if (h.ref.startsWith('ruffle')) return;
    if (h.unit === 'm' || h.ref.startsWith('standing') || !room.has(h.key)) { out.push(h); return; }
    const pcs = Math.min(h.pcs, room.get(h.key)); room.set(h.key, room.get(h.key) - pcs);
    if (pcs > 0) out.push(Object.assign({}, h, { pcs }));
  });
  return out;
}
/* ONE NUMBER FOR "IN QC" (fix 10 of the PPC flow test, Ravi 26 Nov: PPC said 30,622, the QC screen 161 — "match QC screen").
 * A line's pieces in QC are what the QC screen itself lists as waiting (qcInboxRows: received from the day QC began, the legacy
 * orders always); what QC has out for alteration, spotting or touching is counted on its own, as "In alteration". Worked out
 * again only when Job Work, Cutting or QC entries change. If the QC screen's list cannot be read, QC counts as before and the
 * console says why. A test that loads this file on its own has no QC screen and counts the line as before. */
let P1_QCIX = { key: null, map: null };
/** The QC screen's waiting pieces by order|SKU, or null when its list cannot be read. */
function p1QcIndex() {
  const key = [PT.base, (PT.base || []).length, PT.cut, (PT.cut || []).length, QC.checks, (QC.checks || []).length];
  if (p1Same(P1_QCIX.key, key)) return P1_QCIX.map;
  let map = new Map();
  try { qcInboxRows().forEach(q => { const k = obUC(q.r.orderNo) + '|' + obUC(q.r.sku); map.set(k, (map.get(k) || 0) + q.wait); }); }
  catch (e) { console.warn('[ppc] the QC screen list was not read, counting QC as before:', e.message); map = null; }
  P1_QCIX = { key, map };
  return map;
}
function p1QcWaiting(x) {
  const ix = typeof qcInboxRows === 'function' ? p1QcIndex() : null;
  return ix ? ix.get(obUC(x.r.orderNo) + '|' + obUC(x.r.sku)) || 0 : flowQcWaiting(x.r, x.s);
}
/** Pieces QC has out for alteration, spotting or touching on a line. */
const p1QcAway = r => { const q = flowQcLine(r); return q.altOpen + q.deptOpen; };
/** Pieces of a line waiting to be given to a karigar. A line whose cut pieces are on record shows them even while its printed
 *  cloth is still to be received in the system (Ravi, 26 Nov: such lines read "Nothing waiting"), never more than are still
 *  to make. */
function p1ToIssue(s, qty) {
  /* no cutting: the new pieces for scrapped ones are owed to a karigar, also those still waiting for printed cloth (27 Nov) */
  if (s.recounted && !s.cutReq) return ['ppc', 'back'].includes(s.bucket) ? 0 : s.canIssue + (s.needReprint || 0);
  if (!(s.canIssue > 0)) return 0;
  if (['raw', 'cut', 'wip', 'qcb'].includes(s.bucket)) return s.canIssue;
  if (!s.cutReq || !['fabric', 'demand', 'vendor'].includes(s.bucket)) return 0;
  return Math.max(0, Math.min(s.canIssue, qty - Math.max(+s.made || 0, +s.india || 0)));
}
/** Pieces of a line to cut now. A line with scrapped pieces shows its new ones at whatever stage it is, also those still
 *  waiting for printed cloth (Ravi, 27 Nov: a scrapped piece is "to cut", never "not started"). */
function p1ToCut(s) {
  if (s.recounted && s.cutReq && !['ppc', 'back'].includes(s.bucket)) return s.canCut + (s.needReprint || 0);
  return s.canCut > 0 && ['cut', 'fabric'].includes(s.bucket) ? s.canCut : 0;
}
function p1WipBuild() {
  const out = [], rows = flowRows().filter(x => !x.r.__t && x.s.bucket !== 'done' && x.s.bucket !== 'board'), open = new Set(rows.map(x => obUC(x.r.orderNo) + '|' + obUC(x.r.sku)));
  p1Events(); const lastOf = (k, o, s) => P1_EV.last.get(k + '|' + o + '|' + s) || null;
  /* at the printer: what the challans sent and we have not had back, on the order line it is for (p1PrinterWork, 25 Nov) — with
   * them still, or on the way to us (onWay, 26 Nov) */
  p1StillAtPrinter(p1PrinterWork('', '')).forEach(h => out.push(h));
  rows.forEach(x => { const s = x.s, r = x.r, q = +r.qty || 0, o = obUC(r.orderNo), k = obUC(r.sku);
    const rl = p1RfdLeft(x);
    if (rl > 0) { const p = lastOf('PLAN', o, k); out.push({ stage: 'RFD store', sku: k, orderNo: o, pcs: rl, unit: 'pcs', who: p1Pr(s.plan && s.plan.printer) || 'printer not given yet', since: p ? p.day : '', ref: 'cloth to send' }); }
    if (s.bucket === 'vendor') { const p = lastOf('PLAN', o, k); out.push({ stage: 'Printer', sku: k, orderNo: o, pcs: Math.max(0, q - p1MovedOn(s)), unit: 'pcs', who: p1Pr(s.plan && s.plan.printer) || 'printer not given yet', since: p ? p.day : '', ref: 'print order to give' }); }
    if (s.bucket === 'emb') out.push({ stage: 'Embroidery', sku: k, orderNo: o, pcs: Math.max(0, q - (s.embOk || 0)), unit: 'pcs', who: s.embTo || (s.plan && s.plan.emb && s.plan.emb.name) || 'Embroidery', since: '', ref: '' });
    const toCut = p1ToCut(s);
    if (toCut > 0) { const p = lastOf('PRN', o, k); out.push({ stage: 'Cutting', sku: k, orderNo: o, pcs: toCut, unit: 'pcs', who: 'Cutting department', since: p ? p.day : '', ref: 'to cut' }); }
    const toIssue = p1ToIssue(s, q);
    if (toIssue > 0) { const p = lastOf('CUT', o, k); out.push({ stage: 'Cut, in store', sku: k, orderNo: o, pcs: toIssue, unit: 'pcs', who: 'Store — to give a karigar', since: p ? p.day : '', ref: '' }); }
    let qcw = 0, away = 0; try { qcw = p1QcWaiting(x); away = p1QcAway(r); } catch (e) { console.warn('[ppc] QC not read for', o, k, e.message); }
    if (qcw > 0) { const p = lastOf('REC', o, k); out.push({ stage: 'QC', sku: k, orderNo: o, pcs: qcw, unit: 'pcs', who: 'Quality Control', since: p ? p.day : '', ref: 'to check' }); }
    if (away > 0) { const p = lastOf('QC', o, k); out.push({ stage: 'In alteration', sku: k, orderNo: o, pcs: away, unit: 'pcs', who: 'Quality Control', since: p ? p.day : '', ref: 'alteration, spotting or touching' }); }
    const fw = p1FgWaits(x);
    if (fw > 0) { const p = lastOf('QC', o, k); out.push({ stage: 'Finished Goods to accept', sku: k, orderNo: o, pcs: fw, unit: 'pcs', who: 'Finished Goods team', since: p ? p.day : '', ref: 'passed QC' }); }
    if (s.bucket === 'ship') { const p = lastOf('QC', o, k); out.push({ stage: 'To hand to shipping', sku: k, orderNo: o, pcs: q, unit: 'pcs', who: 'Shipping team', since: p ? p.day : '', ref: 'made, to hand over' }); }
  });
  /* with each karigar: Job Work issues of open lines not yet fully received */
  (PT.base || []).forEach(b => { if (!b) return; const o = obUC(b.orderNo), k = obUC(b.sku); if (!open.has(o + '|' + k)) return;
    const left = ptNum(b.issuePieces) - ptNum(b.receivedPieces) - ptNum(b.rejectionPieces);
    if (left > 0 && !b.frozen) out.push({ stage: 'With karigar', sku: k, orderNo: o, pcs: left, unit: 'pcs', who: b.empName || '—', since: p1Iso(b.issueDate || b.addedAt), ref: 'issued by ' + p1Who(b.addedBy) }); });
  return out.filter(w => w.pcs > 0);
}

/* ---------- the views ---------- */

/* ---------- the page: the ledger, and only the ledger (Ravi, 24 Oct: "I want ledger format only") ----------
 * Like the Greige Desk's fabric ledger: "Add a movement" buttons across the top (each opens the real entry form for a
 * line that is waiting for that step), a filter card, then every movement grouped by day with the SKU's running balance.
 * Pick a SKU (click it anywhere) and a card above the ledger shows its balance, where its pieces are and who has them. */
/** A movement's own name — the same after the list is read again, where its place in the list is not. */
const p1EvId = e => [e.k, e.ms, e.orderNo, e.sku, e.pcs, e.ref].join('|');
const p1Mv = e => `<span class="pl ${P1_MV[e.k][1]}">${P1_MV[e.k][0]}</span>`;
const P1_ADD = [
  ['PLAN', 'Plan', 'flppc', x => x.s.bucket === 'ppc'],
  /* only a line still waiting for its cloth (Demand) — a line already made from cloth given earlier is not asked for a challan */
  ['RFD', 'Fabric to printer', 'fldem', x => x.s.bucket === 'demand' && x.s.needFab && x.s.route !== 'stitch'],
  ['PRN', 'Printed back', 'flchl', x => x.s.printed && x.s.given > 0 && x.s.back < (+x.r.qty || 0)],
  ['CUT', 'Cut', 'pcut', x => x.s.canCut > 0 && ['cut', 'fabric', 'emb'].includes(x.s.bucket)],
  ['ISS', 'Give to karigar', 'pbase', x => typeof flowIssuable === 'function' && flowIssuable(x.r, x.s) > 0 && !['ppc', 'back', 'demand', 'vendor'].includes(x.s.bucket)],
  ['REC', 'Back from karigar', 'pbase', x => p1OpenIss(x.r).length > 0],
  ['QC', 'QC check', 'qc', x => { try { return p1QcWaiting(x) > 0; } catch (e) { return false; } }],
  ['FG', 'Into Finished Goods', 'fgi', x => p1FgWaits(x) > 0],
  ['SHIP', 'Hand to shipping', 'ord', x => x.s.bucket === 'ship']];
/** The Job Work issues still out with a karigar, per order line — indexed once (flowOpenIssues walks the whole register
 *  for every line, which on the real register made the page crawl). */
let P1_ISS = { src: null, n: -1, map: new Map() };
function p1OpenIss(r) {
  const src = PT.base || [];
  if (P1_ISS.src !== src || P1_ISS.n !== src.length) {
    const map = new Map();
    src.forEach(b => { if (!b || b.frozen || !(ptNum(b.issuePieces) - ptNum(b.receivedPieces) - ptNum(b.rejectionPieces) > 0)) return;
      const k = obUC(b.orderNo) + '|' + obUC(b.sku); (map.get(k) || map.set(k, []).get(k)).push(b); });
    P1_ISS = { src, n: src.length, map };
  }
  return P1_ISS.map.get(obUC(r.orderNo) + '|' + obUC(r.sku)) || [];
}
const p1MayTab = t => !!(ME && (ME.admin || (ME.tabs || []).includes(t)));
function p1Waiting(k) { const a = P1_ADD.find(x => x[0] === k); return a ? flowRows().filter(x => !x.r.__t && x.s.bucket !== 'done' && a[3](x)) : []; }

/** "Add a movement" (Ravi, 24 Oct: "instead of showing me this [a list in a box] filter out the list and only show what I
 *  am clicking at"): a button filters the page to that step — what is waiting for it, each with the button that opens
 *  its real entry form, and below, the ledger of that step only. Plan and fabric go SKU by SKU; the rest line by line. */
function p1Groups(k, sku) {
  const ws = p1Waiting(k).filter(x => !sku || obUC(x.r.sku) === sku);
  return k === 'PLAN' || k === 'RFD' ? [...ws.reduce((m, x) => { const s = obUC(x.r.sku); (m.get(s) || m.set(s, []).get(s)).push(x); return m; }, new Map())] : ws.map(x => [obUC(x.r.sku), [x]]);
}
function p1Pcs(k, x) {
  if (k === 'CUT') return x.s.canCut;
  if (k === 'ISS') return flowIssuable(x.r, x.s);
  if (k === 'REC') return p1OpenIss(x.r).reduce((t, b) => t + ptNum(b.issuePieces) - ptNum(b.receivedPieces) - ptNum(b.rejectionPieces), 0);
  if (k === 'QC') { try { return p1QcWaiting(x); } catch (e) { return 0; } }
  if (k === 'PRN') return Math.max(0, (+x.r.qty || 0) - x.s.back);
  if (k === 'FG') return p1FgWaits(x);
  if (k === 'SHIP') return +x.r.qty || 0;
  return +x.r.qty || 0;
}
const P1_DO = { PLAN: 'Plan', RFD: 'Make challan', PRN: 'Receive', CUT: 'Enter cutting', ISS: 'Issue', REC: 'Receive', QC: 'Check in QC', FG: 'Accept', SHIP: 'Hand over' };
/** Printed goods back, where the person is (28 Nov: "Receive" left for the old flow page). The same box the SHP board uses
 *  (flowDueRecvOpen), so the Printer's view rules hold: open challans first, goods that came with no challan, RFD stock.
 *  It covers the line's own printer; ruffle cloth sent separately is received against its own challan. */
function p1RecvPrinted(x) {
  const say = t => { if (typeof frToast === 'function') frToast(t, null, 6000); };
  const pr = x.s.plan && x.s.plan.printer, who = pr && (pr.code || pr.name);
  if (!who) return say('This line has no printer on its PPC plan. PPC sets one first; old vendor orders are received on Vendors → Printer\'s view.');
  flowDueRecvOpen(who, { orderNo: x.r.orderNo, sku: x.r.sku, none: () => say(`${x.r.orderNo} ${obUC(x.r.sku)}: nothing is still to come from ${pr.name || who}.`) });
}
/** The real entry form for one waiting group. */
function p1Do(k, xs) {
  if (P1.more && (k === 'PLAN' || k === 'RFD' || k === 'PRN')) { if (typeof frToast === 'function') frToast('Reading the fabric and printer registers — a moment…', null, 3000); P1.more.then(() => p1Do(k, xs)); return; }
  const x = xs[0], leave = fn => { p1Hide(); setTimeout(fn, 30); };
  /* the plan form and the challan return without a word when the lines no longer qualify: say so here (review, 26 Oct) */
  const said = what => setTimeout(() => { const d = $('ptDlg'); if ((!d || d.classList.contains('hide')) && typeof frToast === 'function') frToast(what, null, 6000); }, 400);
  if (k === 'PLAN') { flowPpcOpen(null, null, xs.map(y => y.s.key)); said('Nothing of this is waiting for a plan any more — press ↻ Refresh.'); }
  else if (k === 'RFD') { flowChallanForKeys(xs.map(y => y.s.key)); said('No challan to make for these lines — their cloth is not owed any more, or they need a printer on the plan first. Open Demand → RFD to check.'); }
  else if (k === 'CUT') leave(() => flowCutEntry(x.r, x.s));
  else if (k === 'ISS') leave(() => flowIssueEntry(x.r, x.s));
  else if (k === 'REC') flowRecvEntry(x.r);
  else if (k === 'QC') leave(() => showTab('qc'));
  else if (k === 'FG') leave(() => { if (typeof frFgView === 'function') frFgView('pending'); else showTab('fgi'); });
  else if (k === 'PRN') p1RecvPrinted(x);
  else if (k === 'SHIP') leave(() => showTab('ord'));   // the Order Console's Production to shipping, where the shipping team takes it
}
/** The lines of a lot still waiting for PPC's plan, for someone who may plan. */
function p1ToPlan(lines) { const a = P1_ADD.find(x => x[0] === 'PLAN'); return p1MayTab(a[2]) ? lines.filter(a[3]) : []; }
/** What to say of lines an outside maker is making (28 Nov: they read "Nothing waiting" until all had come in); '' for none.
 *  An outsourced line has no stage of its own, so the status says it. */
function p1Outside(xs) {
  const out = (xs || []).filter(x => x && x.s.bucket === 'out'); if (!out.length) return '';
  const who = [...new Set(out.map(x => p1Pr(x.s.plan && x.s.plan.outVendor)).filter(Boolean))];
  const left = out.reduce((t, x) => t + Math.max(0, (+x.r.qty || 0) - (+x.s.india || 0)), 0);
  return `With ${who.join(', ') || 'an outside maker'} · ${p1N(left)} to come`;
}
/** "Plan" on a lot or an order line, with the pieces waiting for it: the only step button on the Production list (Ravi,
 *  27 Nov: "add the to plan button back"; the other next-step buttons stay off). `line` is '' for the whole lot. */
function p1PlanBtn(lines, gk, line) {
  const xs = p1ToPlan(lines); if (!xs.length) return '';
  return `<button type="button" class="p1-go" data-p1plan="${esc(gk)}" data-p1line="${line}" title="Open the plan form for these pieces">Plan ${p1N(xs.reduce((t, x) => t + (+x.r.qty || 0), 0))}</button>`;
}
/* PLANNING BY EXCEL (Ravi, 2 Dec: "pehle to plan me hum excel se plan karte the wo chahiye" — the 17 Oct flow-ppc.js feature,
 * never wired into this lots page). Download gives every "To plan" line as a sheet (flowPpcXlOut/flowPpcXlRows — SKU, qty,
 * how it is made, fabric, printer…, a "Raise (yes/no)" column); filling it in and importing turns Raise = yes rows into that
 * line's draft and opens the SAME plan form this page's own "Plan" button opens (flowPpcOpen), ticked — nothing is raised by
 * the sheet alone, only by Save there, exactly as flow-ppc.js always worked. Shown only while something waits to be planned. */
/** Imported lines (Raise = yes) still in PPC with nobody having raised them yet — from the KEPT DRAFT (localStorage ppcDraft, from:
 *  'excel'), not the in-memory batch counter, so "Open imported" still finds them after a reload or a page left overnight: the batch
 *  that opened the plan form once (40 lines, FLOW_XL_BATCH) is only ever a first few of what a big sheet imports. */
function p1XlExcelLeft() {
  try {
    const d = flowPpcDrafts(), inPpc = new Set(flowRows().filter(x => x.s.bucket === 'ppc' || x.s.bucket === 'board').map(x => x.s.key));
    return Object.keys(d).filter(k => d[k] && d[k].from === 'excel' && inPpc.has(k));
  } catch (e) { return []; }
}
/** The next batch of imported lines, ticked — same as the form's own "Plan" button, just the keys come from the kept drafts. */
function p1XlOpenNext() {
  const left = p1XlExcelLeft(); if (!left.length) return;
  flowPpcOpen('', null, left.slice(0, 40));
  document.querySelectorAll('[data-fpick]').forEach(el => { el.checked = true; try { el.dispatchEvent(new Event('change')); } catch (e) { /* no listener yet */ } });
}
function p1PlanXl() {
  const xs = p1Waiting('PLAN'), left = p1XlExcelLeft(); if (!xs.length && !left.length) return '';
  return `<div class="p1-bar" style="margin-top:-8px">
    <button type="button" class="ghost" data-p1xlout title="The lines waiting for a plan, as an Excel sheet">Download plan (Excel)</button>
    <button type="button" class="ghost" data-p1xlin title="The sheet back, with Raise = yes on the lines to plan now">Import plan (Excel)</button>
    <!-- Ravi, 9 Dec: a Refresh button beside the plan buttons; it is the top-right link's own handler (data-p1r). -->
    <button type="button" class="ghost" data-p1r title="Read the PPC lines again">↻ Refresh</button>
    <input type="file" id="p1XlFile" accept=".xlsx,.csv" style="display:none">
    ${left.length ? `<button type="button" class="ghost" data-p1xlnext title="The sheet opened the first 40 (or fewer) ticked for Raise; this opens the rest, 40 at a time">Open imported (${p1N(left.length)})</button>` : ''}
    <span id="p1XlMsg" class="muted" style="font-size:12.5px"></span></div>`;
}
/** What is waiting for the chosen step, on the page itself. */
function p1WaitCard(k) {
  const a = P1_ADD.find(x => x[0] === k), q = P1.q.trim().toUpperCase();
  const gs = P1.groups = p1Groups(k, P1.f.sku).filter(([s, xs]) => !q || (s + ' ' + xs.map(x => x.r.orderNo).join(' ')).toUpperCase().includes(q));
  const who = xs => k === 'REC' ? p1OpenIss(xs[0].r).map(b => b.empName).join(', ') : p1Pr(xs[0].s.plan && xs[0].s.plan.printer);
  const tot = gs.reduce((t, [, xs]) => t + xs.reduce((u, x) => u + p1Pcs(k, x), 0), 0);
  return `<div class="lg-card lg-wait"><div class="lg-cap lg-waith"><span class="pl ${P1_MV[k][1]}">${esc(a[1])}</span><b>${p1N(gs.length)}</b> ${k === 'PLAN' || k === 'RFD' ? 'SKUs' : 'lines'} waiting · <b>${p1N(tot)}</b> pcs${P1.f.sku ? ' · ' + esc(P1.f.sku) : ''}
      <span style="margin-left:auto;color:var(--muted)">Below: the ledger of this step only</span><button type="button" class="lg-go sm" data-p1act-off>× Show everything</button></div>
    <div class="lg-scroll" style="max-height:46vh"><table class="lg-t"><thead><tr><th>SKU</th><th>Orders</th><th>${k === 'REC' ? 'Karigar' : 'Printer'}</th><th class="num">Pcs</th><th></th></tr></thead><tbody>
    ${gs.slice(0, 400).map(([s, xs], i) => `<tr><td><b>${esc(s)}</b><div class="sub">${esc([xs[0].r.articleSubtype || xs[0].r.articleType || xs[0].r.itemName, xs[0].r.color, xs[0].r.size].filter(Boolean).join(' · '))}</div></td>
      <td>${esc(xs.map(x => x.r.orderNo).join(', '))}</td><td>${esc(who(xs)) || '<span class="muted">—</span>'}</td><td class="num"><b>${p1N(xs.reduce((u, x) => u + p1Pcs(k, x), 0))}</b></td>
      <td style="text-align:right">${p1MayTab(a[2]) ? `<button type="button" class="lg-yes" data-p1do="${i}">${P1_DO[k]}</button>` : ''}</td></tr>`).join('') || `<tr><td colspan="5" class="empty">Nothing is waiting for ${esc(a[1].toLowerCase())}${P1.f.sku ? ' on ' + esc(P1.f.sku) : ''}.</td></tr>`}
    </tbody></table></div></div>`;
}

/** The SKU card's places, the same place twice made one (Ravi, 26 Oct: "isn't this looking messy"): one challan's lines
 *  for the same orders came out as two identical rows. */
function p1WipRows(wip) {
  const m = new Map();
  wip.forEach(w => { const k = [w.stage, w.who, w.orderNo, w.since, w.unit].join('|'), e = m.get(k); if (e) e.pcs += w.pcs; else m.set(k, Object.assign({}, w)); });
  return [...m.values()];
}
/** A list of orders: the first two, and "+N more" that opens the rest in place. */
function p1Ords(list) {
  const os = String(list || '').split(/\s*[,+]\s*/).map(x => x.trim()).filter(Boolean);
  if (os.length <= 2) return `<span class="muted ords">${esc(os.join(', '))}</span>`;
  return `<span class="muted ords">${esc(os.slice(0, 2).join(', '))} <details class="more-ords"><summary>+${os.length - 2} more</summary><span>${esc(os.slice(2).join(', '))}</span></details></span>`;
}
/** The SKU's card above the ledger: its balance, where its pieces are and who has them, and its next steps. */
function p1SkuCard(sku, ev) {
  const mine = ev.filter(e => e.sku === sku && e.unit !== 'm'), sum = ks => mine.filter(e => ks.includes(e.k)).reduce((t, e) => t + e.pcs, 0);
  const rows = flowRows().filter(x => !x.r.__t && obUC(x.r.sku) === sku && x.s.bucket !== 'done' && x.s.bucket !== 'board');
  const np = rows.filter(x => x.s.bucket === 'ppc' || x.s.bucket === 'back').reduce((t, x) => t + (+x.r.qty || 0), 0);
  const mk = rows.filter(x => !['ppc', 'back'].includes(x.s.bucket)).reduce((t, x) => t + Math.max(0, (+x.r.qty || 0) - x.s.qc), 0);
  const rd = rows.reduce((t, x) => t + Math.max(0, Math.min(+x.r.qty || 0, x.s.qc) - x.s.india), 0);
  const wip = p1Wip().filter(w => w.sku === sku), what = rows[0] ? [rows[0].r.articleSubtype || rows[0].r.articleType || rows[0].r.itemName, rows[0].r.color, rows[0].r.size].filter(Boolean).join(' · ') : '';
  const fg = typeof fgiOf === 'function' ? Math.max(0, fgiOf(sku).current || 0) : 0;
  const acts = P1_ADD.filter(a => p1MayTab(a[2]) && rows.some(x => a[3](x)));
  return `<div class="lg-card lg-skucard"><div class="sk-h"><div><div class="sk-crumb">SKU</div><h2>${esc(sku)}</h2><div class="muted">${esc(what)}${rows.length ? ' · ' + new Set(rows.map(x => x.r.orderNo)).size + ' open order(s)' : ''}</div></div>
      <span style="display:flex;gap:8px">${P1.f.sku === sku ? '' : `<button type="button" class="lg-go" data-p1only="${esc(sku)}">Only this SKU in the ledger</button>`}<button type="button" class="lg-go" data-p1close>× Close</button></span></div>
    <div class="sk-tiles">${[['Ordered (all time)', sum(['IN']), ''], ['Not planned', np, 'var(--bad)'], ['In production', mk, ''], ['Passed QC, not in FG', rd, 'var(--accent)'], ['Finished Goods in store', fg, ''], ['Sent from production', sum(['FG', 'SHIP']), 'var(--accent)']]
      .map(t => `<div><b style="${t[2] ? 'color:' + t[2] : ''}">${p1N(t[1])}</b><span>${t[0]}</span></div>`).join('')}</div>
    <div class="sk-row"><div class="sk-where"><div class="lg-h">Where it is now — and who has it</div>${p1WipRows(wip).map(w => { const d = p1Days(w.since);
        return `<div class="lg-mv"><span class="pl mv-make">${esc(w.stage)}</span><b>${p1N(w.pcs)}${w.unit === 'm' ? ' m' : ''}</b><span class="who">${esc(w.who)}</span>${p1Ords(w.orderNo)}<span class="muted" style="margin-left:auto;white-space:nowrap${d != null && d > 7 ? ';color:var(--bad);font-weight:700' : ''}">${w.since ? p1Day(w.since) + ' · ' + d + ' d' : ''}</span></div>`; }).join('') || '<div class="muted">Nothing of it is in production now.</div>'}</div>
      ${acts.length ? `<div class="sk-acts"><div class="lg-h">Next for this SKU</div>${acts.map(a => `<button type="button" class="lg-yes" data-p1add="${a[0]}" data-p1add-sku="${esc(sku)}">${esc(a[1])}</button>`).join('')}</div>` : ''}</div></div>`;
}

/* ---------- PRODUCTION: the open lines, SKU by SKU ---------- */
const p1Art = r => String(r.articleType || String(r.articleSubtype || r.itemName || '').split(/\s+/)[0] || 'Other').trim() || 'Other';
/** The open lines, SKU by SKU, with what sits in each column. */
function p1Inv() {
  const key = p1SrcKey(); if (p1Same(P1_INVC.key, key)) return P1_INVC.out;
  const res = p1InvBuild(); P1_INVC = { key, out: res }; return res;
}
function p1InvBuild() {
  let rc = { line: {} }; try { rc = flowRfdCover(); } catch (e) { /* not loaded */ }
  /* ONE LINE PER LOT (Ravi, 28 Oct): the open lines of each plan together; a SKU not planned yet is one line of its own */
  const by = new Map(), lineG = new Map(), L = p1Lots();
  const wipOf = new Map(); p1Wip().forEach(h => { const k = h.orderNo + '|' + h.sku; (wipOf.get(k) || wipOf.set(k, []).get(k)).push(h); });
  flowRows().forEach(x => {
    if (x.r.__t || x.s.bucket === 'done' || x.s.bucket === 'board') return;   // 'board': a new Shopify order the SHP board plans (live, 28 Oct)
    const k = obUC(x.r.sku), q = +x.r.qty || 0, s = x.s, lot = L.byLine.get(s.key) || null, gk = lot ? lot.id : 'NEW|' + k;
    const e = by.get(gk) || { gk, lot, sku: k, art: p1Art(x.r), fam: String(x.r.articleSubtype || ''), wl: [], what: [x.r.articleSubtype || x.r.articleType || x.r.itemName, x.r.color, x.r.size].filter(Boolean).join(' · '), lines: [], orders: new Set(),
      ordered: 0, notPlanned: 0, short: 0, fab: 0, fabM: 0, cut: 0, raw: 0, kar: 0, qc: 0, ready: 0, isNew: false };
    e.lines.push(x); e.wl.push(p1WipLine(x, wipOf)); lineG.set(s.key, e); e.orders.add(x.r.orderNo); e.ordered += q;
    if (s.bucket === 'ppc' || s.bucket === 'back') e.notPlanned += q;
    if (s.bucket === 'ppc' && x.recent) e.isNew = true;
    const f = rc.line[s.key]; if (f && f.short > 0) e.short += f.short;
    if (s.needFab || s.bucket === 'vendor' || (s.printed && s.given > 0 && s.back < q)) e.fab += s.needFab || s.bucket === 'vendor' ? q : Math.max(0, q - s.back);
    if (s.canCut > 0 && ['cut', 'fabric', 'emb'].includes(s.bucket)) e.cut += s.canCut;
    if (typeof flowIssuable === 'function' && !['ppc', 'back', 'demand', 'vendor'].includes(s.bucket)) e.raw += flowIssuable(x.r, s);
    try { e.qc += flowQcWaiting(x.r, s) + flowQcLine(x.r).altOpen + flowQcLine(x.r).deptOpen; } catch (err) { /* QC not read */ }
    if (s.bucket === 'ship') e.ready += q; else e.ready += p1FgWaits(x);
    by.set(gk, e);
  });
  (PT.base || []).forEach(b => { if (!b || b.frozen) return; const e = lineG.get(flowKey(b.orderNo, b.sku)); if (!e) return;
    e.kar += Math.max(0, ptNum(b.issuePieces) - ptNum(b.receivedPieces) - ptNum(b.rejectionPieces)); });
  /* Finished Goods stock: the whole ledger added up once, not once per SKU (fgiOf re-adds all of it every call) */
  let fgs = null; try { fgs = typeof fgiStock === 'function' ? fgiStock() : null; } catch (err) { fgs = null; }
  return [...by.values()].map(e => Object.assign(e, { fg: fgs && fgs.get(e.sku) ? Math.max(0, fgs.get(e.sku).current || 0) : 0, tot: e.fab + e.cut + e.raw + e.kar + e.qc + e.ready }))
    .sort((a, b) => !!a.lot - !!b.lot || String(a.lot ? a.lot.id : '').localeCompare(String(b.lot ? b.lot.id : '')) || a.sku.localeCompare(b.sku));
}
/* ---------- PRODUCTION, THE PPC MANAGER'S LIST (Ravi, 2 Nov: "make the changes we discussed", after the SHP board) ----------
 * One line per LOT (grey), its order lines under it when opened. Across: the item, the pieces, the printer, then where the
 * pieces are now — At printer, To cut, Cut, in store, With karigar, In QC, Into FG — each a plain number of pieces waiting there
 * with the days they have waited (red after 7), ✓ once the stage is done, · before the work gets there, — when the lot does
 * not go that way. Then where the lot is and its ready date (late in red), and ONE button: the step that is due.
 * On top: the stage buckets (lots and pieces waiting, how many late), the filters, and Pending / Late / Stuck / Complete.
 * A click on the lot number opens its HISTORY: every step, by whom and when. */
/* AT RFD STORE (Ravi, 24 Nov: "printer ko jane se pahle ye greige store me rfd wale ke pas jayega ki ye printing order is vendor ko dena h"):
 * a printing lot first waits at the RFD store, with the printer it is for; the pieces whose cloth (or cut pieces) has gone are At printer.
 * A part-sent line is in both: what is still to send at the store, what went at the printer. */
const P1_COLS = [['rfd', 'At RFD store'], ['prn', 'At printer'], ['cut', 'To cut'], ['iss', 'Cut, in store'], ['kar', 'With karigar'], ['qc', 'In QC'], ['alt', 'In alteration'], ['rdy', 'Into FG'], ['ship', 'To hand to shipping']];
const P1_BUCKETS = [['plan', 'To plan']].concat(P1_COLS);
const P1_COL_OF = { 'RFD store': 'rfd', Printer: 'prn', Embroidery: 'prn', Cutting: 'cut', 'Cut, in store': 'iss', 'With karigar': 'kar', QC: 'qc', 'In alteration': 'alt', 'Finished Goods to accept': 'rdy', 'To hand to shipping': 'ship' };
const P1_NOW = { plan: 'Not planned', rfd: 'At RFD store', prn: 'At printer', cut: 'To cut', iss: 'Cut, in store', kar: 'With karigar', qc: 'In QC', alt: 'In alteration', rdy: 'Ready for FG', ship: 'To hand to shipping' };
const P1_STUCK = 7;   // days at one place before a lot is stuck
/* SPY is Shopify's bulk orders, put on the book from a Sales Order: without its own entry it fell to src SO and showed as B2B (Ravi, 10 Dec). */
const P1_CHAN = { SHP: 'Shopify', SPY: 'Shopify', SO: 'B2B', B2B: 'B2B', AMZ: 'Amazon', ETSY: 'Etsy', ONL: 'Online' };
/* THE ORDER NUMBER SAYS THE CHANNEL (Ravi, 24 Nov: AMZ-24112026-01-AIR showed "B2B"): every line put on the book from a Sales Order
 * carries src 'SO', whatever its channel, so the number's first part (AMZ / SHP / B2B / ETSY / ONL …) is read first; src only after. */
const p1Chan = r => { const pre = obUC(String(r.orderNo || '').split('-')[0]), src = obUC(r.src);
  return (pre !== 'SO' && P1_CHAN[pre]) || (src !== 'SO' && P1_CHAN[src]) || P1_CHAN[pre] || P1_CHAN[src] || src || 'Other'; };
/** The pieces cut and received that are still good: a scrapped piece finishes no stage (Ravi, 27 Nov). */
const p1GoodCut = s => (s.recounted ? s.cutGood : +s.cut || 0);
const p1GoodReceived = s => (s.recounted ? s.receivedAll - s.rej.qc : +s.received || 0);
/** Where one order line's pieces are: for each stage w = waiting, m = metres at the printer, done, na (not this line's way). */
function p1LineStages(x, w) {
  const s = x.s, q = +x.r.qty || 0, rt = s.plan ? flowRouteOf(s.plan) : '', planned = !(s.bucket === 'ppc' || s.bucket === 'back');
  const printed = planned && (['inhouse', 'emb', 'quilt'].includes(rt) || s.printed || s.needFab || s.bucket === 'vendor' || s.bucket === 'emb' || w.grg + w.prn + w.emb + w.m > 0);
  const cuts = planned && !['jobwork', 'outsource'].includes(rt), made = planned && rt !== 'outsource';
  const g = (w0, m0, done, use) => ({ w: use ? w0 : 0, m: use ? m0 : 0, done: use && done && !w0 && !m0, na: !use });
  const mto = typeof flowIsMto === 'function' && flowIsMto(x.r);   // made to order: handed to shipping, never accepted into FG
  const cut = p1GoodCut(s), received = p1GoodReceived(s);
  return { planned, q, plan: { w: planned ? 0 : q, m: 0, done: planned, na: false },
    rfd: g(w.grg, 0, (+s.fabSent || 0) > 0 || (+s.given || 0) > 0 || (+s.back || 0) > 0 || cut >= q || (+s.issuedNet || 0) >= q, printed),
    prn: g(w.prn + w.emb, w.m, (+s.back || 0) + (+s.embOk || 0) >= q || cut >= q || (+s.issuedNet || 0) >= q, printed),
    cut: g(w.cut, 0, cut >= q || (+s.issuedNet || 0) >= q, cuts),
    iss: g(w.raw, 0, (+s.issuedNet || 0) >= q || received >= q, made),
    kar: g(w.kar, 0, received >= q || (+s.qc || 0) >= q, made),
    qc: g(w.qc, 0, (+s.qc || 0) >= q || (+s.india || 0) >= q, planned),
    alt: g(w.alt, 0, (+s.qc || 0) >= q || (+s.india || 0) >= q, planned),
    rdy: g(w.rdy, 0, (+s.india || 0) >= q || s.bucket === 'done', planned && (!mto || w.rdy > 0)),
    ship: g(w.ship, 0, s.bucket === 'done', planned && (mto || w.ship > 0)) };   // pieces held there are never hidden
}
/** Several lines' stages added up: waiting summed; done only when every line that goes that way is done. */
function p1SumStages(ls) {
  const S = {}; P1_BUCKETS.forEach(([k]) => { const xs = ls.map(l => l[k]).filter(c => !c.na);
    S[k] = { w: xs.reduce((t, c) => t + c.w, 0), m: xs.reduce((t, c) => t + c.m, 0), na: !xs.length, done: !!xs.length && xs.every(c => c.done) }; });
  return S;
}
/** The days the oldest pieces have waited at each stage, and who has them (printer, karigars). */
function p1HoldDays(holds) {
  const D = {}; (holds || []).forEach(h => { const k = h.stage === 'Printer' && h.ref === 'print order to give' ? 'rfd' : P1_COL_OF[h.stage]; if (!k) return; const d = p1Days(h.since), e = D[k] || (D[k] = { days: null, who: [] });
    if (d != null && (e.days == null || d > e.days)) e.days = d;
    if ((k === 'rfd' || k === 'prn' || k === 'kar') && h.who && !e.who.includes(h.who)) e.who.push(h.who);
    if (h.onWay) { const t = e.onWay || (e.onWay = { w: 0, m: 0 }); t[h.unit === 'm' ? 'm' : 'w'] += h.pcs; } });
  return D;
}
/** The stage a lot (or line) is held at now: the one with the oldest pieces past 7 days, else the one with the most pieces. */
function p1HeldAt(S, D) {
  const at = P1_BUCKETS.filter(([k]) => S[k].w > 0 || S[k].m > 0);
  if (!at.length) return '';
  const stuck = at.filter(([k]) => ((D[k] || {}).days || 0) > P1_STUCK).sort((a, b) => D[b[0]].days - D[a[0]].days)[0];
  return (stuck || at.slice().sort((a, b) => (S[b[0]].w + S[b[0]].m) - (S[a[0]].w + S[a[0]].m))[0])[0];
}
/** THE LIST, worked out once each time the registers change (not on every click or letter typed — Ravi, 2 Nov: "make it fast"). */
let P1_BOARDC = { key: null, out: null };
function p1Board() {
  const key = p1SrcKey().concat([p1Wip()]); if (P1_BOARDC.out && p1Same(P1_BOARDC.key, key)) return P1_BOARDC.out;
  const all = p1Inv(), wip = p1Wip(), today = p1Local();
  const holdsOf = new Map(); wip.forEach(h => { const k = flowKey(h.orderNo, h.sku); (holdsOf.get(k) || holdsOf.set(k, []).get(k)).push(h); });
  all.forEach(r => {
    r.ln = r.lines.map((x, i) => { const st = p1LineStages(x, r.wl[i]), holds = holdsOf.get(x.s.key) || [], D = p1HoldDays(holds);
      const due = String((x.s.plan && x.s.plan.dates && x.s.plan.dates.ready) || x.r.mtoDue || '');
      return { x, st, D, due, at: p1HeldAt(st, D), chan: p1Chan(x.r), printer: p1Pr(x.s.plan && x.s.plan.printer) }; });
    r.stg = p1SumStages(r.ln.map(l => l.st));
    r.holds = r.ln.reduce((a, l) => a.concat(holdsOf.get(l.x.s.key) || []), []); r.D = p1HoldDays(r.holds); r.at = p1HeldAt(r.stg, r.D);
    r.due = r.ln.map(l => l.due).filter(Boolean).sort()[0] || '';
    r.over = r.due && r.due < today ? p1Days(r.due) : 0;
    r.stuck = Math.max(0, ...Object.entries(r.D).map(([k, d]) => r.stg[k] && (r.stg[k].w || r.stg[k].m) ? d.days || 0 : 0));
    r.chans = [...new Set(r.ln.map(l => l.chan))]; r.printers = [...new Set(r.ln.map(l => l.printer).filter(Boolean))];
    r.kars = (r.D.kar || { who: [] }).who;
    r.find = ((r.lot ? r.lot.no + ' ' + r.lot.id + ' ' : '') + r.sku + ' ' + r.what + ' ' + [...r.orders].join(' ') + ' ' + r.holds.map(w => w.who).join(' ') + ' ' + r.printers.join(' ')).toUpperCase(); });
  P1_BOARDC = { key, out: all }; return all;
}
/** COMPLETE: lots whose every line has left production, newest first. */
function p1DoneLots() {
  const L = p1Lots(), by = new Map(), ev = p1Events(), last = new Map();
  ev.forEach(e => { if (P1_END.has(e.k) || e.k === 'QC') last.set(flowKey(e.orderNo, e.sku), e.day); });
  flowRows().forEach(x => { if (x.r.__t || x.s.bucket !== 'done') return; const lot = L.byLine.get(x.s.key), gk = lot ? lot.id : 'DONE|' + obUC(x.r.sku);
    const e = by.get(gk) || by.set(gk, { gk, lot, sku: obUC(x.r.sku), what: [x.r.articleSubtype || x.r.articleType || x.r.itemName, x.r.color, x.r.size].filter(Boolean).join(' · '), ordered: 0, orders: new Set(), day: '', printer: p1Pr(x.s.plan && x.s.plan.printer), chans: new Set() }).get(gk);
    e.ordered += +x.r.qty || 0; e.orders.add(x.r.orderNo); e.chans.add(p1Chan(x.r)); const d = last.get(x.s.key) || ''; if (d > e.day) e.day = d; });
  return [...by.values()].sort((a, b) => String(b.day).localeCompare(String(a.day)));
}
/** The finished lots, worked out once for each reading of the board — the Complete tab shows its count before it is opened
 *  (fix 10: it read 0 until then, while the Report listed completed lines). */
let P1_DONEC = { board: null, out: [] };
function p1DoneRead() {
  if (P1_DONEC.board !== P1_BOARDC.out) P1_DONEC = { board: P1_BOARDC.out, out: p1DoneLots() };
  return P1_DONEC.out;
}
/* CLEANER STAGE CELLS (Ravi, 24 Nov: "refine this page design too" — keep the columns, read them faster): pieces waiting as an
 * amber pill with their days (red past 7), done as a soft ✓, a stage not reached yet left blank, a stage the lot does not go
 * through a faint dash. */
/** Pieces and metres side by side, never added: "48", "2 m", "48 + 2 m". */
const p1QtyTxt = (w, m) => `${w ? p1N(w) : ''}${m ? `${w ? ' + ' : ''}${p1N(m)} m` : ''}`;
function p1StageCell(c, d, k) {
  if (!c || c.na) return '<td class="sg sna">—</td>';
  if (c.w || c.m) { const late = d && d.days != null && d.days > P1_STUCK;
    return `<td class="sg"><span class="wp${late ? ' late' : ''}"><b>${p1QtyTxt(c.w, c.m)}</b>${d && d.days != null ? `<i>${d.days} d</i>` : ''}</span>`
      + `${k === 'rfd' && d && d.who && d.who.length ? `<span class="for">for ${esc(d.who.join(', '))}</span>` : ''}`   // the RFD store sees which printer it is for
      + `${k === 'prn' && d && d.onWay ? `<span class="for">${p1QtyTxt(d.onWay.w, d.onWay.m)} sent, to receive</span>` : ''}</td>`; }
  return c.done ? '<td class="sg sdone"><span class="dn">✓</span></td>' : '<td class="sg"></td>';
}
/** A lot that needs a look now: past its ready date, or stuck at one place past 7 days. */
const p1Urgent = r => r.over > 0 || r.stuck > P1_STUCK;
/** Pending's order (Ravi, 24 Nov: late and stuck first): the urgent lots on top, the latest first, then the longest stuck;
 *  the rest as before — not planned first, then by lot number. */
function p1PendingOrder(a, b) {
  const ua = p1Urgent(a), ub = p1Urgent(b);
  if (ua !== ub) return ua ? -1 : 1;
  if (ua) return b.over - a.over || b.stuck - a.stuck;
  return !!a.lot - !!b.lot || String(a.lot ? a.lot.id : '').localeCompare(String(b.lot ? b.lot.id : '')) || a.sku.localeCompare(b.sku);
}
function p1DrawInv() {
  const el = $('p1Home');
  let all = [];
  try { all = p1Board(); } catch (e) { el.innerHTML = `<div class="p1-head"><h1 class="lm-h">PPC</h1></div><div class="card"><div class="empty" style="color:var(--bad)">Could not read the lines: ${esc(e.message || e)}</div></div>`; return; }
  const q = P1.q.trim().toUpperCase(), wk = n => p1Local(Date.now() + n * 864e5), today = p1Local();
  /* the filters other than the tab and the bucket: search, channel, printer, karigar, due */
  const keep = r => (!q || r.find.includes(q)) && (!P1.ch || r.chans.includes(P1.ch)) && (!P1.prn || r.printers.includes(P1.prn)) && (!P1.kar || r.kars.includes(P1.kar))
    && (!P1.due || (P1.due === 'over' ? r.over > 0 : P1.due === 'none' ? !r.due : r.due && r.due >= today && r.due <= wk(P1.due === 'week' ? 7 : 15)));
  const base = all.filter(keep), late = base.filter(r => r.over > 0), stuck = base.filter(r => r.stuck > P1_STUCK);
  const tabRows = P1.tab === 'late' ? late : P1.tab === 'stuck' ? stuck : base;
  const rows = P1.tab === 'done' ? [] : tabRows.filter(r => !P1.stage || (r.stg[P1.stage] && (r.stg[P1.stage].w > 0 || r.stg[P1.stage].m > 0)))
    .sort((a, b) => P1.tab === 'late' ? b.over - a.over : P1.tab === 'stuck' ? b.stuck - a.stuck : p1PendingOrder(a, b));
  const done = p1DoneRead().filter(r => (!q || (r.sku + ' ' + (r.lot ? r.lot.no : '') + ' ' + [...r.orders].join(' ')).toUpperCase().includes(q)) && (!P1.ch || r.chans.has(P1.ch)) && (!P1.prn || r.printer === P1.prn));
  const opts = (vals, cur, all0) => `<option value="">${all0}</option>` + [...new Set(vals)].filter(Boolean).sort().map(v => `<option${v === cur ? ' selected' : ''}>${esc(v)}</option>`).join('');
  /* the stage boxes lead with the pieces waiting, the lots and the late ones under them (Ravi, 24 Nov: "refine this page") */
  const bucket = ([k, t]) => { const ls = tabRows.filter(r => r.stg[k] && (r.stg[k].w > 0 || r.stg[k].m > 0)), pcs = ls.reduce((s, r) => s + r.stg[k].w, 0), m = ls.reduce((s, r) => s + r.stg[k].m, 0), lt = ls.filter(r => r.over > 0).length;
    return `<button type="button" class="bk${P1.stage === k ? ' on' : ''}${ls.length ? '' : ' zero'}${lt ? ' late' : ''}" data-p1st="${k}" title="Only the lots with pieces waiting at ${esc(t)} — click again for all"><b>${esc(t)}</b>`
      + `<span class="bk-n">${!pcs && m ? `${p1N(m)}<small> m</small>` : `${p1N(pcs)}<small> pcs${m ? ' + ' + p1N(m) + ' m' : ''}</small>`}</span>`
      + `<span class="bk-s">${p1N(ls.length)} lot${ls.length === 1 ? '' : 's'}${lt ? ` · <i>${p1N(lt)} late</i>` : ''}</span></button>`; };
  const tab = (v, t, n) => `<button type="button" class="${P1.tab === v ? 'on' : ''}" data-p1tab="${v}">${esc(t)} · ${p1N(n)}</button>`;
  const status = (at, due, over, outside) => `<b>${esc(at ? P1_NOW[at] : outside || 'Nothing waiting')}</b><span class="rb${over ? ' late' : ''}">${due ? p1Day(due) : 'no date'}${over ? ` · ${over} d late` : ''}</span>`;
  /* no lot: "To plan" only while something of it waits for a plan; a line already in production without a PPC plan (issued
   * from Job Work, or planned before lot numbers began) says "No lot" */
  const lotNo = r => `<a class="p1-lotno${r.lot ? '' : r.notPlanned ? ' new' : ' none'}" data-p1hist="${esc(r.gk)}" title="This lot's history">${r.lot ? esc(p1LotTxt(r.lot)) : r.notPlanned ? 'To plan' : 'No lot'}</a>`;
  const prnCell = r => r.notPlanned && r.notPlanned >= r.ordered ? '<b class="np">not planned</b>' : r.printers.length ? esc(r.printers.join(', ')) : '<span class="muted">no printer</span>';
  const overNote = xs => { const o = xs.filter(x => x && x.s.overPrint); return o.length ? `<div class="sm" style="color:var(--bad);font-weight:700">Printer has ${p1N(o.reduce((t, x) => t + x.s.overPrint, 0))}, order is ${p1N(o.reduce((t, x) => t + (+x.r.qty || 0), 0))}</div>` : ''; };
  const rejNote = ws => { const n = ws.reduce((t, w) => t + ((w && w.rej) || 0), 0); return n ? `<div class="sm" style="color:var(--bad)">${p1N(n)} rejected</div>` : ''; };
  const lotRow = r => { const open = P1.inv === r.gk;
    let h = `<tr class="p1r lot${open ? ' open' : ''}${p1Urgent(r) ? ' urgent' : ''}" data-p1row="${esc(r.gk)}"><td class="lc"><span class="caret">${r.lines.length > 0 ? (open ? '▾' : '▸') : ''}</span>${lotNo(r)}${r.lot ? `<div class="muted sm">from ${esc(P1_LOT_FROM[r.lot.end] || '')} · ${r.orders.size} order${r.orders.size > 1 ? 's' : ''}</div>` : `<div class="muted sm">${r.orders.size} order${r.orders.size > 1 ? 's' : ''}</div>`}</td>
      <td class="it"><b>${esc(r.sku)}</b>${r.isNew ? ' <span class="pill-new">NEW</span>' : ''}<div class="muted sm">${esc(r.what)}</div>${rejNote(r.wl || [])}${overNote(r.lines)}</td><td class="num"><b>${p1N(r.ordered)}</b></td><td class="pr">${prnCell(r)}</td>
      ${P1_COLS.map(([k]) => p1StageCell(r.stg[k], r.D[k], k)).join('')}<td class="stc">${status(r.at, r.due, r.over, p1Outside(r.lines))}</td><td class="nx"><button type="button" class="p1-hbtn" data-p1hist="${esc(r.gk)}" title="Every step of this lot — by whom and when">History</button>${p1PlanBtn(r.lines, r.gk, '')}</td></tr>`;
    if (open) h += r.ln.map((l, i) => { const od = l.due && l.due < today ? p1Days(l.due) : 0;
      return `<tr class="p1l"><td class="lc"><a class="p1-ord" data-p1hist="${esc(r.gk)}" data-p1ho="${esc(l.x.r.orderNo)}" title="This order's history">${esc(l.x.r.shopOrderNo || l.x.r.orderNo)}</a><span class="ch">${esc(l.chan)}</span></td>
        <td class="it muted sm">${esc(p1Day(p1Iso(l.x.r.orderDate) || l.x.r.openIso || ''))}${rejNote([(r.wl || [])[i]])}${overNote([l.x])}${pslSlot({ orderNo: l.x.r.orderNo, sku: l.x.r.sku, size: l.x.r.size, qty: ((r.wl || [])[i] || {}).bal })}</td><td class="num">${p1N(l.st.q)}</td><td class="pr">${l.printer ? esc(l.printer) : l.st.planned ? '<span class="muted">—</span>' : '<b class="np">not planned</b>'}</td>
        ${P1_COLS.map(([k]) => p1StageCell(l.st[k], l.D[k], k)).join('')}<td class="stc sm">${status(l.at, l.due, od, p1Outside([l.x]))}</td><td class="nx">${p1PlanBtn([l.x], r.gk, i)}</td></tr>`; }).join('');
    return h; };
  const shown = rows.slice(0, P1.lim), R0 = gk => all.find(r => r.gk === gk);
  el.innerHTML = `<div class="p1-head"><h1 class="lm-h">PPC</h1>${p1ViewSeg()}<span class="p1-read">${P1.err ? `<b style="color:var(--bad)">Could not read everything: ${esc(P1.err)}</b> · ` : ''}${P1.more ? 'Reading the rest… · ' : ''}${P1.loading ? 'Reading…' : 'Read ' + (P1.at || '—')} · <a data-p1r>↻ Refresh</a></span></div>
    <div class="p1-bks">${P1_BUCKETS.map(bucket).join('')}</div>
    <div class="p1-bar"><input type="search" class="p1-q" id="p1Q" placeholder="Search lot, SKU, order, printer, karigar…" value="${esc(P1.q)}">
      <select data-p1fl="ch">${opts(all.reduce((a, r) => a.concat(r.chans), []), P1.ch, 'All channels')}</select>
      <select data-p1fl="prn">${opts(all.reduce((a, r) => a.concat(r.printers), []), P1.prn, 'All printers')}</select>
      <select data-p1fl="kar">${opts(all.reduce((a, r) => a.concat(r.kars), []), P1.kar, 'All karigars')}</select>
      <select data-p1fl="due">${[['', 'Any due date'], ['over', 'Past due'], ['week', 'Due in 7 days'], ['2w', 'Due in 15 days'], ['none', 'No due date']].map(o => `<option value="${o[0]}"${P1.due === o[0] ? ' selected' : ''}>${o[1]}</option>`).join('')}</select>
      <div class="p1-tabs">${tab('', 'Pending', base.length)}${tab('late', 'Late', late.length)}${tab('stuck', 'Stuck ' + P1_STUCK + '+ d', stuck.length)}${tab('done', 'Complete', done.length)}</div></div>
    ${p1PlanXl()}
    <div class="card p1-list"><table class="p1t p1g"><thead><tr><th>Lot / order</th><th>Item</th><th class="num">Pcs</th><th>Printer</th>${P1_COLS.map(([k, t]) => `<th class="sg${P1.stage === k ? ' on' : ''}">${esc(t)}</th>`).join('')}<th>Status · ready by</th><th class="nx"></th></tr></thead><tbody>
    ${P1.tab === 'done' ? done.slice(0, P1.lim).map(r => `<tr class="p1r lot done"><td class="lc"><span class="p1-lotno${r.lot ? '' : ' new'}">${r.lot ? esc(p1LotTxt(r.lot)) : '—'}</span><div class="muted sm">${r.orders.size} order${r.orders.size > 1 ? 's' : ''}</div></td>
        <td class="it"><b>${esc(r.sku)}</b><div class="muted sm">${esc(r.what)}</div></td><td class="num"><b>${p1N(r.ordered)}</b></td><td class="pr">${esc(r.printer) || '<span class="muted">—</span>'}</td>
        ${P1_COLS.map(() => p1StageCell({ done: true })).join('')}<td class="stc"><b>Complete</b><span class="rb">${r.day ? p1Day(r.day) : ''}</span></td><td></td></tr>`).join('') || `<tr><td colspan="${P1_COLS.length + 6}" class="empty">No lot has left production yet.</td></tr>`
      : shown.map(lotRow).join('') || `<tr><td colspan="${P1_COLS.length + 6}" class="empty">${P1.tab === 'late' ? 'No lot is late.' : P1.tab === 'stuck' ? 'No lot is stuck.' : P1.stage ? 'No lot is waiting there.' : 'Nothing here.'}</td></tr>`}
    </tbody></table>${P1.tab !== 'done' && rows.length > P1.lim ? `<button type="button" class="lg-more" data-p1lim>Show all ${p1N(rows.length)} lots</button>` : ''}${P1.tab === 'done' && done.length > P1.lim ? `<button type="button" class="lg-more" data-p1lim>Show all ${p1N(done.length)} lots</button>` : ''}</div>
    ${P1.hist && R0(P1.hist) ? `<div class="p1-modal" data-p1modal><div class="p1-mcard" role="dialog" aria-label="Lot history">${p1History(R0(P1.hist))}</div></div>` : ''}`;
  pslFill(el);   // the printers' stock under each open line (orders/printer-stock-lines.js); does nothing while its switch is off
  const on = (sel, fn, ev2 = 'onclick') => el.querySelectorAll(sel).forEach(b => { b[ev2] = e => fn(b, e); });
  const R = gk => all.find(r => r.gk === gk), redraw = () => { P1.lim = 300; p1Draw(); };
  on('[data-p1st]', b => { P1.stage = P1.stage === b.dataset.p1st ? '' : b.dataset.p1st; if (P1.tab === 'done') P1.tab = ''; P1.inv = ''; redraw(); });
  on('[data-p1tab]', b => { P1.tab = b.dataset.p1tab; P1.inv = ''; P1.hist = ''; redraw(); });
  on('[data-p1fl]', b => { P1[b.dataset.p1fl] = b.value; P1.inv = ''; redraw(); }, 'onchange');
  on('[data-p1row]', (b, e) => { if (e.target.closest('button, a, select, input')) return; P1.inv = P1.inv === b.dataset.p1row ? '' : b.dataset.p1row; p1Draw(); });
  on('[data-p1hist]', (b, e) => { e.preventDefault(); const gk = b.dataset.p1hist, o = b.dataset.p1ho || '';
    if (P1.hist === gk && P1.histOrd === o) { P1.hist = ''; } else { P1.hist = gk; P1.histOrd = o; }
    p1Draw(); });
  /* the card closes with ×, a click outside it, or Esc */
  on('[data-p1modal]', (b, e) => { if (e.target === b) { P1.hist = ''; p1Draw(); } });
  if (!P1.escOn) { P1.escOn = true; document.addEventListener('keydown', e => { if (e.key === 'Escape' && P1.hist && P1.shown) { P1.hist = ''; p1Draw(); } }); }
  on('[data-p1plan]', b => { const r = R(b.dataset.p1plan); if (!r) return; const i = b.dataset.p1line;
    const xs = p1ToPlan(i === '' ? r.lines : [r.lines[+i]]); if (xs.length) p1Do('PLAN', xs); });
  /* THE SHEET FOLLOWS THE SEARCH (4 Dec, Ravi: "yaha me jo select karu only bahi data download ho"): the button used to
   * download every line waiting for a plan, ignoring the search box and the channel/printer/karigar/due filters above
   * it — `rows` is that same filtered list (before the 300-row page limit), so the sheet always matches what the screen
   * is showing right now. Typing nothing still downloads everything, as before. */
  on('[data-p1xlout]', () => { try { flowPpcXlOut(rows.reduce((xs, r) => xs.concat(p1ToPlan(r.lines)), []), 'ppc-plan'); } catch (e) { const m = $('p1XlMsg'); if (m) { m.className = 'err'; m.textContent = 'Could not make the sheet: ' + (e.message || e); } } });
  on('[data-p1xlin]', () => { if ($('p1XlFile')) $('p1XlFile').click(); });
  if ($('p1XlFile')) $('p1XlFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) flowPpcXlIn(f, 'p1XlMsg'); };
  on('[data-p1xlnext]', () => p1XlOpenNext());
  /* the history's own controls */
  on('[data-p1hord]', b => { P1.histOrd = b.value; p1Draw(); }, 'onchange');
  on('[data-p1cancel]', b => flowCancelOpen(b.dataset.p1cancel, String(b.dataset.keys || '').split(',').filter(Boolean), () => { P1.hist = ''; p1Draw(); }));
  on('[data-p1hdl]', () => { const r = R(P1.hist); if (r) p1HistoryDownload(r); });
  on('[data-p1close]', () => { P1.hist = ''; p1Draw(); });
  on('[data-p1view]', b => { P1.view = b.dataset.p1view; P1.lim = 300; p1Draw(); window.scrollTo(0, 0); });
  on('[data-p1lim]', () => { P1.lim += 700; p1Draw(); });
  on('[data-p1r]', (b, e) => { e.preventDefault(); p1Load(true); });
  const qi = el.querySelector('#p1Q'); if (qi) qi.oninput = () => { P1.q = qi.value; clearTimeout(P1.qt); P1.qt = setTimeout(() => { P1.lim = 300; p1Draw(); const n = $('p1Q'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 250); };
}

/* ---------- A LOT'S HISTORY (Ravi, 2 Nov: "what about the history function", after the SHP board's order flow) ----------
 * Under the lot: its parts, a strip of where it has been (✓ with the date), where it is now (pieces, days) and what is
 * ahead; then every step on record for its order lines, newest first, day by day — the step, the order, the pieces, the
 * printer / karigar, the voucher, who entered it — and what has gone through each stage in all. Read from the same
 * movements as the PPC ledger: nothing new is kept, except what a re-plan changed (flow-ppc.js, plan.changes). */
function p1HistEvents(r) {
  const keys = new Set(r.lines.map(x => x.s.key)), o = P1.hist === r.gk ? P1.histOrd : '';
  return p1Events().filter(e => keys.has(flowKey(e.orderNo, e.sku)) && (!o || e.orderNo === obUC(o)));
}
/* WHICH PIECE IS WHERE, AND WHEN EACH STEP HAPPENED (Ravi, 25 Nov, of the step cards: "its not even understandable make it
 * like I can actually know which peice is where and also how manuy peices passed which stage and when"). Two parts, then
 * the entries:
 *  1. WHERE THE PIECES ARE NOW: every ordered piece in one place, from the same per-line figures as the WIP report
 *     (p1WipLine): in Finished Goods, passed QC, in QC, with a karigar, cut in store, to cut, at embroidery, at the printer,
 *     at the RFD store, not started. A bar and a list that add up to the order; what no register places is said as "not
 *     traced", never left out.
 *  2. WHAT PASSED EACH STEP, AND WHEN: the entries of each step added up, with the day of each (12 Nov · 1, 18 Nov · 3), set
 *     against the order; past the order in red. Read from the same movements as the ledger; nothing new is kept.
 * A lot with no number says "No lot" unless something of it still waits for a plan (24 Nov). */
const P1_HPLACES = [['done', 'In Finished Goods', 'fg'], ['rdy', 'Passed QC, for Finished Goods to accept', 'fg'], ['qc', 'In QC', 'qc'], ['alt', 'In alteration, spotting or touching', 'qc'],
  ['ship', 'Made, to hand to shipping', 'fg'], ['kar', 'With karigar', 'mk'],
  ['raw', 'Cut, in store, to give a karigar', 'mk'], ['cut', 'To cut', 'mk'], ['emb', 'At embroidery', 'pr'], ['prn', 'At printer', 'pr'],
  ['grg', 'At RFD store, not sent to the printer yet', 'st'], ['todo', 'Not started', 'no']];
/** Each place's key in p1HoldDays: who has the pieces there, and since how many days. */
const P1_HPLACE_D = { rdy: 'rdy', ship: 'ship', alt: 'alt', qc: 'qc', kar: 'kar', raw: 'iss', cut: 'cut', emb: 'prn', prn: 'prn', grg: 'rfd' };
/** Where the pieces of some order lines are: one row per place that holds any, and the rest of the order as cloth at the
 *  printer (metres are not pieces yet) or "not traced". `over`: pieces the registers place beyond the order. */
function p1HistPlaces(wl, ordered, D) {
  const tot = p1WipTotal(wl), rows = P1_HPLACES.filter(([f]) => tot[f] > 0).map(([f, label, tone]) => { const d = (D || {})[P1_HPLACE_D[f]] || {};
    return { f, label, tone, pcs: tot[f], who: d.who || [], days: d.days == null ? null : d.days }; });
  const placed = rows.reduce((t, x) => t + x.pcs, 0), rest = ordered - placed, d = (D || {}).prn || {};
  if (rest > 0) rows.push(tot.m > 0 ? { f: 'm', label: `At printer, as cloth (${p1N(tot.m)} m)`, tone: 'pr', pcs: rest, who: d.who || [], days: d.days == null ? null : d.days }
    : { f: 'none', label: 'Not traced: no register says where', tone: 'no', pcs: rest, who: [], days: null });
  return { rows, over: Math.max(0, -rest) };
}
/** The steps the movements record, in the order the work goes, each with the stage it belongs to (p1SumStages). */
const P1_HPASS = [['RFD', 'Cloth sent to printer', 'rfd'], ['HELD', 'Printer told to use fabric it holds', ''], ['PRN', 'Printed, back from printer', 'prn'], ['CUT', 'Cut', 'cut'], ['ISS', 'Given to karigar', 'iss'],
  ['REC', 'Back from karigar', 'kar'], ['KREJ', 'Rejected at karigar', ''], ['QC', 'Passed QC', 'qc'], ['REJ', 'Rejected at QC', ''], ['FG', 'Into Finished Goods', 'rdy'], ['SHIP', 'Handed to shipping', '']];
/** What passed each step: its pieces (or metres of cloth) and the days they passed on, oldest first. A step on the lot's
 *  way with no entry yet is listed as "none yet"; a step off its way only when something is on record. */
function p1HistPassed(ev, S, noCut) {
  return P1_HPASS.map(([k, label, col]) => { const es = ev.filter(e => e.k === k), unit = es.length && es.every(e => e.unit === 'm') ? 'm' : 'pcs';
    const days = []; es.forEach(e => { const last = days[days.length - 1]; if (last && last.day === e.day) last.n += e.pcs; else days.push({ day: e.day, n: e.pcs }); });
    /* a lot printed on the item itself, or sent straight to Job Work, is never cut: it says so, not "Cut: none yet" (fix 10) */
    const skipped = k === 'CUT' && !!noCut && !es.length;
    return { k, label, unit, n: es.reduce((t, e) => t + e.pcs, 0), days, none: skipped ? 'No cutting needed' : 'none yet',
      show: es.length > 0 || skipped || (!!col && !!S[col] && !S[col].na) }; }).filter(x => x.show);
}
/** What an entry says beyond its step: the generic words of the register dropped, the voucher once. */
const P1_HPLAIN = new Set(['Finished Goods', 'Job Work · issue', 'Job Work · receipt', 'Cutting Data', 'QC check', 'Press', 'Order book']);
function p1HistNote(e) {
  const vr = String(e.vr || ''), txt = String(e.ref || '').replace(vr, '').replace(/[\s·]+$/, '').trim();
  return [P1_HPLAIN.has(txt) ? '' : esc(txt), vr && !(e.k === 'PLAN' || e.k === 'REPLAN') ? `<span class="hvr">${esc(vr)}</span>` : ''].filter(Boolean).join(' ');
}
/** The card's line under the bar for scrapped pieces (Ravi, 27 Nov). Not a place: the bar still adds up to the order. */
function p1HistScrap(wl) {
  const t = p1WipTotal(wl);
  if (!t.rej) return '';
  const again = [t.redoCut ? p1N(t.redoCut) + ' to cut again' : '', t.redoIss ? p1N(t.redoIss) + ' to issue again' : ''].filter(Boolean).join(' · ');
  return `<div class="hwarn"><b>${p1N(t.rej)}</b> rejected (scrapped) — ${again || 'all replaced'}${t.reprint ? ` · needs <b>${p1N(t.reprint)}</b> more printed` : ''}</div>`;
}
/** The Cancel order button of the lot history (right flppccancel): one order at a time, and only while its lines are still To plan.
 *  Returns '' for those without the right; a greyed button says what is missing, so nobody wonders why it does not work. */
function p1CancelBtn(r, order) {
  if (!flowCanCancel()) return '';
  const all = [...r.orders], o = order || (all.length === 1 ? all[0] : ''), mine = (r.lines || []).filter(x => obUC(x.r.orderNo) === obUC(o));
  const why = !o ? 'Pick one order in the Order box first' : mine.some(x => x.s.bucket !== 'ppc') ? 'Only an order still To plan can be cancelled here — undo its plan in PPC first' : '';
  return `<button type="button" class="ghost" data-p1cancel="${esc(o)}" data-keys="${esc(mine.map(x => x.s.key).join(','))}"${why ? ` disabled title="${esc(why)}"` : ' title="Send this order back to where it came from, marked cancelled; whoever made it is told"'}>Cancel order</button>`;
}
function p1History(r) {
  const ev = p1HistEvents(r), ords = [...r.orders], o = P1.hist === r.gk ? obUC(P1.histOrd) : '';
  const idx = (r.lines || []).map((x, i) => i).filter(i => !o || obUC(r.lines[i].r.orderNo) === o);
  const ln = idx.map(i => (r.ln || [])[i]).filter(Boolean), wl = idx.map(i => (r.wl || [])[i]).filter(Boolean);
  const ordered = idx.reduce((t, i) => t + (+r.lines[i].r.qty || 0), 0), keys = new Set(idx.map(i => r.lines[i].s.key));
  const D = p1HoldDays((r.holds || []).filter(h => keys.has(flowKey(h.orderNo, h.sku)))), S = ln.length ? p1SumStages(ln.map(l => l.st)) : {};
  /* 1. where the pieces are now */
  const pl = p1HistPlaces(wl, ordered, D), pct = n => ordered > 0 ? Math.max(0, Math.min(100, n / ordered * 100)) : 0;
  const since = x => x.days == null ? '' : `<span class="hp-d${x.days > P1_STUCK && x.f !== 'done' ? ' late' : ''}">${x.days} day${x.days === 1 ? '' : 's'}</span>`;
  const who = x => x.who.length ? `<span class="hp-w">${x.f === 'grg' ? 'for ' : ''}${esc(x.who.join(', '))}</span>` : '';
  const where = `<div class="hbar">${pl.rows.map(x => `<span class="hb ${x.tone}" style="width:${pct(x.pcs).toFixed(2)}%" title="${esc(x.label)}: ${p1N(x.pcs)} pcs"></span>`).join('')}</div>
    ${p1HistScrap(wl)}
    <div class="hplaces">${pl.rows.map(x => `<div class="hp"><i class="hdot ${x.tone}"></i><b>${p1N(x.pcs)}</b><span class="hp-l">${esc(x.label)}</span>${who(x)}${since(x)}</div>`).join('') || '<div class="muted">Nothing is ordered on this line.</div>'}</div>
    ${pl.over ? `<div class="hwarn">The registers place <b>${p1N(pl.over)}</b> more pieces than the ${p1N(ordered)} ordered.</div>` : ''}`;
  /* 2. what passed each step, and when */
  const noCut = idx.length > 0 && idx.every(i => r.lines[i].s.cutReq === false && !['ppc', 'back'].includes(r.lines[i].s.bucket));
  const passed = p1HistPassed(ev, S, noCut).map(x => { const big = x.unit === 'pcs' && ordered > 0 && x.n > ordered;
    return `<tr><td><b>${esc(x.label)}</b></td><td class="num"><b${big ? ' class="late"' : ''}>${x.n ? p1N(x.n) + (x.unit === 'm' ? ' m' : '') : '—'}</b></td>`
      + `<td>${x.unit === 'pcs' ? `<span class="hpb"><i style="width:${pct(x.n).toFixed(2)}%"></i></span><span class="muted">${big ? `<span class="late">more than the ${p1N(ordered)} ordered</span>` : `of ${p1N(ordered)}`}</span>` : '<span class="muted">cloth, in metres</span>'}</td>`
      + `<td class="hdays">${x.days.map(d => `<span class="hday">${d.day ? p1Day(d.day) : 'no date'} · <b>${p1N(d.n)}${x.unit === 'm' ? ' m' : ''}</b></span>`).join('') || `<span class="muted">${x.none}</span>`}</td></tr>`; }).join('');
  /* 3. the entries: newest first, a day at a time */
  let prev = '', body = '';
  const many = ords.length > 1 && !o, cols = many ? 7 : 6;
  for (let i = ev.length - 1; i >= 0; i--) { const e = ev[i];
    if (e.day !== prev) { body += `<tr class="hd"><td colspan="${cols}">${e.day ? p1Day(e.day) : 'no date'}</td></tr>`; prev = e.day; }
    body += `<tr><td class="muted">${e.t ? new Date(e.ms).toTimeString().slice(0, 5) : ''}</td><td>${p1Mv(e)}</td><td class="num"><b>${e.k === 'REPLAN' ? '' : p1N(e.pcs) + (e.unit === 'm' ? ' m' : '')}</b></td>`
      + `<td>${esc(e.party || '')}</td>${many ? `<td class="muted">${esc(e.orderNo)}</td>` : ''}<td class="muted">${esc(e.by || '')}</td><td class="hnote">${p1HistNote(e)}</td></tr>`; }
  const lotTag = r.lot ? esc(p1LotTxt(r.lot)) : r.notPlanned ? 'To plan' : 'No lot', parts = p1LotParts(r.lot, r.lines);
  return `<div class="p1-hist"><div class="hh"><b class="p1-lotno${r.lot ? '' : r.notPlanned ? ' new' : ' none'}" title="${r.lot ? 'Production lot' : r.notPlanned ? 'Waiting for a plan' : 'Made without a PPC plan, or planned before lot numbers began'}">${lotTag}</b>
      <div class="hh-t"><b>${esc(r.sku)}</b><span>${esc(r.what)}</span><span class="muted">${p1N(r.ordered)} pcs ordered · ${ords.length} order${ords.length > 1 ? 's' : ''}${r.lot ? ` · planned ${p1Day(r.lot.day)}${r.lot.by ? ' by ' + esc(r.lot.by) : ''}` : ''}</span></div>
      <span class="hh-r">${ords.length > 1 ? `<label class="muted">Order <select data-p1hord><option value="">All orders</option>${ords.map(x => `<option${x === P1.histOrd ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select></label>` : ''}${p1CancelBtn(r, o)}<button type="button" class="ghost" data-p1hdl>Download</button><button type="button" class="ghost hx" data-p1close aria-label="Close">×</button></span></div>
    ${parts.length ? `<div class="p1-parts">${parts.map(x => `<span><i>${esc(x[0])}</i>${esc(x[1])}</span>`).join('')}</div>` : ''}
    <div class="hsec">Where the ${p1N(ordered)} pieces are now</div>
    ${where}
    <div class="hsec">What passed each step, and when</div>
    <div class="ff-grid hpass"><table class="xl"><thead><tr><th>Step</th><th class="num">Pieces</th><th>Against the order</th><th>When</th></tr></thead><tbody>${passed || '<tr><td colspan="4" class="empty">Nothing has passed a step yet.</td></tr>'}</tbody></table></div>
    <div class="hsec">Every entry on record <span class="muted">· ${p1N(ev.length)}, newest first</span></div>
    <div class="ff-grid hgrid"><table class="xl"><thead><tr><th>Time</th><th>What happened</th><th class="num">Pcs</th><th>With / from</th>${many ? '<th>Order</th>' : ''}<th>Entered by</th><th>Details</th></tr></thead><tbody>${body || `<tr><td colspan="${cols}" class="empty">Nothing on record yet.</td></tr>`}</tbody></table></div></div>`;
}
function p1HistoryDownload(r) {
  const ev = p1HistEvents(r).slice().reverse();
  const rows = ev.map(e => [e.day, e.t ? new Date(e.ms).toTimeString().slice(0, 5) : '', (P1_MV[e.k] || [e.k])[0], e.orderNo, e.sku, e.k === 'REPLAN' ? '' : e.unit === 'm' ? '' : e.pcs, e.unit === 'm' ? e.pcs : '', e.party, e.vr, e.by, e.ref]);
  const a = document.createElement('a'), name = 'Lot ' + (r.lot ? r.lot.id : r.sku) + ' history ' + p1Local() + '.xlsx';
  a.href = URL.createObjectURL(new Blob([p1Xlsx([{ name: 'History', head: ['Date', 'Time', 'Step', 'Order no', 'SKU', 'Pcs', 'Metres', 'Party', 'Voucher', 'Entered by', 'Note'], rows }])], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/* ---------- WHERE A LOT IS — Ravi's WIP sheet (WIP.xlsx, 28 Oct): the order, what is done, the balance, then every place
 * the pieces are, the total in process and what is not started yet; one row per order line of the lot. ---------- */
const P1_WCOLS = [['grg', 'Greige / to print'], ['prn', 'At printer'], ['emb', 'Embroidery'], ['cut', 'To cut'], ['raw', 'Cut, in store'], ['kar', 'With karigar'], ['qc', 'QC'], ['alt', 'In alteration'], ['rdy', 'Ready'], ['ship', 'To shipping']];
const P1_WOF = { 'RFD store': 'grg', Embroidery: 'emb', Cutting: 'cut', 'Cut, in store': 'raw', 'With karigar': 'kar', QC: 'qc', 'In alteration': 'alt', 'Finished Goods to accept': 'rdy', 'To hand to shipping': 'ship' };
function p1WipLine(x, wipOf) {
  const r = x.r, s = x.s, q = +r.qty || 0, o = obUC(r.orderNo), k = obUC(r.sku);
  const w = { orderNo: o, sku: k, q, done: Math.min(q, s.bucket === 'done' ? q : (+s.india || 0)), m: 0, who: [], planned: !(s.bucket === 'ppc' || s.bucket === 'back') };
  P1_WCOLS.forEach(c => { w[c[0]] = 0; });
  /* scrapped on the line, those still owed a new piece (cut again, or issued again where nothing is cut), and those of them
   * waiting for printed cloth */
  w.rej = s.recounted ? s.rej.scrap : 0;
  const redo = s.recounted ? flowScrapRedo(r, s) : 0;
  w.redoCut = s.cutReq ? redo : 0; w.redoIss = redo - w.redoCut; w.reprint = s.needReprint || 0;
  (wipOf.get(o + '|' + k) || []).forEach(h => {
    if (h.stage === 'Printer') { if (h.ref === 'print order to give') w.grg += h.pcs; else { if (h.unit === 'm') w.m += h.pcs; else w.prn += h.pcs; w.who.push(h.who); } return; }
    const c = P1_WOF[h.stage]; if (c) w[c] += h.pcs; if (h.stage === 'With karigar') w.who.push(h.who); });
  w.bal = Math.max(0, q - w.done);
  w.inp = w.prn + w.emb + w.cut + w.raw + w.kar + w.qc + w.alt + w.rdy + w.ship;   // pieces only: cloth at the printer in metres is not pieces yet
  w.todo = !w.planned ? w.bal : w.m > 0 ? 0 : Math.max(0, w.bal - w.inp - w.grg);
  return w;
}
const P1_WSUM = ['q', 'done', 'bal', 'grg', 'prn', 'm', 'emb', 'cut', 'raw', 'kar', 'qc', 'alt', 'rdy', 'ship', 'inp', 'todo', 'rej', 'redoCut', 'redoIss', 'reprint'];
/* THE REJECTED COLUMN (Ravi, 27 Nov): pieces scrapped, beside the places and never added into In process. It is there only
 * when some line shown has scrapped pieces. */
const p1HasRej = ws => ws.some(w => w.rej > 0);
const p1RejCol = (show, value) => (show ? [value] : []);
const p1WipTotal = ws => { const t = { who: [] }; P1_WSUM.forEach(f => { t[f] = ws.reduce((a, w) => a + (w[f] || 0), 0); }); ws.forEach(w => t.who.push(...w.who)); t.who = [...new Set(t.who)]; return t; };
/** The WIP table — the lines of one lot, or one row per lot (the report). */
function p1WipTable(rows, opts) {
  const O = opts || {}, z = v => v ? p1N(v) : '<span class="muted">·</span>', tot = p1WipTotal(rows.map(r => r.w)), rej = p1HasRej(rows.map(r => r.w));
  const prnTxt = w => w.prn || w.m ? [w.prn ? p1N(w.prn) : '', w.m ? p1N(w.m) + ' m' : ''].filter(Boolean).join(' + ') : '<span class="muted">·</span>';
  const cells = w => `<td class="num">${p1N(w.q)}</td><td class="num">${z(w.done)}</td><td class="num"><b>${p1N(w.bal)}</b></td>`
    + `<td class="num">${z(w.grg)}</td><td class="num">${prnTxt(w)}</td>` + ['emb', 'cut', 'raw', 'kar', 'qc', 'alt', 'rdy', 'ship'].map(f => `<td class="num">${z(w[f])}</td>`).join('')
    + `<td class="num"><b>${z(w.inp)}</b></td><td class="num"${w.todo ? ' style="color:var(--bad);font-weight:700"' : ''}>${z(w.todo)}</td>`
    + p1RejCol(rej, `<td class="num">${z(w.rej)}</td>`).join('');
  const head = O.lead.map(h => `<th${h[1] ? ' style="text-align:left"' : ''}>${h[0]}</th>`).join('');
  return `<div class="ff-grid p1-wip" style="max-height:${O.max || 'none'}"><table class="xl"><thead><tr>${head}<th>Ordered</th><th>Done</th><th>Balance</th>${P1_WCOLS.map(c => `<th>${c[1]}</th>`).join('')}<th>In process</th><th>Not started</th>${p1RejCol(rej, '<th>Rejected</th>').join('')}</tr></thead><tbody>
    ${rows.map(r => `<tr${r.attr || ''}>${r.lead.map((c, i) => `<td${O.lead[i] && O.lead[i][1] ? ' style="text-align:left"' : ''}${i === 0 ? ' class="frz"' : ''}>${c}</td>`).join('')}${cells(r.w)}</tr>`).join('') || `<tr><td colspan="${O.lead.length + (rej ? 16 : 15)}" class="empty">Nothing in production.</td></tr>`}
    ${rows.length > 1 ? `<tr class="p1-wtot"><td class="frz" style="text-align:left"><b>Total</b></td>${O.lead.slice(1).map(() => '<td></td>').join('')}${cells(tot)}</tr>` : ''}
    </tbody></table></div>`;
}
const p1AccCode = c => (typeof accCode === 'function' ? accCode(c) : String(c || '').toUpperCase());
/** The parts of a lot as planned — the cloth, the ruffle, extra fabric, embroidery, filling, who makes it, accessories. */
function p1LotParts(l, lines) {
  const p = l ? l.plan : null, parts = []; if (!p) return parts;
  const fab = p.fabric || {}; if (fab.name || +fab.metres) parts.push(['Body fabric', [fab.name, +fab.metres ? p1N(fab.metres) + ' m' : '', p1Pr(p.printer) ? 'printer ' + p1Pr(p.printer) : ''].filter(Boolean).join(' · ')]);
  if (p.rufflePrinter) parts.push(['Ruffle', 'printer ' + p1Pr(p.rufflePrinter)]);
  (p.extra || []).forEach(x => { if (x && (x.name || x.fabric)) parts.push([x.part || 'Extra fabric', [x.name || x.fabric, +x.metres ? p1N(x.metres) + ' m' : ''].filter(Boolean).join(' · ')]); });
  if (p.emb && p1Pr(p.emb)) parts.push(['Embroidery', p1Pr(p.emb)]);
  if (p.quilt && p1Pr(p.quilt)) parts.push(['Filling', [p1Pr(p.quilt), p.quilt.filler, p.quilt.kg ? p.quilt.kg + ' kg a piece' : ''].filter(Boolean).join(' · ')]);
  if (p.outVendor && p1Pr(p.outVendor)) parts.push(['Made by', p1Pr(p.outVendor)]);
  const acc = {}; (lines || []).forEach(x => { const res = (FLOW.res || {})[x.s.key]; Object.entries((res && res.items) || {}).forEach(([c, n]) => { acc[c] = (acc[c] || 0) + (+n || 0); }); });
  const held = new Set(Object.keys(acc));
  (p.acc || []).forEach(a => { if (a && a.code && !held.has(p1AccCode(a.code))) parts.push(['Accessory', `${p1AccCode(a.code)} · ${p1N(a.qty)} a line · not reserved yet`]); });
  Object.entries(acc).forEach(([c, n]) => parts.push(['Accessory', `${c} · ${p1N(n)} reserved`]));
  return parts;
}
/** The lot opened on Production: what it is, its parts, the WIP table of its order lines, then the SKU's card. */
function p1LotDrop(r, ev) {
  const l = r.lot, p = l ? l.plan : null, rt = p ? (FLOW_ROUTES.find(x => x[0] === flowRouteOf(p)) || [])[2] || '' : '', parts = p1LotParts(l, r.lines);
  const rows = r.wl.map(w => ({ lead: [esc(w.orderNo), esc(w.who.join(', ') || '—')], w }));
  return `<div class="p1-lot"><div class="p1-lot-h"><b class="p1-lotno">${l ? esc(l.no) : 'To plan'}</b>
      <span>${l ? `${esc(l.mon)} ${esc(l.month.slice(0, 4))} · starts at <b>${esc(P1_LOT_FROM[l.end] || '')}</b>${rt ? ' (' + esc(rt) + ')' : ''} · planned ${p1Day(l.day)}${l.by ? ' by ' + esc(l.by) : ''}` : 'not planned yet — it gets its lot number when it is planned'}</span>
      <span class="muted">${esc(r.sku)} · ${esc(r.what)}</span><button type="button" class="ghost" data-p1close style="margin-left:auto">Close</button></div>
    ${parts.length ? `<div class="p1-parts">${parts.map(x => `<span><i>${esc(x[0])}</i>${esc(x[1])}</span>`).join('')}</div>` : ''}
    ${p1WipTable(rows, { lead: [['Order', 1], ['Printer / karigar', 1]] })}
    <details class="p1-journey"><summary>Journey of ${esc(r.sku)} and its next steps</summary>${p1SkuCard(r.sku, ev)}</details></div>`;
}

/* ---------- THE WIP REPORT (Ravi, 28 Oct: "add the reports page which can generate this file and generate a page") ----------
 * The same figures as Production, one row per lot, on the page; "Download WIP (Excel)" writes his WIP.xlsx shape — WIP by
 * lot, WIP by order line, by SKU, the ledger of the period (his Sheet3 columns) and what is not started yet; "Open as a page"
 * opens it as a plain page to print or save. */
const P1_WXL = ['Ordered', 'Done', 'Balance', 'Greige / to print', 'At printer (pcs)', 'At printer (m)', 'Embroidery', 'To cut', 'Cut, in store', 'With karigar', 'QC', 'In alteration', 'Ready', 'To shipping', 'In process', 'Not started'];
const p1WxlVals = w => [w.q, w.done, w.bal, w.grg, w.prn, w.m, w.emb, w.cut, w.raw, w.kar, w.qc, w.alt, w.rdy, w.ship, w.inp, w.todo].map(v => Math.round((+v || 0) * 100) / 100);
const P1_LXL = ['Date', 'Vr no', 'Type', 'Process', 'Particulars', 'Lot no', 'SKU', 'Item', 'Family', 'Pattern', 'Pcs', 'Metres', 'Order no', 'Order date', 'Ref no', 'Entered by'];
const p1LedgerVals = e => [e.day, e.vr, P1_MV[e.k] ? P1_MV[e.k][0] : e.k, P1_PROC[e.k] || '', e.party, e.lot ? e.lotMon + ' ' + e.lot : '', e.sku, e.item, e.fam, e.pat, e.unit === 'm' ? '' : e.pcs, e.unit === 'm' ? e.pcs : '', e.orderNo, e.odate, e.ref, e.by];
/** Everything the WIP report shows, worked out once: the lots, their lines, the SKUs, the ledger of the period. */
function p1WipData() {
  const lots = p1Inv(), [from, to] = p1RangeDates(), today = p1Local();
  const lotRow = r => ({ r, w: p1WipTotal(r.wl) });
  const rows = lots.map(lotRow), lines = [];
  lots.forEach(r => r.wl.forEach(w => { const x = r.lines.find(y => obUC(y.r.orderNo) === w.orderNo); lines.push({ r, w, odate: x ? (p1Iso(x.r.orderDate) || x.r.openIso || String(x.r.orderDate || '')) : '' }); }));
  const sku = new Map(); lines.forEach(({ r, w }) => { const e = sku.get(w.sku) || sku.set(w.sku, { sku: w.sku, item: r.art, ws: [] }).get(w.sku); e.ws.push(w); });
  const skus = [...sku.values()].map(e => Object.assign(e, { w: p1WipTotal(e.ws) })).sort((a, b) => b.w.todo - a.w.todo || b.w.bal - a.w.bal);
  const ev = p1Events().filter(e => (!from || e.day >= from) && (!to || e.day <= to)).slice().reverse();
  return { rows, lines, skus, ev, from, to, today };
}
/** A .xlsx of several sheets, each a heading row and its rows, the heading frozen — written here (soZip stores the files). */
function p1Xlsx(sheets) {
  const cell = (v, ref, head) => {
    if (typeof v === 'number' && isFinite(v)) return `<c r="${ref}"${head ? ' s="1"' : ''}><v>${v}</v></c>`;
    const t = String(v == null ? '' : v); if (t === '') return '';
    return `<c r="${ref}" t="inlineStr"${head ? ' s="1"' : ''}><is><t xml:space="preserve">${soXml(t)}</t></is></c>`; };
  const ws = sh => {
    const all = [sh.head].concat(sh.rows), wid = sh.head.map((h, i) => Math.min(48, Math.max(8, ...all.slice(0, 400).map(r => String(r[i] == null ? '' : r[i]).length + 2))));
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
      + `<cols>${wid.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>`
      + all.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => cell(v, soColName(ci) + (ri + 1), ri === 0)).join('')}</row>`).join('')
      + `</sheetData><autoFilter ref="A1:${soColName(sh.head.length - 1)}${Math.max(1, all.length)}"/></worksheet>`; };
  const nm = s => soXml(String(s).replace(/[\\\/?*\[\]:]/g, ' ').slice(0, 31));
  const files = [['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
      + sheets.map((s, i) => `<sheet name="${nm(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets>'
      + `<definedNames>${sheets.map((s, i) => `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${nm(s.name)}'!$A$1:$${soColName(s.head.length - 1)}$${s.rows.length + 1}</definedName>`).join('')}</definedNames></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
      + `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
      + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEDF0E7"/><bgColor indexed="64"/></patternFill></fill></fills>'
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>']];
  sheets.forEach((s, i) => files.push([`xl/worksheets/sheet${i + 1}.xml`, ws(s)]));
  return soZip(files);
}
function p1WipSheets(D) {
  const lotTxt = r => r.lot ? r.lot.mon + ' ' + r.lot.no : 'To plan';
  const rej = p1HasRej(D.lines.map(l => l.w)), figures = P1_WXL.concat(p1RejCol(rej, 'Rejected')), vals = w => p1WxlVals(w).concat(p1RejCol(rej, w.rej || 0));
  return [
    { name: 'WIP', head: ['Lot no', 'Lot', 'Starts at', 'SKU', 'Item', 'Family', 'Orders'].concat(figures, ['Printer / karigar', 'Due']),
      rows: D.rows.map(({ r, w }) => [lotTxt(r), r.lot ? r.lot.id : '', r.lot ? P1_LOT_FROM[r.lot.end] || '' : '', r.sku, r.art, r.fam || '', [...r.orders].join(', ')].concat(vals(w), [w.who.join(', '), r.due || ''])) },
    { name: 'WIP by line', head: ['Lot no', 'SKU', 'Order no', 'Order date'].concat(figures, ['Printer / karigar']),
      rows: D.lines.map(({ r, w, odate }) => [lotTxt(r), w.sku, w.orderNo, odate].concat(vals(w), [w.who.join(', ')])) },
    { name: 'By SKU', head: ['SKU', 'Item'].concat(figures), rows: D.skus.map(e => [e.sku, e.item].concat(vals(e.w))) },
    { name: 'Ledger', head: P1_LXL, rows: D.ev.map(p1LedgerVals) },
    { name: 'Not started', head: ['SKU', 'Not started (pcs)'], rows: D.skus.filter(e => e.w.todo > 0).map(e => [e.sku, e.w.todo]) }];
}
function p1WipExcel() {
  const D = p1WipData(), a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([p1Xlsx(p1WipSheets(D))], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = `PPC WIP ${D.today}.xlsx`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}
/** The WIP report as a page of its own — every sheet a table, to read, print or save. */
function p1WipPage() {
  const D = p1WipData(), sh = p1WipSheets(D), h = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const per = D.from || D.to ? `${D.from ? p1Day(D.from) : 'the start'} – ${D.to ? p1Day(D.to) : 'today'}` : 'all time';
  const tbl = s => `<h2>${h(s.name)} <small>${p1N(s.rows.length)} rows${s.name === 'Ledger' ? ' · ' + h(per) : ''}</small></h2><div class="w"><table><thead><tr>${s.head.map(x => `<th>${h(x)}</th>`).join('')}</tr></thead><tbody>`
    + s.rows.map(r => `<tr>${r.map(v => `<td${typeof v === 'number' ? ' class="n"' : ''}>${typeof v === 'number' ? (v ? p1N(v) : '') : h(v)}</td>`).join('')}</tr>`).join('') + '</tbody></table></div>';
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>PPC WIP ${h(D.today)}</title><style>
    body{font:13px/1.45 system-ui,Segoe UI,Arial,sans-serif;color:#14181F;margin:24px}h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:26px 0 8px}h2 small{color:#5A6472;font-weight:400;font-size:12px}
    .w{overflow:auto;border:1px solid #E8EDF3;border-radius:8px}table{border-collapse:collapse;width:100%}th{background:#EDF0E7;text-align:left;font-weight:600;position:sticky;top:0}
    th,td{padding:5px 8px;border-bottom:1px solid #E8EDF3;white-space:nowrap}td.n{text-align:right;font-variant-numeric:tabular-nums}.top{display:flex;gap:10px;align-items:center}
    button{border:1px solid #CBD2DA;background:#fff;border-radius:8px;padding:6px 12px;cursor:pointer}@media print{.top button{display:none}.w{overflow:visible;border:0}th{position:static}}</style></head><body>
    <div class="top"><div><h1>PPC — work in progress</h1><div style="color:#5A6472">Ridhi Operations · made ${h(new Date().toLocaleString('en-IN'))} · ${p1N(D.rows.length)} lots in production</div></div><span style="flex:1"></span><button onclick="print()">Print</button></div>
    ${sh.map(tbl).join('')}</body></html>`;
  const u = URL.createObjectURL(new Blob([html], { type: 'text/html' })), w = window.open(u, '_blank');
  if (!w && typeof frToast === 'function') frToast('The browser blocked the new page — allow pop-ups for this site and press it again.', null, 6000);
  setTimeout(() => URL.revokeObjectURL(u), 60000);
}
/** The WIP card at the top of the Report view. */
function p1WipCard() {
  let D; try { D = p1WipData(); } catch (e) { return `<div class="card"><div class="empty" style="color:var(--bad)">Could not work out the WIP: ${esc(e.message || e)}</div></div>`; }
  const q = P1.q.trim().toUpperCase();
  const rows = D.rows.filter(({ r }) => !q || (r.sku + ' ' + (r.lot ? r.lot.no : '') + ' ' + [...r.orders].join(' ')).toUpperCase().includes(q))
    .map(({ r, w }) => ({ lead: [`<b class="p1-lotno sm${r.lot ? '' : ' new'}">${r.lot ? esc(p1LotTxt(r.lot)) : 'To plan'}</b>`, `<b>${esc(r.sku)}</b>`, esc(r.art), p1Ords([...r.orders])], w }));
  return `<div class="card" style="padding:0;overflow:hidden"><div class="rp-cap"><b>Work in progress — lot by lot</b><span class="muted"> · today, whatever the period; the ledger sheet of the file is the period</span>
      <span style="flex:1"></span><button type="button" class="ghost" data-p1wpage>Open as a page</button><button type="button" class="p1-go" data-p1wxl style="margin-left:6px">Download WIP (Excel)</button></div>
    ${p1WipTable(rows, { lead: [['Lot', 1], ['SKU', 1], ['Item', 1], ['Orders', 1]], max: '520px' })}</div>`;
}

/* ---------- PPC REPORT (Ravi, 26 Oct: "create a report page for ppc too where I can check what is the work I have given
 * and all") ----------
 * For a period: what was planned, sent out and came back — tiles for each step; the work given out by party (each printer,
 * each karigar, cutting) with what went, what came back and what is still out now, oldest first; who entered what; and the
 * day-by-day. Every figure is read from the same movements as the PPC ledger. Download gives the tables as a CSV file. */
const P1_RANGES = [['today', 'Today'], ['7', '7 days'], ['30', '30 days'], ['month', 'This month'], ['all', 'All'], ['custom', 'Pick dates']];
function p1RangeDates() {
  const iso = d => p1Local(d.getTime()), now = new Date(), r = P1.rr || '7';
  if (r === 'today') return [iso(now), iso(now)];
  if (r === 'month') return [iso(new Date(now.getFullYear(), now.getMonth(), 1, 12)), iso(now)];
  if (r === 'all') return ['', ''];
  if (r === 'custom') return [P1.rf || '', P1.rt || ''];
  return [iso(new Date(Date.now() - (+r - 1) * 864e5)), iso(now)];
}
/** The report's figures for the period: tiles, parties, people, days. */
function p1Report() {
  const [from, to] = p1RangeDates(), ev = p1Events().filter(e => (!from || e.day >= from) && (!to || e.day <= to));
  const pcs = k => ev.filter(e => e.k === k && e.unit !== 'm').reduce((t, e) => t + e.pcs, 0);
  /* THE PRINTERS from the challans themselves (p1PrinterWork, 25 Nov): given and back in the days, still with them now and what they
   * sent that is not received yet — the Fabric tiles add up the same figures, so tiles and rows agree. */
  const pw = p1PrinterWork(from, to), sumP = f => pw.parties.reduce((t, p) => t + p[f], 0);
  const tiles = [['IN', 'Orders in', pcs('IN')], ['PLAN', 'Planned', pcs('PLAN')], ['RFD', 'Fabric to printers', sumP('given'), sumP('gm')], ['PRN', 'Printed back', sumP('back'), sumP('bm')],
    ['CUT', 'Cut', pcs('CUT')], ['ISS', 'Given to karigars', pcs('ISS')], ['REC', 'Back from karigars', pcs('REC')], ['QC', 'QC passed', pcs('QC')], ['REJ', 'QC rejected', pcs('REJ')],
    ['FG', 'Into Finished Goods', pcs('FG')], ['SHIP', 'Handed to shipping', pcs('SHIP')], ['FBA', 'Dispatched to FBA', pcs('FBA')]];
  /* the parties: printers (fabric out → back), karigars (issued → received). No Cutting row (Ravi, 25 Nov: "Remove Cutting row") —
   * cutting is our own department, not work given out. */
  const parties = new Map(), P = (kind, name) => { const k = kind + '|' + (name || '—');
    return parties.get(k) || parties.set(k, { kind, name: name || '—', given: 0, back: 0, gm: 0, bm: 0, transit: 0, tm: 0, unbooked: 0, um: 0, skus: new Set() }).get(k); };
  pw.parties.forEach(p => { if (p.given || p.gm || p.back || p.bm || p.transit || p.tm || p.unbooked || p.um) parties.set('Printer|' + p.name, p); });
  const karigar = p1KarigarNames();
  ev.forEach(e => {
    if (e.k === 'ISS') { const p = P('Karigar', karigar(e.party)); p.given += e.pcs; p.skus.add(e.sku); }
    else if (e.k === 'REC') { const p = P('Karigar', karigar(e.party)); p.back += e.pcs; }
  });
  /* still out now (whatever the days): the cloth the printers have not sent, and every Job Work issue not received or rejected —
   * a karigar's pieces count while they are with him, whether or not their order line is still open (25 Nov) */
  const out = new Map(), hold = (kind, w) => { const k = kind + '|' + (w.who || '—'), o = out.get(k) || out.set(k, { pcs: 0, m: 0, oldest: '', items: [] }).get(k);
    if (w.unit === 'm') o.m += w.pcs; else o.pcs += w.pcs; o.items.push(w); if (w.since && (!o.oldest || w.since < o.oldest)) o.oldest = w.since;
    if (!parties.has(k)) P(kind, w.who); };
  pw.holds.forEach(w => hold('Printer', w));
  (PT.base || []).forEach(b => { if (!b || b.frozen) return; const left = ptNum(b.issuePieces) - ptNum(b.receivedPieces) - ptNum(b.rejectionPieces);
    if (left > 0) hold('Karigar', { stage: 'With karigar', sku: obUC(b.sku), orderNo: obUC(b.orderNo), pcs: left, unit: 'pcs', who: karigar(b.empName) || '—', since: p1Iso(b.issueDate || b.addedAt), ref: 'issued by ' + p1Who(b.addedBy) }); });
  const rows = [...parties.values()].map(p => Object.assign(p, { out: out.get(p.kind + '|' + p.name) || { pcs: 0, m: 0, oldest: '', items: [] },
    unbookedItems: p.kind === 'Printer' ? pw.unbooked.filter(w => w.who === p.name) : [] }))
    .sort((a, b) => ['Printer', 'Karigar'].indexOf(a.kind) - ['Printer', 'Karigar'].indexOf(b.kind) || (b.out.pcs + b.out.m - a.out.pcs - a.out.m) || (b.given + b.gm - a.given - a.gm));
  /* who entered what */
  const people = new Map(), KS = ['PLAN', 'RFD', 'PRN', 'CUT', 'ISS', 'REC', 'QC', 'FG'];
  ev.forEach(e => { if (!e.by || !KS.includes(e.k)) return; const p = people.get(e.by) || people.set(e.by, { by: e.by, n: 0 }).get(e.by); p[e.k] = (p[e.k] || 0) + 1; p.n++; });
  /* day by day */
  const days = new Map(); ev.forEach(e => { if (!e.day || !['PLAN', 'CUT', 'ISS', 'REC', 'QC', 'FG'].includes(e.k) || e.unit === 'm') return; const d = days.get(e.day) || days.set(e.day, { day: e.day }).get(e.day); d[e.k] = (d[e.k] || 0) + e.pcs; });
  return { from, to, n: ev.length, tiles, rows, vendorRead: pw.vendorRead, people: [...people.values()].sort((a, b) => b.n - a.n), KS, days: [...days.values()].sort((a, b) => b.day.localeCompare(a.day)) };
}
/* ---------- THE LINES REPORT ON THE PAGE (Ravi, 25 Nov, with his ppc-report-2026-11-19-to-2026-11-25.xlsx: "I want the ppc report
 * page to be in this pattern and also I want it to be acurate in its report and also make it work in such a way its really
 * impressive and show really good way of data") ----------
 * On top of PPC → Report, for the lines PLANNED in the period (first plan save; "Report on" switches to came-in or still waiting):
 * the headline figures, a bar of where every piece is, when the open lines fall due week by week, each channel and category;
 * then the file's two sheets — Lines (his columns, the groups in his colours) and Summary by SKU. Every figure comes from
 * flowRepLines / flowRepDash (flow-report.js), the same as the Excel, which the Download button writes. The sections that were
 * here before stay below it. Figures only: nothing here writes. */
const P1_PLACE_TONE = { plan: '#A3ACB9', rfd: '#4A6A92', prn: '#7C5CD6', emb: '#B04A8F', prnStore: '#A78BDE', toCut: '#D98A1F', cutStore: '#E7B46A',
  kar: '#C8621B', recv: '#2E8A78', qc: '#5FB3A1', press: '#7FA35A', out: '#8C7B6B', done: '#3B7A2A' };
let P1_REPC = { key: null, out: null };
/** The report's lines for the chosen days, worked out again only when the registers, the days or the due dates change. */
function p1RepLines() {
  const [from, to] = p1RangeDates(), on = P1.ron || 'planned', so = typeof SOX !== 'undefined' ? SOX.rows : null;
  const key = p1SrcKey().concat([from, to, on, so, typeof PTG !== 'undefined' ? PTG.press : null]);
  if (P1_REPC.out && p1Same(P1_REPC.key, key)) return P1_REPC.out;
  const lines = flowRepLines({ from: from || '0000-00-00', to: to || '9999-12-31', on, kind: 'ppc', soDue: flowRepSoDue() });
  P1_REPC = { key, out: { lines, from, to, on } }; return P1_REPC.out;
}
const p1Pct = (n, of) => of > 0 ? Math.max(0, Math.min(100, n / of * 100)) : 0;
/** The headline figures. */
function p1RepKpis(D) {
  const pend = D.ordered - D.completed, k = (v, l, sub, tone) => `<div class="rk${tone ? ' ' + tone : ''}"><span>${esc(l)}</span><b>${v}</b><i>${sub}</i></div>`;
  return `<div class="rk-row">${k(p1N(D.ordered), 'Ordered', `${p1N(D.lines)} lines · ${p1N(D.orders)} orders · ${p1N(D.skus)} SKUs`)}
    ${k(p1N(D.completed), 'Completed', `<span class="rk-bar"><em style="width:${p1Pct(D.completed, D.ordered).toFixed(1)}%"></em></span>${p1Pct(D.completed, D.ordered).toFixed(0)}% in Finished Goods / handed over`, 'ok')}
    ${k(p1N(pend), 'Pending', 'pieces still in production', '')}
    ${k(p1N(D.late), 'Late lines', `${p1N(D.latePcs)} pcs past their due date`, D.late ? 'bad' : '')}
    ${k(p1N(D.plannedLate), 'Planned after due', 'lines whose ready date is after the due date', D.plannedLate ? 'warn' : '')}
    ${k(p1N(D.noDue), 'No due date', 'open lines with no date to keep', '')}</div>`;
}
/** Where every piece is: one bar for all of them, and a key that filters the lines to that process. */
function p1RepPipe(D) {
  if (!D.ordered) return '';
  return `<div class="card rp2"><div class="rp-cap"><b>Where all ${p1N(D.ordered)} pieces are now</b><span class="muted"> · click a place to see its lines</span></div>
    <div class="rp-pipe">${D.places.map(e => `<span style="width:${p1Pct(e.pcs, D.ordered).toFixed(2)}%;background:${P1_PLACE_TONE[e.k]}" title="${esc(e.label)}: ${p1N(e.pcs)} pcs"></span>`).join('')}</div>
    <div class="rp-keys">${D.places.map(e => `<button type="button" class="rp-key${P1.rproc === e.proc ? ' on' : ''}" data-p1rproc="${esc(e.proc)}"><i style="background:${P1_PLACE_TONE[e.k]}"></i><b>${p1N(e.pcs)}</b><span>${esc(e.label)}</span><small>${p1Pct(e.pcs, D.ordered).toFixed(0)}%</small></button>`).join('')}</div></div>`;
}
/** When the open lines fall due, week by week (late weeks red), and how each channel and category stands. */
function p1RepCharts(D, today) {
  const wk = D.weeks, top = Math.max(1, ...wk.map(w => w.pcs)), thisWeek = typeof flowRepWeekOf === 'function' ? flowRepWeekOf(today) : '';
  const due = `<div class="card rp2"><div class="rp-cap"><b>When the open lines are due</b><span class="muted"> · pending pieces by week</span></div>
    ${wk.length ? `<div class="rp-cols">${wk.map(w => `<div class="rp-col${w.late ? ' late' : ''}${w.week === thisWeek ? ' now' : ''}" title="${w.week ? 'Week of ' + p1Day(w.week) : 'No due date'}: ${p1N(w.lines)} line${w.lines === 1 ? '' : 's'}, ${p1N(w.pcs)} pcs">
      <small>${p1N(w.pcs)}</small><span style="height:${Math.max(3, p1Pct(w.pcs, top)).toFixed(1)}%"></span><b>${w.week ? p1Day(w.week) : 'no date'}</b><i>${p1N(w.lines)} line${w.lines === 1 ? '' : 's'}</i></div>`).join('')}</div>
      <div class="rp-legend"><span><i class="late"></i>past due</span><span><i></i>due ahead</span><span><i class="now"></i>this week</span></div>` : '<div class="empty">Every line is completed.</div>'}</div>`;
  const bars = (title, list) => { const big = Math.max(1, ...list.map(e => e.ordered)), shown = list.slice(0, 8);
    return `<div class="card rp2"><div class="rp-cap"><b>${esc(title)}</b><span class="muted"> · completed of ordered</span></div><div class="rp-hb">${shown.map(e => `<div class="rp-hrow" title="${esc(e.name)}: ${p1N(e.completed)} of ${p1N(e.ordered)} completed · ${p1N(e.lines)} lines · ${p1N(e.late)} late">
      <span class="nm">${esc(e.name)}</span><span class="tr"><span class="or" style="width:${p1Pct(e.ordered, big).toFixed(1)}%"><em style="width:${p1Pct(e.completed, e.ordered).toFixed(1)}%"></em></span></span>
      <span class="fg"><b>${p1N(e.ordered)}</b> · ${p1Pct(e.completed, e.ordered).toFixed(0)}%${e.late ? ` · <i>${p1N(e.late)} late</i>` : ''}</span></div>`).join('')}${list.length > 8 ? `<div class="muted sm">and ${p1N(list.length - 8)} more</div>` : ''}</div></div>`; };
  return `<div class="rp-three">${due}${bars('By channel', D.channels)}${bars('By category', D.categories)}</div>`;
}
/** The Lines sheet on the page: his columns under his coloured groups; late lines tinted; filtered by process, late, search. */
function p1RepTable(lines) {
  const cols = flowRepCols(lines), groups = []; cols.forEach(c =>{ const l = groups[groups.length - 1]; if (l && l[0] === c[0]) l[1]++; else groups.push([c[0], 1]); });
  const tone = n => FLOW_REP_GRP[n] || ['F1EFE8', '444441'], lim = P1.rlim || 200;
  const cell = (c, x) => { const v = c[2](x), k = c[3];
    if (k === 'date') return `<td class="dt">${v ? esc(p1Day(v)) : ''}</td>`;
    if (k === 'num' || k === 'qty') return `<td class="num">${+v > 0 ? `<b>${p1N(v)}</b>` : ''}</td>`;
    if (k === 'late') return `<td class="num">${typeof v === 'string' ? (v ? `<span class="rp-done">${esc(v)}</span>` : '') : +v > 0 ? `<b class="late">${p1N(v)} d</b>` : ''}</td>`;
    if (c[1] === 'Process') return `<td><span class="rp-proc" style="--c:${P1_PLACE_TONE[(FLOW_REP_PLACES.find(e => e[2] === v) || [])[0]] || '#A3ACB9'}">${esc(v)}</span></td>`;
    return `<td${k === 'sku' ? ' class="sku"' : ''}>${esc(v == null ? '' : v)}</td>`; };
  return `<div class="ff-grid rp-lines"><table class="xl"><thead><tr>${groups.map(([n, k]) => `<th colspan="${k}" class="grp" style="background:#${tone(n)[0]};color:#${tone(n)[1]}">${esc(n)}</th>`).join('')}</tr>
    <tr>${cols.map(c => `<th class="${['num', 'qty', 'late'].includes(c[3]) ? 'num' : ''}" style="background:#${tone(c[0])[0]};color:#${tone(c[0])[1]}">${esc(c[1])}</th>`).join('')}</tr>
    <tr class="tot">${cols.map((c, i) => i === 0 ? '<td><b>Total (shown lines)</b></td>' : c[3] === 'num' || c[3] === 'qty' ? `<td class="num"><b>${p1N(lines.reduce((t, x) => t + (+c[2](x) || 0), 0))}</b></td>` : '<td></td>').join('')}</tr></thead>
    <tbody>${lines.slice(0, lim).map(x => `<tr${x.late > 0 ? ' class="lt"' : ''}>${cols.map(c => cell(c, x)).join('')}</tr>`).join('') || `<tr><td colspan="${cols.length}" class="empty">No lines here.</td></tr>`}</tbody></table></div>
    ${lines.length > lim ? `<button type="button" class="lg-more" data-p1rlim>Show all ${p1N(lines.length)} lines</button>` : ''}`;
}
/** Summary by SKU, as his pivot: ordered, completed, pending, lines, late lines — the most pending first. */
function p1RepSummary(lines) {
  const sk = flowRepSkus(lines).sort((a, b) => b.pending - a.pending || a.sku.localeCompare(b.sku)), lim = P1.rslim || 60;
  const t = k => sk.reduce((s, e) => s + e[k], 0);
  return `<div class="card rp2" style="padding:0;overflow:hidden"><div class="rp-cap"><b>Summary by SKU</b><span class="muted"> · ${p1N(sk.length)} SKUs, the most pending first</span></div>
    <div class="ff-grid" style="max-height:520px"><table class="xl rp-sum"><thead><tr><th class="frz" style="text-align:left">SKU</th><th class="num">Ordered</th><th class="num">Completed</th><th>Done</th><th class="num">Pending</th><th class="num">Lines</th><th class="num">Late lines</th></tr></thead><tbody>
    ${sk.slice(0, lim).map(e => `<tr><td class="frz sku" style="text-align:left">${esc(e.sku)}</td><td class="num">${p1N(e.pcs)}</td><td class="num">${p1N(e.completed)}</td>
      <td><span class="rk-bar"><em style="width:${p1Pct(e.completed, e.pcs).toFixed(1)}%"></em></span> <small class="muted">${p1Pct(e.completed, e.pcs).toFixed(0)}%</small></td>
      <td class="num"><b>${p1N(e.pending)}</b></td><td class="num">${p1N(e.lines)}</td><td class="num">${e.late ? `<b class="late">${p1N(e.late)}</b>` : '<span class="muted">—</span>'}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No lines here.</td></tr>'}
    ${sk.length ? `<tr class="tot"><td class="frz" style="text-align:left"><b>Grand Total</b></td><td class="num"><b>${p1N(t('pcs'))}</b></td><td class="num"><b>${p1N(t('completed'))}</b></td><td></td><td class="num"><b>${p1N(t('pending'))}</b></td><td class="num"><b>${p1N(t('lines'))}</b></td><td class="num"><b>${p1N(t('late'))}</b></td></tr>` : ''}
    </tbody></table></div>${sk.length > lim ? `<button type="button" class="lg-more" data-p1rslim>Show all ${p1N(sk.length)} SKUs</button>` : ''}</div>`;
}
/** The whole new part: figures, bar, charts, then the two sheets for the lines picked by process / late / search. */
function p1RepPart() {
  let R; try { R = p1RepLines(); } catch (e) { return `<div class="card"><div class="empty" style="color:var(--bad)">Could not work out the report's lines: ${esc(e.message || e)}</div></div>`; }
  const today = p1Local(), D = flowRepDash(R.lines, today), q = P1.q.trim().toUpperCase();
  const shown = R.lines.filter(x => (!P1.rproc || x.process === P1.rproc) && (!P1.rlate || x.late > 0)
    && (!q || (x.orderNo + ' ' + x.sku + ' ' + x.category + ' ' + x.printedBy + ' ' + x.channel).toUpperCase().includes(q)));
  const procs = [...new Set(R.lines.map(x => x.process))].filter(Boolean), cnt = p => R.lines.filter(x => x.process === p).length;
  const on = (FLOW_REP_ON.find(o => o[0] === R.on) || FLOW_REP_ON[0])[1];
  return `<div class="rp-head2"><label class="muted">Report on <select data-p1ron>${FLOW_REP_ON.map(([k, l]) => `<option value="${k}"${k === R.on ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <span style="flex:1"></span>${flowRepAllowed() ? `<button type="button" class="p1-go" data-p1rxl${R.lines.length ? '' : ' disabled'}>Download Excel (Lines, Summary)</button>` : ''}</div>
    ${FLOW_REP.soErr ? `<div class="hwarn">${esc(FLOW_REP.soErr)}</div>` : ''}
    ${R.lines.length ? p1RepKpis(D) + p1RepPipe(D) + p1RepCharts(D, today) : `<div class="card"><div class="empty">No lines for "${esc(on)}" in these days.</div></div>`}
    ${R.lines.length ? `<div class="card rp2" style="padding:0;overflow:hidden"><div class="rp-cap"><b>Lines</b><span class="muted"> · ${p1N(shown.length)} of ${p1N(R.lines.length)} · each row's stages and Completed add up to its order</span><span style="flex:1"></span>
      <button type="button" class="rp-chip${P1.rlate ? ' on' : ''}" data-p1rlate>Late only · ${p1N(D.late)}</button></div>
      <div class="rp-chips"><button type="button" class="rp-chip${P1.rproc ? '' : ' on'}" data-p1rproc="">All · ${p1N(R.lines.length)}</button>${procs.map(p => `<button type="button" class="rp-chip${P1.rproc === p ? ' on' : ''}" data-p1rproc="${esc(p)}"><i style="background:${P1_PLACE_TONE[(FLOW_REP_PLACES.find(e => e[2] === p) || [])[0]] || '#A3ACB9'}"></i>${esc(p)} · ${p1N(cnt(p))}</button>`).join('')}</div>
      ${p1RepTable(shown)}</div>${p1RepSummary(shown)}` : ''}
    <div class="rp-old">Movements, work in progress and work given out in the same days</div>`;
}
/** One list under a party's row: what is still out with them, or what is not booked on the challan, oldest first. */
function p1OutList(title, items) {
  const line = w => { const d = p1Days(w.since); return `<tr><td class="b">${esc(w.sku)}</td><td>${p1Ords(w.orderNo)}</td><td class="num b">${p1N(w.pcs)}${w.unit === 'm' ? ' m' : ''}</td><td>${p1Day(w.since)}</td><td class="num"${d > 7 ? ' style="color:var(--bad);font-weight:700"' : ''}>${d == null ? '—' : d}</td><td class="muted">${esc(w.ref || '')}</td></tr>`; };
  return `<div class="sect">${esc(title)}</div><div class="box scroll"><table class="ct li"><thead><tr><th>SKU</th><th>Order</th><th class="num">Qty</th><th>Since</th><th class="num">Days</th><th>Reference</th></tr></thead><tbody>
    ${[...items].sort((a, b) => String(a.since || '9').localeCompare(String(b.since || '9'))).map(line).join('')}
    </tbody></table></div>`;
}
function p1DrawReport() {
  const el = $('p1Home');
  let R; try { R = p1Report(); } catch (e) { el.innerHTML = `<div class="p1-head"><h1 class="lm-h">PPC</h1>${p1ViewSeg()}</div><div class="card"><div class="empty" style="color:var(--bad)">Could not read the registers: ${esc(e.message || e)}</div></div>`; return; }
  const q = P1.q.trim().toUpperCase(), kinds = ['Printer', 'Karigar'];
  const rows = R.rows.filter(p => (!P1.rk || p.kind === P1.rk) && (!q || p.name.toUpperCase().includes(q) || [...p.skus].some(s => s.includes(q))));
  /* pieces and metres side by side, never added; a printer's figures always say their unit (25 Nov: Bhavya Ethinic's "246" said neither) */
  const qm = (n, m, pr) => n || m ? [n ? p1N(n) + (m || pr ? ' pcs' : '') : '', m ? p1N(m) + ' m' : ''].filter(Boolean).join(' · ') : '—';
  const per = R.from || R.to ? `${R.from ? p1Day(R.from) : 'the start'} – ${R.to ? p1Day(R.to) : 'today'}` : 'all time';
  el.innerHTML = `<div class="p1-head"><h1 class="lm-h">PPC</h1>${p1ViewSeg()}<input type="search" class="p1-q" id="p1Q" placeholder="Search a lot, printer, karigar or SKU…" value="${esc(P1.q)}"></div>
    <div class="p1-segrow" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><div class="seg">${P1_RANGES.map(r => `<button type="button" class="segbtn${(P1.rr || '7') === r[0] ? ' on' : ''}" data-p1rr="${r[0]}">${r[1]}</button>`).join('')}</div>
      ${(P1.rr || '7') === 'custom' ? `<label class="rp-date">From <input type="date" data-p1rd="rf" value="${esc(P1.rf || '')}"></label><label class="rp-date">To <input type="date" data-p1rd="rt" value="${esc(P1.rt || '')}"></label>` : ''}
      <span class="muted" style="font-size:12.5px">${esc(per)} · ${p1N(R.n)} movements</span><span style="flex:1"></span><button type="button" class="ghost" data-p1csv>Download movements (CSV)</button></div>
    ${p1RepPart()}
    <div class="rp-tiles">${R.tiles.map(t => `<div><b>${t[3] && !t[2] ? p1N(t[3]) + '<small> m</small>' : p1N(t[2]) + (t[3] ? `<small> pcs · ${p1N(t[3])} m</small>` : '')}</b><span>${esc(t[1])}</span></div>`).join('')}</div>
    ${p1WipCard()}
    <div class="card" style="padding:0;overflow:hidden"><div class="rp-cap"><b>Work given out — and what came back</b><span class="muted"> · given and back in the period; still out is today: what the printer has not sent, or the karigar not returned</span>
      <span style="flex:1"></span><div class="seg">${[['', 'All'], ['Printer', 'Printers'], ['Karigar', 'Karigars']].map(k => `<button type="button" class="segbtn${(P1.rk || '') === k[0] ? ' on' : ''}" data-p1rk="${k[0]}">${k[1]} <span class="n">${R.rows.filter(p => !k[0] || p.kind === k[0]).length}</span></button>`).join('')}</div></div>
    <div class="ff-grid" style="max-height:none"><table class="xl"><thead><tr><th class="frz" style="text-align:left">Given to</th><th>Type</th><th>Given</th><th>Back</th><th>Still out now</th><th title="The printer has entered it as sent; we have not received it yet. Not counted as with them.">Sent by printer, not received</th><th title="Finished or delivered on the vendor order, or the whole order line is already past printing, but the challan has no receipt for it. Not counted as with the printer — receive what came on the challan, or close the challan short.">Not booked on the challan</th><th>Oldest out</th><th>SKUs</th><th></th></tr></thead><tbody>
    ${rows.map(p => { const open = P1.rexp === p.kind + '|' + p.name, d = p1Days(p.out.oldest);
      const lists = [['Still out with ' + p.name, p.out.items], ['Not booked on the challan', p.unbookedItems]].filter(l => l[1].length);
      return `<tr><td class="frz" style="text-align:left"><b>${esc(p.name)}</b></td><td><span class="pl ${p.kind === 'Printer' ? 'mv-mat' : p.kind === 'Karigar' ? 'mv-make' : 'mv-plan'}">${p.kind}</span></td>
        <td class="num">${qm(p.given, p.gm, p.kind === 'Printer')}</td><td class="num">${qm(p.back, p.bm, p.kind === 'Printer')}</td>
        <td class="num"><b${p.out.pcs || p.out.m ? ' style="color:var(--bad)"' : ''}>${qm(p.out.pcs, p.out.m, p.kind === 'Printer')}</b></td><td class="num">${p.kind === 'Printer' ? qm(p.transit, p.tm, true) : '<span class="muted">—</span>'}</td><td class="num">${p.kind === 'Printer' ? qm(p.unbooked, p.um, true) : '<span class="muted">—</span>'}</td>
        <td class="num">${p.out.oldest ? `${p1Day(p.out.oldest)} · <b${d > 7 ? ' style="color:var(--bad)"' : ''}>${d} d</b>` : '—'}</td><td class="num">${p.skus.size || p.out.items.length ? p1N(new Set([...p.skus, ...p.out.items.map(w => w.sku)]).size) : '—'}</td>
        <td>${lists.length ? `<button type="button" class="cellbtn${open ? ' on' : ''}" data-p1rexp="${esc(p.kind + '|' + p.name)}">${open ? 'Hide' : 'What is out'} <span class="caret">${open ? '▴' : '▾'}</span></button>` : ''}</td></tr>
        ${open ? `<tr class="invdet"><td colspan="10"><div class="invdrop">${lists.map(l => p1OutList(l[0], l[1])).join('')}</div></td></tr>` : ''}`; }).join('') || '<tr><td colspan="10" class="empty">No work given out in this period.</td></tr>'}
    </tbody></table></div>${R.vendorRead ? '' : '<div class="muted" style="font-size:12px;padding:8px 16px">The vendor orders are still being read — until they come, still out counts only what we have received.</div>'}</div>
    <div class="rp-two"><div class="card" style="padding:0;overflow:hidden"><div class="rp-cap"><b>Who entered what</b><span class="muted"> · entries in the period</span></div>
      <div class="ff-grid" style="max-height:420px"><table class="xl"><thead><tr><th class="frz" style="text-align:left">Person</th>${R.KS.map(k => `<th>${esc(P1_MV[k][0])}</th>`).join('')}<th>Total</th></tr></thead><tbody>
      ${R.people.map(p => `<tr><td class="frz" style="text-align:left"><b>${esc(p.by)}</b></td>${R.KS.map(k => `<td class="num">${p[k] ? p1N(p[k]) : '<span class="muted">—</span>'}</td>`).join('')}<td class="num"><b>${p1N(p.n)}</b></td></tr>`).join('') || `<tr><td colspan="${R.KS.length + 2}" class="empty">Nobody entered anything in this period.</td></tr>`}</tbody></table></div></div>
    <div class="card" style="padding:0;overflow:hidden"><div class="rp-cap"><b>Day by day</b><span class="muted"> · pieces</span></div>
      <div class="ff-grid" style="max-height:420px"><table class="xl"><thead><tr><th class="frz" style="text-align:left">Day</th><th>Planned</th><th>Cut</th><th>To karigars</th><th>Back</th><th>QC passed</th><th>Into FG</th></tr></thead><tbody>
      ${R.days.map(d => `<tr><td class="frz" style="text-align:left">${p1Day(d.day)}</td>${['PLAN', 'CUT', 'ISS', 'REC', 'QC', 'FG'].map(k => `<td class="num">${d[k] ? p1N(d[k]) : '<span class="muted">—</span>'}</td>`).join('')}</tr>`).join('') || '<tr><td colspan="7" class="empty">Nothing in this period.</td></tr>'}</tbody></table></div></div></div>`;
  const on = (sel, fn, ev2 = 'onclick') => el.querySelectorAll(sel).forEach(b => { b[ev2] = e => fn(b, e); });
  on('[data-p1view]', b => { P1.view = b.dataset.p1view; P1.lim = 300; p1Draw(); window.scrollTo(0, 0); });
  on('[data-p1rr]', b => { P1.rr = b.dataset.p1rr; P1.rexp = ''; p1Draw(); });
  on('[data-p1rd]', b => { P1[b.dataset.p1rd] = b.value; p1Draw(); }, 'onchange');
  on('[data-p1rk]', b => { P1.rk = b.dataset.p1rk; P1.rexp = ''; p1Draw(); });
  on('[data-p1rexp]', b => { P1.rexp = P1.rexp === b.dataset.p1rexp ? '' : b.dataset.p1rexp; p1Draw(); });
  on('[data-p1csv]', () => p1ReportCsv(R));
  on('[data-p1wxl]', () => p1WipExcel());
  on('[data-p1wpage]', () => p1WipPage());
  /* the lines report on top (25 Nov) */
  on('[data-p1ron]', b => { P1.ron = b.value; P1.rproc = ''; P1.rlim = 0; p1Draw(); }, 'onchange');
  on('[data-p1rproc]', b => { P1.rproc = P1.rproc === b.dataset.p1rproc ? '' : b.dataset.p1rproc; P1.rlim = 0; p1Draw(); });
  on('[data-p1rlate]', () => { P1.rlate = !P1.rlate; P1.rlim = 0; p1Draw(); });
  on('[data-p1rlim]', () => { P1.rlim = Infinity; p1Draw(); });
  on('[data-p1rslim]', () => { P1.rslim = Infinity; p1Draw(); });
  on('[data-p1rxl]', () => { const R = p1RepLines(); if (R.lines.length) flowRepDownload(R.lines, { kind: 'ppc', on: R.on, from: R.from, to: R.to }); });
  /* the sales orders' due dates, read once for the report (as its dialog does); drawn again when they come */
  if (typeof flowRepSoLoad === 'function' && !P1.soAsked) { P1.soAsked = true; flowRepSoLoad().then(read => { if (read && P1.shown && P1.view === 'report') p1Draw(); }); }
  const qi = el.querySelector('#p1Q'); if (qi) qi.oninput = () => { P1.q = qi.value; clearTimeout(P1.qt); P1.qt = setTimeout(() => { p1Draw(); const n = $('p1Q'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 300); };
}
/** The report as a CSV file: the work given out, then who entered what, then day by day. */
function p1ReportCsv(R) {
  const c = v => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }, L = [];
  L.push(['PPC report', R.from || 'start', R.to || 'today'].map(c).join(','), '');
  L.push(['Given to', 'Type', 'Given (pcs)', 'Given (m)', 'Back (pcs)', 'Back (m)', 'Still out (pcs)', 'Still out (m)', 'Sent by printer, not received (pcs)', 'Sent by printer, not received (m)', 'Not booked on the challan (pcs)', 'Not booked on the challan (m)', 'Oldest out', 'Days', 'SKUs'].map(c).join(','));
  R.rows.forEach(p => L.push([p.name, p.kind, p.given, p.gm, p.back, p.bm, p.out.pcs, p.out.m, p.transit || 0, p.tm || 0, p.unbooked || 0, p.um || 0, p.out.oldest, p1Days(p.out.oldest) ?? '', new Set([...p.skus, ...p.out.items.map(w => w.sku)]).size].map(c).join(',')));
  L.push('', ['Person'].concat(R.KS.map(k => P1_MV[k][0]), ['Total']).map(c).join(','));
  R.people.forEach(p => L.push([p.by].concat(R.KS.map(k => p[k] || 0), [p.n]).map(c).join(',')));
  L.push('', ['Day', 'Planned', 'Cut', 'To karigars', 'Back', 'QC passed', 'Into FG'].map(c).join(','));
  R.days.forEach(d => L.push([d.day].concat(['PLAN', 'CUT', 'ISS', 'REC', 'QC', 'FG'].map(k => d[k] || 0)).map(c).join(',')));
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + L.join('\r\n')], { type: 'text/csv' }));
  a.download = `PPC report ${R.from || 'start'} to ${R.to || p1Local()}.csv`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

const p1ViewSeg = () => `<div class="seg p1-views">${[['inv', 'Production'], ['ledger', 'PPC ledger'], ['report', 'Report']].map(v => `<button type="button" class="segbtn${P1.view === v[0] ? ' on' : ''}" data-p1view="${v[0]}">${v[1]}</button>`).join('')}</div>`;

function p1Draw() {
  const el = $('p1Home'); if (!el || !P1.shown) return;
  if (P1.loading && !P1.built) { el.innerHTML = '<div class="p1-head"><h1 class="lm-h">PPC</h1><span class="muted">Reading the order book, plans and registers…</span></div>'; return; }
  if (P1.view === 'ledger') p1DrawLedger(); else if (P1.view === 'report') p1DrawReport(); else p1DrawInv();
  if (P1.built) p1MeeraFirst();
}
function p1DrawLedger() {
  const el = $('p1Home'); if (!el || !P1.shown) return;
  if (P1.loading && !P1.built) { el.innerHTML = '<div class="lg-top"><h1>PPC ledger</h1><span class="lg-note">Reading the order book, plans and registers…</span></div>'; return; }
  let ev = [];
  try { ev = p1Events(); } catch (e) { el.innerHTML = `<div class="lg-top"><h1>PPC ledger</h1></div><div class="lg-card"><div class="empty" style="color:var(--bad)">Could not read the registers: ${esc(e.message || e)}</div></div>`; return; }
  const f = P1.f, q = P1.q.trim().toUpperCase();
  const idx = [];
  for (let i = ev.length - 1; i >= 0; i--) { const e = ev[i];
    if ((f.kind && e.k !== f.kind) || (f.lot && ![e.lot, e.lotId, e.lotMon + ' ' + e.lot].some(v => String(v).toUpperCase() === f.lot)) || (f.sku && e.sku !== f.sku) || (f.ord && e.orderNo !== f.ord) || (f.from && e.day < f.from) || (f.to && e.day > f.to)) continue;
    if (f.party && !(e.party + ' ' + e.by).toUpperCase().includes(f.party.toUpperCase())) continue;
    if (q && !(e.sku + ' ' + e.orderNo + ' ' + e.party + ' ' + e.by + ' ' + e.ref + ' ' + e.lot + ' ' + e.vr + ' ' + e.item + ' ' + e.fam).toUpperCase().includes(q)) continue;
    idx.push(i); }
  const inP = idx.reduce((a, i) => a + (ev[i].k === 'IN' ? ev[i].pcs : 0), 0), outP = idx.reduce((a, i) => a + (P1_END.has(ev[i].k) ? ev[i].pcs : 0), 0);
  const shown = idx.slice(0, P1.lim);
  /* THE WIP SHEET'S LEDGER (Ravi, 28 Oct, WIP.xlsx Sheet3): date, voucher, type, process, particulars, lot, SKU, item,
   * family, pieces, metres, order and its date, reference — one movement a line, newest first */
  let body = '';
  const thisMon = p1Local().slice(2, 4) + p1Local().slice(5, 7);   // a lot of this month is just 001-GR, as on Production
  shown.forEach(i => { const e = ev[i], sign = e.k === 'IN' ? '+' : P1_END.has(e.k) || e.k === 'BACK' ? '−' : '';
    body += `<tr><td class="nw">${e.day ? p1Day(e.day) : '<span class="muted">—</span>'}${e.t ? ` <span class="muted">${new Date(e.ms).toTimeString().slice(0, 5)}</span>` : ''}</td><td class="muted nw">${esc(e.vr || '')}</td><td>${p1Mv(e)}</td><td class="nw">${esc(P1_PROC[e.k] || '')}</td>
      <td>${e.party ? esc(e.party) : '<span class="muted">—</span>'}</td><td class="nw">${e.lot ? `<a class="lg-lot" data-p1lot="${esc(e.lotId)}" title="Every movement of this lot">${esc(String(e.lotId).slice(0, 4) === thisMon ? e.lot : e.lotMon + ' ' + e.lot)}</a>` : '<span class="muted">—</span>'}</td>
      <td><a class="lg-sku${P1.openAt === p1EvId(e) ? ' on' : ''}" data-p1sku="${esc(e.sku)}" data-p1at="${esc(p1EvId(e))}">${esc(e.sku)}</a></td><td class="nw">${esc(e.item)}</td><td class="muted nw">${esc(e.fam)}</td>
      <td class="num">${e.unit === 'm' ? '' : `<b class="${sign === '+' ? 'q-in' : sign === '−' ? 'q-out' : ''}">${sign}${p1N(e.pcs)}</b>`}</td><td class="num">${e.unit === 'm' ? `<b>${p1N(e.pcs)}</b>` : ''}</td>
      <td class="nw">${e.orderNo ? `<a class="lg-ord" data-p1ord="${esc(e.orderNo)}">${esc(e.orderNo)}</a>` : '<span class="muted">—</span>'}</td><td class="nw muted">${e.odate ? p1Day(e.odate) : ''}</td><td class="muted ref">${esc(e.ref)}</td>
      <td class="nw">${e.by ? `<span class="av">${esc(e.by.slice(0, 2).toUpperCase())}</span> ${esc(e.by)}` : '<span class="muted">—</span>'}</td></tr>`;
    if (P1.openAt === p1EvId(e)) body += `<tr class="lg-exp"><td colspan="15">${p1SkuCard(e.sku, ev)}</td></tr>`; });
  const skus = [...new Set(ev.map(e => e.sku))].sort(), today = p1Local(), ago = d => p1Local(Date.now() - d * 864e5);
  const range = [['Today', today, today], ['7 days', ago(6), ''], ['30 days', ago(29), ''], ['All', '', '']];
  el.innerHTML = `<div class="lg-top">${p1ViewSeg()}<div><h1>PPC ledger</h1><div class="lg-note" style="margin:2px 0 0">Every step of every SKU — from the order coming in to leaving production — with who did it and when.</div></div>
      <input class="lg-q" id="p1Q" placeholder="Search SKU, order, karigar, printer, person…" value="${esc(P1.q)}"><span class="lg-when">${P1.err ? `<b style="color:var(--bad)">Could not read everything: ${esc(P1.err)}</b> · ` : ''}${P1.loading ? 'Reading…' : 'Read ' + (P1.at || '—')} · <a data-p1r>↻ Refresh</a></span></div>
    <div class="lg-addrow"><span class="lg-note" style="margin:0">Add a movement:</span>${P1_ADD.filter(a => p1MayTab(a[2])).map(a => { const n = ['QC', 'FG', 'PRN', 'SHIP'].includes(a[0]) ? p1Waiting(a[0]).length : new Set(p1Waiting(a[0]).map(x => a[0] === 'PLAN' || a[0] === 'RFD' ? obUC(x.r.sku) : x.s.key)).size;
      return `<button type="button" class="lg-add${P1.act === a[0] ? ' on' : ''}" data-p1add="${a[0]}"><span class="pl ${P1_MV[a[0]][1]}" style="padding:0 6px">+</span>${esc(a[1])}${n ? ` <i>${p1N(n)}</i>` : ''}</button>`; }).join('')}</div>
    ${P1.act ? p1WaitCard(P1.act) : ''}
    <div class="lg-card lg-filt"><div class="lg-range">${range.map(r => `<button type="button" class="${f.from === r[1] && f.to === r[2] ? 'on' : ''}" data-p1rg="${r[1]}|${r[2]}">${r[0]}</button>`).join('')}</div>
      <label>From<input type="date" data-p1f="from" value="${f.from}"></label><label>To<input type="date" data-p1f="to" value="${f.to}"></label>
      <label>Movement<select data-p1f="kind"><option value="">All</option>${Object.entries(P1_MV).filter(([k]) => k !== 'KREJ' || ev.some(e => e.k === k)).map(([k, v]) => `<option value="${k}"${f.kind === k ? ' selected' : ''}>${v[0]}</option>`).join('')}</select></label>
      <label>Lot<input data-p1f="lot" value="${esc(f.lot || '')}" placeholder="All" style="width:110px"></label>
      <label>SKU<input list="p1Skl2" data-p1f="sku" value="${esc(f.sku)}" placeholder="All" style="width:170px"></label><datalist id="p1Skl2">${skus.slice(0, 3000).map(s => `<option value="${esc(s)}">`).join('')}</datalist>
      <label>Order<input data-p1f="ord" value="${esc(f.ord || '')}" placeholder="All" style="width:130px"></label>
      <label>Karigar / printer / person<input data-p1f="party" value="${esc(f.party || '')}" placeholder="All" style="width:150px"></label>
      ${f.from || f.to || f.kind || f.lot || f.sku || f.ord || f.party ? '<button type="button" class="lg-go" data-p1fclr>Clear the filter</button>' : ''}</div>
    <div class="lg-card"><div class="lg-cap"><b>${p1N(idx.length)}</b> of ${p1N(ev.length)} movements · <b class="q-in">+${p1N(inP)}</b> pcs ordered in · <b class="q-out">−${p1N(outP)}</b> pcs sent from production.
      Click a lot for every movement of that lot, a SKU for its card. Nothing here is a stored total — every figure is read from the registers.</div>
    <div class="lg-scroll"><table class="lg-t"><thead><tr><th>Date</th><th>Vr no</th><th>Type</th><th>Process</th><th>Particulars</th><th>Lot no</th><th>SKU</th><th>Item</th><th>Family</th><th class="num">Pcs</th><th class="num">Metres</th><th>Order no</th><th>Order date</th><th>Ref no</th><th>Entered by</th></tr></thead><tbody>
    ${body || '<tr><td colspan="15" class="empty">No movement matches the filter.</td></tr>'}</tbody></table></div>
    ${idx.length > P1.lim ? `<button type="button" class="lg-more" data-p1lim>Show ${p1N(Math.min(idx.length, P1.lim + 700) - P1.lim)} more</button>` : ''}</div>`;
  p1Wire(el);
}
function p1Wire(el) {
  const on = (sel, fn, ev = 'onclick') => el.querySelectorAll(sel).forEach(b => { b[ev] = e => fn(b, e); });
  const redraw = () => { P1.lim = 300; P1.openAt = ''; p1Draw(); };
  on('[data-p1view]', b => { P1.view = b.dataset.p1view; P1.lim = 300; p1Draw(); window.scrollTo(0, 0); });
  on('[data-p1add]', b => { const k = b.dataset.p1add, sku = b.dataset.p1addSku || '';
    if (sku) { const gs = p1Groups(k, sku); if (gs.length === 1) return p1Do(k, gs[0][1]); P1.f.sku = sku; P1.act = k; }   // the SKU card: straight to the form when there is one line
    else P1.act = P1.act === k ? '' : k;
    P1.f.kind = P1.act; P1.lim = 300; P1.openAt = ''; p1Draw(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
  on('[data-p1act-off]', () => { P1.act = ''; P1.f.kind = ''; redraw(); });
  on('[data-p1do]', b => { const g = (P1.groups || [])[+b.dataset.p1do]; if (g) p1Do(P1.act, g[1]); });
  on('[data-p1sku]', b => { const id = b.dataset.p1at; P1.openAt = P1.openAt === id ? '' : id; p1Draw(); });   // the card opens under this row; the ledger stays as it is
  on('[data-p1ord]', b => { P1.f.ord = b.dataset.p1ord; redraw(); });
  on('[data-p1lot]', b => { P1.f.lot = String(b.dataset.p1lot).toUpperCase(); redraw(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
  on('[data-p1close]', () => { P1.openAt = ''; p1Draw(); });
  on('[data-p1only]', b => { P1.f.sku = b.dataset.p1only; P1.openAt = ''; redraw(); });
  on('[data-p1rg]', b => { const [a, z] = b.dataset.p1rg.split('|'); P1.f.from = a; P1.f.to = z; redraw(); });
  on('[data-p1f]', b => { const k = b.dataset.p1f; P1.f[k] = k === 'sku' || k === 'ord' || k === 'lot' ? obUC(b.value) : b.value; redraw(); }, 'onchange');
  on('[data-p1fclr]', () => { P1.f = { from: '', to: '', kind: '', lot: '', sku: '', ord: '', party: '' }; P1.act = ''; redraw(); });
  on('[data-p1lim]', () => { P1.lim += 700; p1Draw(); });
  on('[data-p1r]', (b, e) => { e.preventDefault(); p1Load(true); });
  const q = el.querySelector('#p1Q'); if (q) q.oninput = () => { P1.q = q.value; clearTimeout(P1.qt); P1.qt = setTimeout(() => { redraw(); const n = $('p1Q'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 300); };
}
/* ---------- Meera on this page (Ravi, 26 Oct: "design meera for this page too") ----------
 * Her walk-rounds of both views (guide.js reads GUIDE_TOURS by name), the first one on a person's first visit while the
 * helper is on; and she knows this page is the one in front — "ye screen kya hai", Show me and her buttons all mean PPC
 * here (gaHere / gaGo / gaTabName / guideMayOpen are wrapped, Meera's own files are not changed). Her written answers
 * about this page are in meera-ppc.js, merged into her answer bank. */
if (typeof GUIDE_TOURS !== 'undefined') {
  GUIDE_TOURS.ppc = [
    { en: 'This is <b>PPC</b> — every production lot on one page. A lot is one SKU’s plan: the orders planned together for it.', hi: 'यह <b>PPC</b> है — हर प्रोडक्शन लॉट एक ही पेज पर। लॉट मतलब एक SKU का प्लान: उसके साथ प्लान हुए ऑर्डर।' },
    { sel: '#p1Home .p1-bks', en: 'The stages in the order the work goes — to plan, at printer, to cut, to issue, with karigar, in QC, into FG. Each counts the lots and pieces <b>waiting</b> there and how many of them are late. Click one to see only those; click again for all.', hi: 'काम के क्रम में स्टेज — प्लान, प्रिंटर, कटिंग, इश्यू, कारीगर, QC, FG। हर एक में कितने लॉट और पीस <b>रुके</b> हैं और उनमें कितने लेट। क्लिक करें तो सिर्फ़ वही; फिर क्लिक करें तो सब।' },
    { sel: '#p1Home .p1-tabs', en: '<b>Pending</b> is every open lot. <b>Late</b>: past the ready date, latest first. <b>Stuck</b>: pieces have sat at one place more than 7 days — the ones to chase today. <b>Complete</b>: lots that have left production.', hi: '<b>Pending</b> में हर खुला लॉट। <b>Late</b>: तैयार होने की तारीख़ निकल गई। <b>Stuck</b>: पीस किसी एक जगह 7 दिन से ज़्यादा रुके — आज इन्हीं के पीछे लगना है। <b>Complete</b>: जो लॉट प्रोडक्शन से निकल गए।' },
    { sel: '#p1Home .p1-bar select', en: 'Narrow the list by channel, printer, karigar or due date; the search finds a lot, SKU, order, printer or karigar.', hi: 'चैनल, प्रिंटर, कारीगर या तारीख़ से लिस्ट छोटी करें; सर्च में लॉट, SKU, ऑर्डर, प्रिंटर या कारीगर।' },
    { sel: '#p1Home tr.p1r.lot', en: 'A grey line is one <b>lot</b> — 001, 002… from the 1st of each month; the ending says where it starts: <b>GR</b> greige, <b>CT</b> cutting, <b>JW</b> Job Work, <b>OS</b> outsourced. Click the line to see its orders under it.', hi: 'स्लेटी लाइन एक <b>लॉट</b> है — हर महीने की 1 तारीख़ से 001, 002…; आख़िर के अक्षर बताते हैं कहाँ से शुरू: <b>GR</b> ग्रेज, <b>CT</b> कटिंग, <b>JW</b> जॉब वर्क, <b>OS</b> बाहर से। लाइन पर क्लिक करें तो उसके ऑर्डर नीचे दिखेंगे।' },
    { sel: '#p1Home tr.p1r.lot td.sg', en: 'Where the pieces are: an orange number is pieces waiting there, with the days they have waited (red after 7). <b>✓</b> the stage is done, <b>·</b> the work has not got there yet, <b>—</b> the lot does not go that way.', hi: 'पीस कहाँ हैं: नारंगी नंबर मतलब वहाँ रुके पीस, नीचे कितने दिन से (7 के बाद लाल)। <b>✓</b> स्टेज पूरा, <b>·</b> काम अभी वहाँ नहीं पहुँचा, <b>—</b> लॉट उस रास्ते नहीं जाता।' },
    { sel: '#p1Home tr.p1r.lot td.st', en: 'Where the lot is held now, and its ready date — red with the days late when it is past.', hi: 'लॉट अभी कहाँ रुका है, और उसकी तैयार होने की तारीख़ — लेट हो तो लाल, कितने दिन लेट के साथ।' },
    { sel: '#p1Home tr.p1r.lot .p1-go[data-p1plan]', en: 'A lot still waiting for its plan has a <b>Plan</b> button with its pieces; it opens the plan form for them. An order line under it has its own.', hi: 'जिस लॉट का प्लान बाकी है उस पर <b>Plan</b> बटन है, पीस के साथ; यह उनका प्लान फ़ॉर्म खोलता है। नीचे के ऑर्डर पर अपना बटन है।' },
    { sel: '#p1Home .p1-hbtn', en: '<b>History</b> opens the lot’s card: where it has been, where it is now, and every step — by whom and when — with a download. Clicking the lot number or an order does the same.', hi: '<b>History</b> से लॉट का कार्ड खुलता है: कहाँ से गुज़रा, अभी कहाँ है, और हर कदम — किसने और कब — डाउनलोड के साथ। लॉट नंबर या ऑर्डर पर क्लिक करने से भी यही खुलता है।' },
    { sel: '#p1Home .p1-views', en: '<b>PPC ledger</b> shows every step of every SKU — who did what, and when. Ask me anything about this page with my round button.', hi: '<b>PPC ledger</b> में हर SKU का हर कदम है — किसने क्या किया, कब। इस पेज के बारे में कुछ भी पूछना हो तो मेरे गोल बटन से पूछें।' }];
  GUIDE_TOURS.ppcreport = [
    { en: 'This is the <b>PPC report</b> — the work given out in a period, and what came back.', hi: 'यह <b>PPC report</b> है — किसी समय में दिया गया काम, और क्या वापस आया।' },
    { sel: '#p1Home .p1-segrow', en: 'Pick the period — today, 7 days, 30 days, this month, all, or your own dates. <b>Download</b> saves the tables as a CSV file.', hi: 'समय चुनें — आज, 7 दिन, 30 दिन, इस महीने, सब, या अपनी तारीखें। <b>Download</b> से टेबल CSV फ़ाइल में सेव होती है।' },
    { sel: '#p1Home .p1-wip', en: '<b>Work in progress — lot by lot</b>: where every lot is today. <b>Download WIP (Excel)</b> gives the WIP file (by lot, by order line, by SKU, the ledger, not started); <b>Open as a page</b> opens it to print.', hi: '<b>Work in progress — lot by lot</b>: आज हर लॉट कहाँ है। <b>Download WIP (Excel)</b> से WIP फ़ाइल मिलती है (लॉट, ऑर्डर लाइन, SKU, लेजर, शुरू नहीं हुआ); <b>Open as a page</b> से प्रिंट के लिए पेज खुलता है।' },
    { sel: '#p1Home .rp-tiles', en: 'Each box counts one step in the period: orders in, planned, fabric to printers, printed back, cut, to karigars, back, QC, into Finished Goods, handed over.', hi: 'हर बॉक्स उस समय का एक कदम गिनता है: ऑर्डर आए, प्लान, प्रिंटर को फ़ैब्रिक, प्रिंट होकर वापस, कटिंग, कारीगर को, वापस, QC, Finished Goods में, सौंपे गए।' },
    { sel: '#p1Home .rp-cap', en: '<b>Work given out</b>: each printer, each karigar and cutting — what was given and what came back in the period, and what is <b>still out today</b> with the oldest date. <b>What is out</b> lists it line by line.', hi: '<b>Work given out</b>: हर प्रिंटर, हर कारीगर और कटिंग — उस समय में कितना दिया और कितना वापस आया, और <b>आज कितना बाहर है</b> सबसे पुरानी तारीख़ के साथ। <b>What is out</b> लाइन-दर-लाइन दिखाता है।' },
    { sel: '#p1Home .rp-two', en: '<b>Who entered what</b> counts each person’s entries; <b>Day by day</b> shows the pieces each day.', hi: '<b>Who entered what</b> हर व्यक्ति की एंट्री गिनता है; <b>Day by day</b> हर दिन के पीस दिखाता है।' }];
  GUIDE_TOURS.ppcledger = [
    { en: 'This is the <b>PPC ledger</b> — every step of every SKU, newest first, like the Greige Desk\'s fabric ledger.', hi: 'यह <b>PPC ledger</b> है — हर SKU का हर कदम, नया सबसे ऊपर, ग्रेज डेस्क के फ़ैब्रिक लेजर की तरह।' },
    { sel: '#p1Home .lg-addrow', en: '<b>Add a movement</b>: press a step to see only what is waiting for it, each with the button that opens its form.', hi: '<b>Add a movement</b>: किसी कदम पर दबाएँ तो सिर्फ़ उसका बाकी काम दिखेगा, हर एक के साथ उसका फ़ॉर्म खोलने वाला बटन।' },
    { sel: '#p1Home .lg-filt', en: 'Filter by day, movement, SKU, order or person — Today, 7 days and 30 days are one click.', hi: 'दिन, कदम, SKU, ऑर्डर या व्यक्ति से छाँटें — Today, 7 days, 30 days एक क्लिक में।' },
    { sel: '#p1Home .lg-t', en: 'Each line, like the WIP sheet: date, voucher no, type, process, particulars (printer or karigar), <b>lot no</b>, SKU, item, family, pieces or metres, order and its date, reference, and <b>who entered it</b>.', hi: 'हर लाइन, WIP शीट की तरह: तारीख़, वाउचर नंबर, टाइप, प्रोसेस, पार्टी (प्रिंटर या कारीगर), <b>लॉट नंबर</b>, SKU, आइटम, फ़ैमिली, पीस या मीटर, ऑर्डर और उसकी तारीख़, रेफ़रेंस, और <b>किसने डाला</b>।' },
    { sel: '#p1Home .lg-lot', en: 'Click a lot number to see every movement of that lot.', hi: 'लॉट नंबर पर क्लिक करें तो उस लॉट का हर कदम दिखेगा।' },
    { sel: '#p1Home .lg-sku', en: 'Click a SKU to open its card right under that line.', hi: 'किसी SKU पर क्लिक करें तो उसी लाइन के नीचे उसका कार्ड खुलता है।' }];
}
(function p1Meera(n) {
  if (typeof gaHere !== 'function' || typeof guideStart !== 'function') { if (n > 0) setTimeout(() => p1Meera(n - 1), 500); return; }
  const here = gaHere; gaHere = function () { return P1.shown ? (P1.view === 'ledger' ? 'ppcledger' : P1.view === 'report' ? 'ppcreport' : 'ppc') : here.apply(this, arguments); };
  if (typeof gaGo === 'function') { const go = gaGo; gaGo = function (tab) { if (tab === 'ppc' || tab === 'ppcledger' || tab === 'ppcreport') { P1.view = tab === 'ppcledger' ? 'ledger' : tab === 'ppcreport' ? 'report' : 'inv'; return p1Show(); } return go.apply(this, arguments); }; }
  if (typeof gaTabName === 'function') { const nm = gaTabName; gaTabName = function (tab) { return tab === 'ppc' ? 'PPC' : tab === 'ppcledger' ? 'PPC ledger' : tab === 'ppcreport' ? 'PPC report' : nm.apply(this, arguments); }; }
  if (typeof guideMayOpen === 'function') { const may = guideMayOpen; guideMayOpen = function (tab) { return tab === 'ppc' || tab === 'ppcledger' || tab === 'ppcreport' ? p1May() : may.apply(this, arguments); }; }
})(40);
/** Her walk-round, the first time a person opens a view (while the helper is on), once the lines are on the page. */
function p1MeeraFirst() {
  if (typeof guideIsOn !== 'function' || !guideIsOn() || typeof guideSeen !== 'function') return;
  const name = P1.view === 'ledger' ? 'ppcledger' : P1.view === 'report' ? 'ppcreport' : 'ppc';
  if (guideSeen().includes(name) || P1.meeraQ === name) return;
  P1.meeraQ = name;
  setTimeout(() => { P1.meeraQ = ''; if (P1.shown && P1.built && !(typeof GUIDE !== 'undefined' && GUIDE.tour) && (({ ledger: 'ppcledger', report: 'ppcreport' })[P1.view] || 'ppc') === name) { guideMarkSeen(name); guideStart(name, false); } }, 1500);
}
async function p1Load(force) {
  if (P1.loading) return;
  P1.loading = true; p1Draw();
  try {
    /* FAST FIRST (Ravi, 2 Nov: "why is the ppc page loading so slow"): the page needs the order book and its registers, the
     * plans and challans, the QC checks and Finished Goods — read all at once and drawn as soon as they are in. What only
     * the Plan form and the challan use (the fabric register, store, printer allocation, vendor orders, accessories, custom
     * SKUs, the Greige Desk) is read after, behind the page. ↻ Refresh keeps the product master while it is under half an
     * hour old (ptLoadGates light) — it reads every register again, not the master too. */
    if (force) { if (typeof QC !== 'undefined') QC.checks = null; if (typeof FGI !== 'undefined') FGI.rows = null; }
    await Promise.all([
      typeof ptLoadGates === 'function' ? ptLoadGates(!!force, !!force) : null,
      typeof flowLoad === 'function' ? flowLoad(!!force) : null,
      typeof FGI !== 'undefined' && FGI.rows == null && typeof fgiLoad === 'function' ? fgiLoad().catch(() => null) : null]);
    if (typeof QC !== 'undefined' && QC.checks == null) { if (PTG.qc && PTG.qc.length) QC.checks = PTG.qc; else if (typeof ensureQc === 'function') await ensureQc(); }
    P1.err = PTG.err || FLOW.err || '';
    P1.built = true; P1.at = new Date().toTimeString().slice(0, 5); }
  catch (e) { P1.err = e.message || String(e); }
  finally { P1.loading = false; p1Draw(); }
  /* the rest, behind the page — the Plan and challan buttons wait for it (p1Do) */
  if (typeof flowEnsureData === 'function' && !P1.more) {
    P1.more = flowEnsureData().catch(() => null).then(() => { P1.more = null; if (P1.shown) p1Draw(); });
  }
}
function p1Show() {
  if (!p1May()) return;
  if (typeof frHomeHide === 'function') frHomeHide();
  const main = document.querySelector('main.main'); if (!main) return;
  main.classList.add('p1-on'); P1.shown = true;
  if ($('pageTitle')) $('pageTitle').textContent = 'PPC';
  document.querySelectorAll('.side a.nav.on').forEach(a => a.classList.remove('on'));
  if ($('tabP1')) $('tabP1').classList.add('on');
  window.scrollTo(0, 0);
  p1Draw();
  if (!P1.built) p1Load(false);
}
function p1Hide() {
  if (!P1.shown) return;
  P1.shown = false;
  const main = document.querySelector('main.main'); if (main) main.classList.remove('p1-on');
  if ($('tabP1')) $('tabP1').classList.remove('on');
}
function p1Build() {
  if (P1.wired || !document.querySelector('main.main') || !$('tabFlow')) return;
  P1.wired = true;
  const home = document.createElement('section'); home.id = 'p1Home';
  const top = document.querySelector('main.main > .topbar'); top.parentNode.insertBefore(home, top.nextSibling);
  /* the menu: in place of today's PPC link, for whoever may open the flow (no address of its own, so the browser's Back
   * and the app's hash routing never meet it) */
  const a = document.createElement('a');
  a.id = 'tabP1'; a.className = 'nav'; a.setAttribute('role', 'button'); a.style.display = 'none'; a.style.cursor = 'pointer';
  a.innerHTML = '<span class="nav-ic"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 4v16"/></svg></span><span class="nav-t">PPC</span>';
  $('tabFlow').parentNode.insertBefore(a, $('tabFlow').nextSibling);
  a.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); p1Show(); });
  /* every other screen goes through showTab: leaving this page */
  const appShowTab = showTab;
  showTab = function () { p1Hide(); return appShowTab.apply(this, arguments); };
  document.addEventListener('click', e => { const n = P1.shown && e.target.closest && e.target.closest('.side a.nav[href^="#"], #frHomeNav'); if (n) p1Hide(); }, true);
  /* My work today shown from anywhere else (the bell, a pop-up): this page steps aside */
  if (typeof frHomeShow === 'function') { const fh = frHomeShow; frHomeShow = function () { p1Hide(); return fh.apply(this, arguments); }; }
  /* a form opened from here (plan, challan, receipt) saved: the ledger reads the registers again */
  const dlg = $('ptDlg'); if (dlg && typeof MutationObserver !== 'undefined') new MutationObserver(() => { if (P1.shown && dlg.classList.contains('hide')) setTimeout(p1Draw, 300); }).observe(dlg, { attributes: true, attributeFilter: ['class'] });
  /* THE MENU ITEM FOLLOWS THE PERSON'S ACCESS (Ravi, 26 Oct: "app pe PPC kabhi dikh nahi raha"): it was decided once, the
   * first second a person was known — often before their screens had arrived, so it stayed hidden. Now it is decided
   * again whenever the menu is (syncNavGroups), and every 2 s for the first minute. */
  const may = () => { a.style.display = p1May() ? '' : 'none'; };
  if (typeof syncNavGroups === 'function') { const sync = syncNavGroups; syncNavGroups = function () { const r = sync.apply(this, arguments); may(); return r; }; }
  let tries = 0; const t = setInterval(() => { if (ME && ME.email) may(); if (++tries > 30) clearInterval(t); }, 2000);
}
(function p1Start(n) { if (document.querySelector('main.main') && typeof $ === 'function' && $('tabFlow')) p1Build(); else if (n > 0) setTimeout(() => p1Start(n - 1), 300); })(60);
