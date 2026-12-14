/* ================= THE STORE =================
 *
 * Ravi, 2026-09-22: "jo goods mujhe received hua printers se wo direct yaha aakar store hona chahiye …
 * ek cross check ka option … current store me jitna bhi goods pada h (jo ki pcs me aata h) wo me manually
 * upload kar dunga … store stock balance ka in out job work register se … fabric ka in out cutting data se
 * … cutting se wastage bachega wo bhi again store me aana chahiye."
 *
 * WHAT THE STORE HOLDS: what the factory has BEFORE stitching — printed cloth in metres, and pieces
 * ready to be given out. Finished Goods stays what it is: what is made, pressed, checked and shipped.
 *
 * NOTHING HERE IS TYPED TWICE. Four of the five movements are read off registers the floor already
 * keeps, and worked out fresh on every draw, so correcting a cutting entry corrects the store:
 *
 *   IN   a printer's delivery        — accepted figure if the office has answered it, else what they sent
 *   IN   pieces cut                  — only where the cloth was printed first (a cut-printed piece comes
 *                                      back from the printer instead, and counting both would count twice)
 *   IN   cutting waste               — the strip left on the table, with how wide it is
 *   OUT  cut cloth                   — metres the cutting table took, where the cloth was printed first
 *   OUT  pieces issued to a karigar  — the Job Work Register's issue. What comes BACK is not a store
 *                                      movement: Ravi's rule, because it goes on to press, QC and FG.
 *
 * and the fifth is typed: the opening stock, and any correction, in pt_storeLedger.
 *
 * FROM WHEN: from the first opening entry. Before that the registers describe a store this screen was
 * not keeping, and counting them would produce a balance nobody recognises. With no opening stock at
 * all, from ST_FROM_NO_OPENING — the day the store was set up.
 */
let STORE = { rows: null, checks: null, err: '', busy: false, at: '' };
/**
 * The day the store was set up. With no opening stock, nothing before it is counted.
 *
 * Counting from the beginning of time made every karigar issue ever booked an OUT against a store
 * that never had the IN for it: 1,401 of 1,669 items below zero, -43,122 pieces, and a table that took
 * the page down with it. From here, a printer's delivery received today still shows — which is what
 * counting without an opening stock was for — and the years before the store existed do not.
 */
const ST_FROM_NO_OPENING = '2026-09-22';
const ST_UNITS = { pcs: 'pcs', m: 'm' };
/* Rows drawn in the balance table — the ceiling every other register here uses. */
const ST_MAX_ROWS = 600;
const stNum = v => { const n = parseFloat(v); return isFinite(n) ? n : 0; };
const stKey = r => (r.unit === 'pcs' ? 'P|' + obUC(r.sku) : 'M|' + fabKey(r.fabric) + '|' + fabKey(r.colour));
const stName = r => (r.unit === 'pcs' ? obUC(r.sku) : [String(r.fabric || '').trim(), String(r.colour || '').trim()].filter(Boolean).join(' · '));

/**
 * Read the store, ONCE, however many things ask at the same time.
 *
 * This was a loop that took the page down. It drew the screen to say "loading" before it had marked
 * itself as loading, drawing the screen is renderStore, and renderStore — finding the store still
 * empty — asked for it again. Fifteen hundred levels deep, until the stack ran out, and then every
 * level started its own reads: 7,594 of them for one open of the tab, the 2.2 MB Job Work register
 * 1,518 times over. That is the "Failed to fetch" and the frozen machine. Now the load is marked
 * before anything is drawn, and a second caller waits on the first.
 */
let STORE_LOADING = null;
async function ensureStore(force) {
  if (STORE_LOADING) return STORE_LOADING;
  if (STORE.rows !== null && !force) { renderFab(); return; }
  STORE_LOADING = ensureStoreRead().finally(() => { STORE_LOADING = null; });
  return STORE_LOADING;
}
async function ensureStoreRead() {
  STORE.busy = true;                       // BEFORE anything is drawn — see above
  renderFab();
  /* Read together — none of these needs another's answer. Each failure keeps its place in the message (errs[i]),
   * so it reads in the same order it always did. */
  const errs = [];
  await Promise.all([
    ptGet('pt_storeLedger').then(v => { STORE.rows = ptList(v); }, e => { errs[0] = 'the store book (' + (e.message || e) + ')'; STORE.rows = STORE.rows || []; }),
    ptGet('pt_storeChecks').then(v => { STORE.checks = v || {}; }, () => { STORE.checks = STORE.checks || {}; }),
    /* The Job Work Register and the cutting table after the order book, as before: the order book reads both, and
     * a second read is then answered from what the first one left (or skipped, when it filled them). */
    ptNeed(PTG_ALL, { why: 'store', has: 'mdb' }).catch(() => { errs[1] = 'the master database'; })
      .then(() => Promise.all([
        PT.base ? null : ptGet('pt_baseData').then(v => { PT.base = ptList(v); }, () => { errs[2] = 'the Job Work Register'; }),
        /* The cutting table: a printed-cloth cut takes from the store (stFlowMoves). */
        PT.cut == null ? ptGet('pt_cuttingData').then(v => { PT.cut = ptList(v); }, () => { errs[5] = 'the cutting entries'; }) : null,
      ])),
    VO.rows === null ? ensureVo().catch(() => { errs[3] = 'the printers\' orders'; }) : null,
    typeof FLOW_ON !== 'undefined' && FLOW_ON && typeof flowLoad === 'function' ? flowLoad().catch(() => { /* the flow's receipts wait */ }) : null,
  ]);
  const said = errs.filter(Boolean);
  STORE.err = said.length ? 'Could not read ' + said.join(' or ') + '.' : '';
  STORE.at = ptStamp(); STORE.busy = false;
  renderFab();
}

/** Is this SKU made by a printer (any live cut line for it)? Unknown — false — while the printers' orders are not read. */
const stPrinterSku = sku => {
  const s = obUC(sku);
  return !!s && (VO.rows || []).some(o => o && o.status !== 'Cancelled' && voLines(o).some(l => l && !l.cancelled && voKind(l) === 'cut' && obUC(l.sku) === s));
};

/** The day the store opened: the first opening entry anybody typed. '' while there is none. */
function stStart() {
  let first = '';
  (STORE.rows || []).forEach(r => {
    if (!r || r.kind !== 'OPENING') return;
    const t = String(r.at || '');
    if (t && (!first || t < first)) first = t;
  });
  return first;
}

/** The cloth and the metres one cutting entry took, and the pieces it made. */
function stCutting(c) {
  const pcs = stNum(c.pieces);
  const m = mdbOf(c.sku);
  /* A piece whose cloth is printed AFTER cutting leaves the store when the printer is given it, and
   * comes back as the printer's delivery — so the cutting itself moves nothing here. */
  const running = !!m && ptPrintIssueAs(m) === 'running';
  /* Cut from a rejected tablecloth or wastage cloth (clothFrom, look-alike-skus.js): no printed cloth left the store for it. */
  if (c.clothFrom) return { running: false, pcs, fabric: '', colour: c.color || '', metres: 0, waste: 0, wasteWidth: 0 };
  const typed = parseFloat(c.fabricUsed);
  let fabric = String(c.fabricWidth || '').trim(), metres = isFinite(typed) && typed > 0 ? typed : 0;
  if (!metres || !fabric) {
    const p = m ? ptConsPlan(m) : { why: 'no master row' };
    if (!p.why) { fabric = fabric || p.fabric; if (!metres) metres = Math.round(p.metres * pcs * 100) / 100; }
  }
  return { running, pcs, fabric, colour: c.color || '', metres: Math.round(metres * 100) / 100, waste: stNum(c.fabricWaste), wasteWidth: stNum(c.fabricWasteWidth) };
}

/** Every movement of the store, oldest first. Built, never stored. */
/* By hand only since 14 Oct; localStorage storeAuto = '1' brings the computed movements back on one computer. */
const ST_MANUAL_ONLY = (() => { try { return localStorage.getItem('storeAuto') !== '1'; } catch (e) { return true; } })();
/* THE STORE MOVES BY ITSELF AGAIN — FROM THE PRODUCTION FLOW (Ravi, 16 Oct: "now ye fabric kese auto kam hoga" → minus on
 * "PPC plan or cutting entry", plus "receive par"). On top of what is typed, and only from ST_AUTO_FROM on (everything
 * before it is in the figures typed by hand):
 *   IN   printed cloth received on a flow RFD challan (Demand → Printed fabric in), fabric + colour, in metres
 *   OUT  a PPC plan that takes printed cloth / pieces from the store (plan.fabric.fromPrinted, a ruffle's fromPrinted) —
 *        at the plan; undo or change the plan and it follows
 *   OUT  a cutting entry of a printed-cloth SKU (the metres used, else worked out) — less what that line's own PPC plan
 *        already took from the store, so the same cloth never comes off twice. A line PPC sent to Cutting / Job Work
 *        (no printing) is cut from RFD, not from here.
 * Built, never stored. Pieces received on a challan go to Raw cutting in store (the flow), not here. */
/* FROM 1 DEC 2026 (Ravi, 1 Dec, after the full clean-up: "printed fabric me bhi entry pending h … aaj se shuru"): the store's flow count starts
   * again from the clean-up; what moved before it is left out (it stays in the data: challans, plans, cutting). It was 2026-10-16T08:15:00Z. */
const ST_AUTO_FROM = '2026-12-01T14:45:00Z';
/* THE ACCEPTANCE RULE — the only method (Ravi, 30 Nov: "old method ko off hi kardo, only yahi method rakho"; "fabric accept karte hi printed fabric me move hoga").
 *   A printer's receipt dated ON OR AFTER the cutover day makes no IN by itself: it waits on the Acceptance tab, and only the ACCEPTED metres / pieces count
 *   (pt_storeAccept, accepted so far). A receipt BEFORE the cutover day keeps the IN it was counted with automatically, and is never offered for acceptance,
 *   so nothing is counted twice or lost. The same holds for raw cutting: a cutting entry from the cutover day on is issuable to a karigar only as far as it is
 *   accepted (stCutHeld). A returned quantity never enters the stock, so there is nothing to take out.
 *   There is no switch and no per-browser override. */
/* >>> BEFORE THIS GOES TO main (LIVE): set this to the LIVE GO-LIVE DAY (YYYY-MM-DD, the day the store starts accepting). Receipts dated before it were already
 *     counted into the store automatically under the old rule; if the day is set earlier than the real go-live they would be counted AGAIN when accepted, and if it
 *     is set later, receipts between go-live and that day would never be counted at all.
 *     SET 30 Nov 2026 for the live go-live: 1 Dec 2026 (Ravi: the release is made on 30 Nov, so receipts of that day, counted automatically under the old rule, are never asked for again; from 1 Dec the store accepts). 29 Nov was the UAT day. */
const ST_CUTOVER_DAY = '2026-12-01';
let ST_ACC = null;        // pt_storeAccept as { <key>: record }; null until it has been read
let ST_ACC_BUSY = false;
const stAccKey = k => String(k == null ? '' : k).replace(/[\/.#$\[\]\s]/g, '_');
/** What the store has accepted of one acceptance record (an old record has counted instead of accepted). */
const stAccQty = r => (!r ? 0 : (r.accepted != null ? (+r.accepted || 0) : (+r.counted || 0)));
/* What this browser has just written (key -> record). A re-read of pt_storeAccept (Refresh, or a read that was already on its way when the store pressed Accept) can come back
 * from before that save reached the database; without this the pieces just accepted were held again and Job Work refused them (30 Nov, pillow covers). */
let ST_ACC_MINE = {};
/** The one way an acceptance record enters ST_ACC: the map is replaced (never edited), the held-cutting map is dropped, and the record is remembered. */
function stAccPut(key, rec) {
  ST_ACC_MINE[key] = rec;
  ST_ACC = Object.assign({}, ST_ACC || {}, { [key]: rec });
  ST_HELD = { cut: null, n: -1, acc: null, from: '', sum: 0, at: 0, map: ST_NO_HELD };
}
async function stAccLoad() {
  if (ST_ACC_BUSY) return;
  ST_ACC_BUSY = true;
  try {
    const v = await ptGet('pt_storeAccept'), base = Object.assign({}, v && typeof v === 'object' ? v : {});
    Object.keys(ST_ACC_MINE).forEach(k => { const m = ST_ACC_MINE[k], x = base[k]; if (!x || stAccQty(x) < stAccQty(m) || String(x.at || '') < String(m.at || '')) base[k] = m; });
    ST_ACC = base;
  } catch (e) { ST_ACC = ST_ACC || {}; }
  ST_ACC_BUSY = false;
  if (typeof renderFab === 'function') renderFab();
}
/** Pieces of one order + SKU that the cutting master has cut since the cutover and the store has not accepted: they are not issuable yet. */
function stCutHeld(orderNo, sku) { return (stCutHeldMap()[obUC(orderNo) + '|' + obUC(sku)] || 0); }
/* BUILT ONCE PER CHANGE (30 Nov: the UAT froze, "Page Unresponsive"). The map walks every cutting entry and reads a date for each; stCutHeld asks for it once per order line
 * (soAvailLines, bdOrdersFor, bdGuard — thousands of lines), so the screen did 3,000 × a full walk. The map is now kept until its sources change: the cutting
 * array (identity and length), the acceptance records (always replaced, never edited); a checksum of the pieces, re-read at most once a
 * second, catches an entry edited in place. */
const ST_NO_HELD = Object.freeze({});
let ST_HELD = { cut: null, n: -1, acc: null, from: '', sum: 0, at: 0, map: ST_NO_HELD };
const stCutSum = cut => { let t = 0; for (let i = 0; i < cut.length; i++) { const c = cut[i]; t += c ? (parseFloat(c.pieces) || 0) : 0; } return t; };
function stCutHeldMap() {
  if (ST_ACC === null) return ST_NO_HELD;
  const cut = PT.cut, from = ST_CUTOVER_DAY, n = cut ? cut.length : 0, now = Date.now(), h = ST_HELD;
  if (h.cut === cut && h.n === n && h.acc === ST_ACC && h.from === from) {
    if (now - h.at < 1000) return h.map;
    const sum = cut ? stCutSum(cut) : 0;
    h.at = now;
    if (sum === h.sum) return h.map;
  }
  const out = {};
  (cut || []).forEach(c => {
    if (!c || /^TEST-/.test(String(c.orderNo || ''))) return;
    const p = parseFloat(c.pieces) || 0;
    if (!(p > 0)) return;
    const held = Math.max(0, p - stAccQty(ST_ACC[stAccKey('cut/' + (c.id || c._key))]));
    if (!(held > 0)) return;
    const d = ptIsoDate(c.addedAt || c.cutDate) || String(c.addedAt || '').slice(0, 10);
    if (!d || d < from) return;
    const k = obUC(c.orderNo) + '|' + obUC(c.sku); out[k] = (out[k] || 0) + held;
  });
  ST_HELD = { cut, n, acc: ST_ACC, from, sum: cut ? stCutSum(cut) : 0, at: now, map: out };
  return out;
}
/** Did this PPC plan's printed stock already come off the store (the store took it at the plan)? */
const stPlanTookOut = p => !!(ST_MANUAL_ONLY && p && String(p.at || '') >= ST_AUTO_FROM);
/** The flow's movements of the store since ST_AUTO_FROM. */
function stFlowMoves() {
  const out = [];
  if (typeof FLOW_ON === 'undefined' || !FLOW_ON || typeof FLOW === 'undefined' || !FLOW) return out;
  const day = at => ptIsoDate(at) || String(at || '').slice(0, 10);
  const colOf = sku => { let m = {}; try { m = cutSkuOf(sku) || {}; } catch (e) { m = {}; } return String(m.color || '').trim(); };
  /* IN — printed cloth AND printed pieces received on a challan: "Store receive" (Ravi, 24 Nov: "receive krne ke bad vendor order yaha store me
   * dikhne chahiye in out me … cut pcs ho chah running"). The pieces are the same ones "Raw cutting in store" in the flow counts, seen here too. */
  const pcsIn = new Set();
  try {
    flowVlogRows().forEach(r => {
      if (r.test || !(r.qty > 0) || String(r.at || '') < ST_AUTO_FROM) return;
      const pcs = r.unit === 'pcs';
      if (pcs ? !r.sku : (r.unit !== 'm' || !r.fabric)) return;
      /* THE RULE: from the cutover day a receipt counts only as far as the store has accepted it */
      let inQty = r.qty;
      if ((r.day || day(r.at)) >= ST_CUTOVER_DAY) {
        if (ST_ACC === null) { stAccLoad(); return; }
        inQty = stAccQty(ST_ACC[stAccKey(r.key2)]);
        if (!(inQty > 0)) return;
      }
      if (pcs) pcsIn.add(obUC(r.sku));
      out.push({ src: 'printer', id: r.key2, unit: pcs ? 'pcs' : 'm', sku: pcs ? obUC(r.sku) : '', fabric: pcs ? '' : r.fabric, colour: r.colour || '', printer: r.vendor || '',
        printerCode: r.vendorCode || '', challan: r.id || '', orderNo: r.ordNo || '',
        qty: inQty, what: 'Store receive · from ' + (r.vendor || 'the printer') + ' · ' + r.id, date: r.day || day(r.at), at: r.at, who: r.by || '', remark: r.orderNo || '' });
    });
  } catch (e) { /* the challans wait */ }
  /* OUT — pieces given to a karigar, for the SKUs the printers delivered here. An issue takes only what these goods hold (stBalances),
   * so a SKU never delivered through a challan is not pulled onto this shelf. */
  (PT.base || []).forEach(r => {
    const at = String(r.addedAt || '');
    if (!at || at < ST_AUTO_FROM || !pcsIn.has(obUC(r.sku)) || /^TEST-/.test(String(r.orderNo || ''))) return;
    const q = stNum(r.issuePieces);
    if (!(q > 0)) return;
    out.push({ src: 'jobwork', id: 'jw-' + r.id, unit: 'pcs', sku: r.sku, fabric: '', colour: '',
      qty: -q, what: 'Issued to ' + (r.empName || 'a karigar'), date: ptIsoDate(r.issueDate) || day(at), at, who: r.addedBy || '', remark: r.orderNo || '' });
  });
  /* OUT — what each PPC plan took from the store, and what it took per line (for the cutting below) */
  const took = {};
  Object.entries(FLOW.ppc || {}).forEach(([key, p]) => {
    if (!stPlanTookOut(p) || /^TEST-/.test(String(p.orderNo || '')) || (p.route && p.route !== 'inhouse' && p.route !== 'emb')) return;
    const colour = colOf(p.sku), fp = +(p.fabric && p.fabric.fromPrinted) || 0;
    const base = { src: 'plan', date: day(p.at), at: p.at, who: p.by || '', remark: (p.orderNo || '') + ' · ' + (p.sku || '') };
    if (fp > 0) {
      if (p.fabric.printedUnit === 'pcs') {
        let code = ''; try { code = flowPrintWhat({ sku: p.sku, qty: p.qty, orderNo: p.orderNo }, p).code || ''; } catch (e) { code = ''; }
        if (code) out.push(Object.assign({ id: 'plan-' + key, unit: 'pcs', sku: obUC(code), fabric: '', colour: '', qty: -fp, what: 'Taken by the PPC plan' }, base));
      } else if (p.fabric.name) {
        out.push(Object.assign({ id: 'plan-' + key, unit: 'm', sku: '', fabric: p.fabric.name, colour, qty: -fp, what: 'Taken by the PPC plan' }, base));
        took[key] = fp;
      }
    }
    (p.extra || []).forEach((x, j) => { const q = +x.fromPrinted || 0; if (!(q > 0) || !/^Ruffle — /.test(String(x.what || ''))) return;
      out.push(Object.assign({ id: 'plan-' + key + '-x' + j, unit: 'm', sku: '', fabric: String(x.what).replace(/^Ruffle — /, ''), colour, qty: -q, what: 'Taken by the PPC plan (ruffle)' }, base)); });
  });
  /* OUT — the cutting table, for printed cloth. FROM THE CUTOVER DAY the store's own Fabric issue is the OUT (Ravi, 29 Nov: "printed fabric issue kare to cutting data me dikhe ... jo wastage
   * fabric bache wo wapas printed fabric me in kare"): a cutting entry on or after that day takes nothing off the shelf by itself (it would be counted twice), and the waste it left comes back IN. */
  const used = {};
  (PT.cut || []).slice().sort((a, b) => String(a.addedAt || '').localeCompare(String(b.addedAt || ''))).forEach(c => {
    const at = String(c.addedAt || '');
    if (!at || at < ST_AUTO_FROM || /^TEST-/.test(String(c.orderNo || ''))) return;
    const k = stCutting(c);
    const cday = ptIsoDate(c.cutDate) || day(at), afterCut = cday >= ST_CUTOVER_DAY;
    if (afterCut) return;   // the store's own Fabric issue is the OUT
    if (!k.running || !(k.metres > 0) || !k.fabric) return;
    const key = typeof flowKey === 'function' ? flowKey(c.orderNo || '', c.sku || '') : '', p = (FLOW.ppc || {})[key];
    /* PPC sent it to Cutting / Job Work: cut from RFD — unless PPC said the cloth was printed already and is in hand
     * (fabric.noRfd): then it is cut from the printed store, and comes off here. */
    if (p && p.route && p.route !== 'inhouse' && p.route !== 'emb' && !(p.route === 'stitch' && p.fabric && p.fabric.noRfd)) return;
    const covered = Math.max(0, (took[key] || 0) - (used[key] || 0)), fromPlan = Math.min(covered, k.metres);
    used[key] = (used[key] || 0) + fromPlan;
    const q = Math.round((k.metres - fromPlan) * 100) / 100;
    if (!(q > 0)) return;
    out.push({ src: 'cut', id: 'cut-' + c.id, unit: 'm', fabric: k.fabric, colour: k.colour, sku: '', qty: -q,
      what: 'Cut ' + nf(k.pcs) + ' × ' + (c.articleSubtype || c.sku || ''), date: ptIsoDate(c.cutDate) || day(at), at, who: c.addedBy || '', remark: c.orderNo || '' });
  });
  /* IN - the waste of a cutting entered from a Fabric issue, where the cutter chose "Send to Printed Fabric" (Ravi, 29 Nov) */
  (STORE.rows || []).forEach(r => {
    if (!r || !r.cutDone || !r.wasteSend || !(stNum(r.wasteM) > 0) || !r.fabric) return;
    const o = stIssueOrder(r), at = String(r.cutAt || r.at || '');
    out.push({ src: 'waste', id: 'waste-' + (r.id || r._key), unit: 'm', fabric: r.fabric, colour: r.colour || '', sku: '', qty: stNum(r.wasteM), what: 'Left over fabric back from cutting' + (o ? ' · ' + o : ''), date: ptIsoDate(at) || at.slice(0, 10), at, who: r.cutBy || '', remark: o, orderNo: o });
  });
  return out;
}
/** The printed cloth the store has issued for one order line (the Fabric issue's OUT entries), and the waste its cutting has put back. */
let ST_ISSUE_ASKED = false;
/** The order a Fabric issue was for. A row saved before 29 Nov (evening) did not carry it as a field, only in its remark: "Fabric issue · for <article> · <ORDER> · to <who> · <note>". */
const ST_ORD_RE = /^[A-Za-z]{2,5}-\d{6,8}(-[A-Za-z0-9]+)*$/;
function stIssueOrder(r) {
  if (!r) return '';
  if (r.orderNo) return obUC(r.orderNo);
  if (!/^Fabric issue/.test(String(r.remark || ''))) return '';
  const p = String(r.remark).split(' · ').map(x => x.trim()).find(x => ST_ORD_RE.test(x));
  return p ? obUC(p) : '';
}
const stIssueTo = r => String(r.issuedTo || (String(r.remark || '').split(' · ').map(x => x.trim()).find(x => /^to /.test(x)) || '').replace(/^to /, '') || '');
function stIssuedForLine(orderNo, sku) {
  const o = obUC(orderNo), s = obUC(sku), rows = (STORE.rows || []).filter(r => r && r.kind === 'OUT' && r.unit === 'm' && stIssueOrder(r) === o && (!r.forSku || obUC(r.forSku) === s));
  const m = rows.reduce((t, r) => t + stNum(r.qty), 0);
  const waste = rows.filter(r => r.cutDone && r.wasteSend).reduce((t, r) => t + stNum(r.wasteM), 0);   // what went back to Printed Fabric
  return { m: Math.round(m * 100) / 100, rows, waste: Math.round(waste * 100) / 100 };
}
/** The cutting of an issue is entered: kept on the issue row - the pieces, the cloth used, the waste, and whether the waste goes back to Printed Fabric. '' when saved. */
async function stIssueDone(id, info) {
  const i = (STORE.rows || []).findIndex(r => r && (r.id || r._key) === id);
  if (i < 0) return 'That issue is not in the store book any more - press Refresh.';
  const old = STORE.rows[i], next = Object.assign({}, old, info), put = Object.assign({}, next); delete put._key;
  try { await ptPut('pt_storeLedger/' + (old.id || old._key), put); } catch (e) { return 'The store book could not be updated: ' + (e.message || e); }
  STORE.rows = STORE.rows.slice(); STORE.rows[i] = next;
  return '';
}
/** The store book is read once, behind the Cutting Data list, and the list is drawn again. */
function stIssueAsk() {
  if (!STORE.busy && !ST_ISSUE_ASKED && typeof ensureStore === 'function') { ST_ISSUE_ASKED = true; Promise.resolve(ensureStore(false)).then(() => { try { if (typeof FLOW_EMB !== 'undefined' && FLOW_EMB.pcut === 'cut' && typeof flowEmbedRender === 'function') flowEmbedRender('pcut'); } catch (e) { /* the list stays as it is */ } }, () => {}); }
}
/** How many Fabric issues wait to be cut (the number on the To cut tab); '' until the store book is read. */
const stIssuedCount = () => (STORE.rows === null ? '' : String((STORE.rows || []).filter(r => r && r.kind === 'OUT' && r.unit === 'm' && stIssueOrder(r) && !r.cutDone).length));
/** TO CUT (Ravi, 29 Nov: "to cut me sirf ye hi entry aaye ... iske aage hi cutting entry ka option"): the Fabric issues whose cutting has not been entered yet - the cloth the store gave,
 *  against its order - each with Enter cutting. Returns '' when none, or while the store book is being read. */
function stIssuedListHtml() {
  if (STORE.rows === null) { stIssueAsk(); return ''; }
  const list = (STORE.rows || []).filter(r => r && r.kind === 'OUT' && r.unit === 'm' && stIssueOrder(r) && !r.cutDone).sort((a, b) => String(a.at || a.date || '').localeCompare(String(b.at || b.date || ''))).slice(0, 100);
  if (!list.length) return '';
  const tot = Math.round(list.reduce((t, r) => t + stNum(r.qty), 0) * 100) / 100;
  const row = r => { const o = stIssueOrder(r), sku = obUC(r.forSku || ''), id = r.id || r._key, cut = sku && typeof obCutQty === 'function' ? obCutQty(o, sku) : null, ord = sku && typeof obOrderedQty === 'function' ? obOrderedQty(o, sku) : null;
    const art = r.article || (String(r.remark || '').split(' · ').map(x => x.trim()).find(x => /^for /.test(x)) || '').replace(/^for /, '');
    return `<tr><td style="text-align:left;white-space:nowrap">${esc(String(r.date || '').slice(0, 10))}</td><td style="text-align:left"><a href="#" data-ordj="${esc(o)}" style="font-weight:600">${esc(o)}</a>${sku ? `<div class="muted" style="font-size:11.5px">${esc(sku)}${art ? ' · ' + esc(art) : ''}</div>` : (art ? `<div class="muted" style="font-size:11.5px">${esc(art)}</div>` : '')}</td>`
      + `<td style="text-align:left">${esc([r.fabric, r.colour].filter(Boolean).join(' · '))}</td><td class="num"><b>${nf(stNum(r.qty))} m</b></td><td style="text-align:left">${esc(stIssueTo(r))}</td>`
      /* HOW MANY TO CUT, HOW MANY CUT, HOW MANY PENDING (Ravi, 29 Nov), and the waste to send back typed right here */
      + `<td class="num">${ord == null ? '<span class="muted">—</span>' : nf(ord) + ' pcs'}</td><td class="num">${cut == null ? '<span class="muted">—</span>' : nf(cut) + ' pcs'}</td>`
      + `<td class="num">${ord == null || cut == null ? '<span class="muted">—</span>' : `<b style="${ord - cut > 0 ? 'color:#b45309' : 'color:#166534'}">${nf(Math.max(0, ord - cut))} pcs</b>`}</td>`
      + `<td class="num"><input type="number" min="0" step="0.01" data-cdkwaste="${esc(id)}" placeholder="m" title="Left over fabric to send back to Printed Fabric" style="width:90px;padding:4px 8px"></td>`
      + `<td><button type="button" data-cdkissue="${esc(id)}" style="width:auto;padding:4px 12px;font-size:12.5px"${sku ? '' : ' disabled title="This issue was saved before it named the SKU - cut it from the old list"'}>Enter cutting</button></td></tr>`; };
  return `<div class="card" style="padding:10px 14px;margin-top:12px"><div style="font-weight:700;font-size:14px">Fabric from the store · waiting to be cut <span class="muted" style="font-weight:500;font-size:12.5px">· ${nf(list.length)} issue(s) · ${nf(tot)} m — Enter cutting opens the entry with the cloth filled in; the left over fabric can go back to Printed Fabric</span></div>`
    + `<div class="xlwrap" style="margin-top:8px"><table class="xl" style="width:100%"><thead><tr><th style="text-align:left">Date</th><th style="text-align:left">Order · SKU</th><th style="text-align:left">Fabric</th><th>Issued</th><th style="text-align:left">To</th><th>To cut</th><th>Cut so far</th><th>Pending</th><th>Left over fabric (m)</th><th></th></tr></thead><tbody>${list.map(row).join('')}</tbody></table></div></div>`;
}
function stIssuedHtml(orderNo, sku) {
  if (STORE.rows === null) {   // the store book is read once, behind the list, and the list is drawn again
    if (!STORE.busy && !ST_ISSUE_ASKED && typeof ensureStore === 'function') { ST_ISSUE_ASKED = true; Promise.resolve(ensureStore(false)).then(() => { try { if (typeof FLOW_EMB !== 'undefined' && FLOW_EMB.pcut === 'cut' && typeof flowEmbedRender === 'function') flowEmbedRender('pcut'); } catch (e) { /* the list stays as it is */ } }, () => {}); }
    return '';
  }
  const z = stIssuedForLine(orderNo, sku); if (!(z.m > 0)) return '';
  const last = z.rows[z.rows.length - 1] || {}, what = [last.fabric, last.colour].filter(Boolean).join(' · ');
  return `<div style="font-size:11px;color:#166534;margin-top:3px"><b>Fabric came from the store: ${nf(z.m)} m</b>${what ? ' · ' + esc(what) : ''}${last.date ? ' · ' + esc(last.date) : ''}${stIssueTo(last) ? ' · to ' + esc(stIssueTo(last)) : ''}`
    + `<div>This order will be made from it${z.waste > 0 ? ` · left over fabric ${nf(z.waste)} m went back to Printed Fabric` : ' · the left over fabric you enter goes back to Printed Fabric'}</div></div>`;
}
function stMoves() {
  const start = stStart();
  const out = [];
  const day = at => ptIsoDate(at) || String(at || '').slice(0, 10);
  (STORE.rows || []).forEach(r => {
    if (!r) return;
    const q = stNum(r.qty);
    if (!q) return;
    const ret = r.kind === 'RETURN';
    out.push({ src: 'typed', kind: r.kind, id: r.id || r._key, unit: r.unit === 'm' ? 'm' : 'pcs', sku: r.sku || '', fabric: r.fabric || '', colour: r.colour || '',
      qty: r.kind === 'OUT' || ret ? -Math.abs(q) : (r.kind === 'ADJUST' ? q : Math.abs(q)),
      what: r.kind === 'OPENING' ? 'Opening stock' : ret ? 'Returned to ' + (r.printer || 'the printer') + (r.challan ? ' · ' + r.challan : '') : r.kind === 'OUT' ? 'Taken out by hand' : r.kind === 'ADJUST' ? 'Correction' : 'Taken in by hand',
      date: r.date || day(r.at), at: r.at || '', who: r.by || '',
      remark: ret ? [r.orderNo, r.reason].filter(Boolean).join(' · ') : (r.remark || ''),
      printer: r.printer || '', orderNo: r.orderNo || '', ref: r.ref || '' });
  });
  /* BY HAND ONLY (Ravi, 14 Oct: "bas store stock balance rahega jo batayega ki mere pas printed fabric kitna pada h jise me
   * manually chadaunga"). The store is what is typed — opening, in, out, correction — and nothing else: the printers'
   * deliveries, the cutting table and the karigar issues no longer move it. PPC's "printed stock in the store" reads the
   * same figure. ST_MANUAL_ONLY = false brings the computed movements back. */
  if (ST_MANUAL_ONLY) return out.concat(stFlowMoves()).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  /* NO OPENING STOCK IS NOT A REASON TO RECORD NOTHING. Without one, the register still holds
   * everything that has moved — it simply is not the shelf yet, and the screen says so. Movements
   * before the opening stock ARE dropped, because the opening figure already contains them. */
  /* THE PRINTERS' GOODS ARE COUNTED FROM THEIR FIRST DELIVERY ON RECORD (2026-09-26). The 22 Sep start left 29 pieces
   * delivered the week before uncounted, and every issue after it read as a hole. With an opening stock typed, what
   * came before it is still dropped — the opening figure already holds it. */
  const from = start || '';
  /* ---- what the printers sent ---- */
  voLogRows().forEach(r => {
    const at = String((r.ok && r.ok.at) || r.at || '');
    if (!at || at <= from) return;
    const q = r.ok ? stNum(r.ok.qty) : stNum(r.qty);
    if (!(q > 0)) return;
    out.push({ src: 'printer', id: r.key2, checkKey: r.key2, unit: r.unit, sku: r.sku, fabric: r.fabric, colour: r.colour || '', printer: r.vendor || '',
      qty: q, what: 'From ' + r.vendor + (r.ok ? ' · accepted' : ' · as sent'), date: r.day || day(at), at, who: (r.ok && r.ok.by) || r.by || '', remark: r.orderNo || '' });
  });
  /* ---- the cutting table ---- */
  (PT.cut || []).forEach(c => {
    const at = String(c.addedAt || '');
    if (!at || at <= from) return;
    const k = stCutting(c);
    if (k.running && k.metres > 0 && k.fabric) {
      out.push({ src: 'cut', id: 'cut-' + c.id, unit: 'm', fabric: k.fabric, colour: k.colour, sku: '',
        qty: -k.metres, what: 'Cut ' + nf(k.pcs) + ' × ' + (c.articleSubtype || c.sku || ''), date: ptIsoDate(c.cutDate) || day(at), at, who: c.addedBy || '', remark: c.orderNo || '' });
      out.push({ src: 'cut', id: 'cutp-' + c.id, unit: 'pcs', sku: c.sku, fabric: '', colour: '',
        qty: k.pcs, what: 'Cut from ' + k.fabric, date: ptIsoDate(c.cutDate) || day(at), at, who: c.addedBy || '', remark: c.orderNo || '' });
    }
    if (k.waste > 0 && k.fabric) {
      out.push({ src: 'waste', id: 'waste-' + c.id, unit: 'm', fabric: k.fabric, colour: k.colour, sku: '',
        qty: k.waste, what: 'Left over fabric back from cutting' + (k.wasteWidth > 0 ? ' · ' + nf(k.wasteWidth) + '" wide' : ''),
        date: ptIsoDate(c.cutDate) || day(at), at, who: c.addedBy || '', remark: c.orderNo || '' });
    }
  });
  /* ---- pieces given to a karigar ---- */
  (PT.base || []).forEach(r => {
    const at = String(r.addedAt || '');
    if (!at || at <= from) return;
    const q = stNum(r.issuePieces);
    if (!(q > 0)) return;
    out.push({ src: 'jobwork', id: 'jw-' + r.id, unit: 'pcs', sku: r.sku, fabric: '', colour: '',
      qty: -q, what: 'Issued to ' + (r.empName || 'a karigar'), date: ptIsoDate(r.issueDate) || day(at), at, who: r.addedBy || '', remark: r.orderNo || '' });
  });
  return out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

/** One line per thing that has moved, with where it came from and where it went, source by source. */
function stBalances(moves) {
  const by = new Map();
  (moves || []).forEach(mv => {
    const k = stKey(mv);
    let e = by.get(k);
    if (!e) { e = { key: k, unit: mv.unit, sku: mv.sku, fabric: mv.fabric, colour: mv.colour, name: stName(mv), inQty: 0, outQty: 0, qty: 0, n: 0, last: '',
      fromPrinter: 0, cutIn: 0, cutOut: 0, issued: 0, typed: 0, beyond: 0, printers: new Set() }; by.set(k, e); }
    e.n++;
    if (mv.qty >= 0) e.inQty += mv.qty; else if (mv.src !== 'jobwork' && mv.src !== 'cut') e.outQty += -mv.qty;
    /* AN ISSUE TAKES ONLY WHAT THE PRINTERS' GOODS HOLD. Pieces given to a karigar beyond that came from somewhere
     * else — older stock, or the same SKU cut and stitched from white in-house — and are counted as "beyond", never
     * as a shelf below zero. Movements arrive oldest first, so an issue before the first delivery is all beyond. A
     * figure somebody typed (opening, out by hand, correction) goes exactly where it was typed. */
    if (mv.qty < 0 && (mv.src === 'jobwork' || mv.src === 'cut')) {
      const take = Math.min(-mv.qty, Math.max(0, e.qty));
      e.qty -= take; e.outQty += take; e.beyond += (-mv.qty - take);   /* Out is what really left the shelf; the rest was never on it */
    } else e.qty += mv.qty;
    if (mv.kind === 'RETURN') e.returned = (e.returned || 0) - mv.qty;   /* sent back to a printer — part of Out, shown on its own */
    if (mv.src === 'printer') { e.fromPrinter += mv.qty; if (mv.printer) e.printers.add(mv.printer); }
    else if (mv.src === 'cut') { if (mv.qty >= 0) e.cutIn += mv.qty; else e.cutOut += -mv.qty; }
    else if (mv.src === 'waste') e.cutIn += mv.qty;
    else if (mv.src === 'jobwork') e.issued += -mv.qty;
    else if (mv.src === 'typed') e.typed += mv.qty;
    else if (mv.src === 'plan') e.planOut = (e.planOut || 0) - mv.qty;
    if (String(mv.at) > e.last) e.last = String(mv.at);
    if (!e.sku && mv.sku) e.sku = mv.sku;
  });
  const r2 = v => Math.round(v * 100) / 100;
  return [...by.values()].map(e => Object.assign(e, { qty: r2(e.qty), inQty: r2(e.inQty), outQty: r2(e.outQty),
      returned: r2(e.returned || 0), fromPrinter: r2(e.fromPrinter), cutIn: r2(e.cutIn), cutOut: r2(e.cutOut), issued: r2(e.issued), typed: r2(e.typed), beyond: r2(e.beyond), printers: [...e.printers] }))
    .sort((a, b) => a.unit.localeCompare(b.unit) || a.name.localeCompare(b.name));
}
/**
 * One row of the All tab (the shelf), as the six columns Ravi asked for. b is a store balance (inventory/store.js stBalances).
 * IN Stock = on the shelf now · Received = everything that came in (typed in, or received on a challan) · Issued = everything that left except what
 * went back to a printer (shown apart as Returned) — so Received − Issued − Returned = IN Stock. Cloth has no SKU, so its SKU is blank.
 */
function stAllRow(b) {
  const r2 = v => Math.round((+v || 0) * 100) / 100, pcs = b.unit === 'pcs', returned = r2(b.returned);
  return { key: b.key, unit: pcs ? 'pcs' : 'm', sku: pcs ? String(b.sku || '') : '', item: b.name, last: b.last || '',
    inStock: r2(b.qty), received: r2(b.inQty), issued: r2((+b.outQty || 0) - returned), returned };
}

/**
 * THE STORE IS WHAT CAME FROM THE PRINTERS (Ravi, 2026-09-26: "sirf printer se aaye maal ka hisab kitab"). An item that
 * no printer ever delivered — pieces issued to karigars out of older or in-house stock, cloth cut that never arrived
 * here — is not on this shelf. Counted apart, so it is not a hole in the balance and not a secret either. A line
 * somebody typed in by hand (opening, in, correction) is the shelf by definition.
 */
const stFromPrinter = b => !!b && (b.fromPrinter > 0 || b.typed !== 0 || (b.n > 0 && b.inQty === 0 && b.outQty === 0));
const stNotFromPrinter = bal => (bal || []).filter(b => !stFromPrinter(b));

/** A printer's delivery the store has not put eyes on yet. */
const stChecked = key => !!((STORE.checks || {})[key]);
const stToCheck = moves => (moves || []).filter(mv => mv.src === 'printer' && !stChecked(mv.checkKey));
async function stCheckSet(key, on) {
  if (!ptCanEdit()) return PT_NO_EDIT;
  const rec = on ? { by: ME.email, at: new Date().toISOString() } : null;
  try { await ptPut('pt_storeChecks/' + String(key).replace(/\//g, '__'), rec); }
  catch (e) { return 'Not saved: ' + (e.message || e); }
  STORE.checks = Object.assign({}, STORE.checks || {});
  if (on) STORE.checks[key] = rec; else delete STORE.checks[key];
  return '';
}

/* ---- typing one in ---- */
const ST_KINDS = [['OPENING', 'Opening stock — what is on the shelf today'], ['IN', 'Taken in by hand'],
  ['OUT', 'Taken out by hand'], ['ADJUST', 'Correction (+ or −)']];

async function stSave(rec) {
  if (!ptCanEdit()) return PT_NO_EDIT;
  const kind = String(rec.kind || '').trim();
  if (!ST_KINDS.some(k => k[0] === kind)) return 'Pick what this entry is.';
  const unit = rec.unit === 'm' ? 'm' : 'pcs';
  const qty = parseFloat(rec.qty);
  if (!isFinite(qty) || (kind !== 'ADJUST' && qty <= 0)) return unit === 'pcs' ? 'How many pieces?' : 'How many metres?';
  if (kind === 'ADJUST' && qty === 0) return 'A correction of nothing is not a correction.';
  /* EDITING (29 Nov → 7 Dec): rec.id names an entry already in the store book — overwrite it in place
   * instead of adding a new one, and keep who first typed it and when (editedBy/editedAt instead). */
  const old = rec.id ? (STORE.rows || []).find(x => x && (x.id === rec.id || x._key === rec.id)) : null;
  const row = { id: rec.id || 'st_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), kind, unit, qty,
    sku: '', fabric: '', colour: String(rec.colour || '').trim(), date: String(rec.date || '').trim() || attToday(),
    remark: String(rec.remark || '').trim(), by: old ? old.by : ME.email, at: old ? old.at : new Date().toISOString() };
  if (old) { row.editedBy = ME.email; row.editedAt = new Date().toISOString(); }
  /* A Fabric issue names the order line it is for (29 Nov): Cutting Data shows the cloth against that line. */
  if (rec.orderNo) { row.orderNo = String(rec.orderNo).trim(); row.forSku = obUC(rec.forSku || ''); row.article = String(rec.article || '').trim(); row.issuedTo = String(rec.issuedTo || '').trim(); }
  if (unit === 'pcs') {
    row.sku = obUC(rec.sku);
    if (!row.sku) return 'Which SKU?';
    const m = mdbOf(row.sku);
    if (!m) return `SKU ${row.sku} is not in the master database.`;
    if (Math.round(qty) !== qty) return 'Pieces have to be a whole number.';
    row.colour = m.color || row.colour;
  } else {
    row.fabric = String(rec.fabric || '').trim();
    if (!row.fabric) return 'Which fabric?';
  }
  try { await ptPut('pt_storeLedger/' + row.id, row); }
  catch (e) { return 'Not saved: ' + (e.message || e); }
  STORE.rows = (STORE.rows || []).concat([Object.assign({ _key: row.id }, row)]);
  return '';
}

function stEntryOpen(pre) {
  if (!ptCanEdit()) { $('fbMsg').className = 'err'; $('fbMsg').textContent = PT_NO_EDIT; return; }
  pre = pre && typeof pre === 'object' && !pre.target ? pre : {};
  const editId = pre.id || '', backKey = pre.editReturnKey || '';
  const fabrics = [...new Set((FAB.rows || []).map(r => String(r.fabricType || '').trim()).concat(cutFabrics()).filter(Boolean))].sort();
  /* EDIT (7 Dec, Ravi: "mujhe edit ka option chahiye yadi koi article wrong chala gya h") — the same form, opened
   * with an existing typed entry's fields filled in; saving overwrites that entry instead of adding a new one. */
  ptOpenDialog({
    title: editId ? 'Edit store entry' : 'Store entry',
    subtitle: editId ? 'Correct what was typed — fabric, colour, quantity or anything else wrong' : 'What is on the shelf, and anything the registers cannot know',
    note: ST_MANUAL_ONLY
      ? 'Printed cloth goes in by fabric and colour (metres), printed pieces by SKU. Typed here: opening stock, printed fabric '
        + 'in, printed fabric out, or a correction. Since 16 Oct the flow also moves it by itself — printed cloth received on a '
        + 'challan comes in; a PPC plan or a cutting entry that takes it goes out — so do not type those again.'
      : 'Pieces go in by SKU, cloth by fabric and colour. What the printers send, what cutting takes and what '
        + 'is issued to karigars is counted on its own — those are not typed here.',
    fields: [
      { key: 'kind', label: 'What this is', type: 'select', value: pre.kind || 'OPENING', options: ST_KINDS },
      { key: 'unit', label: 'Pieces or cloth', type: 'select', value: pre.unit || (ST_MANUAL_ONLY ? 'm' : 'pcs'), options: [['pcs', 'Pieces (by SKU)'], ['m', 'Cloth (metres)']] },
      { key: 'sku', label: 'SKU (for pieces)', value: pre.sku || '', list: (PTG.mdb || []).slice(0, 4000).map(r => r.sku) },
      { key: 'fabric', label: 'Fabric (for cloth)', value: pre.fabric || '', list: fabrics },
      { key: 'colour', label: 'Colour (for cloth)', value: pre.colour || '' },
      { key: 'qty', label: 'How many', type: 'number', step: '0.01', value: pre.qty == null ? '' : pre.qty },
      { key: 'date', label: 'Date', type: 'date', value: pre.date || attToday() },
      { key: 'remark', label: 'Remark', value: pre.remark || '', span: true },
    ],
    memory: editId ? '' : 'storeEntry',  // an edit never prefills from (or overwrites) the "last entry typed" memory
    saveLabel: editId ? 'Save changes' : 'Save entry',
    onSave: async v => {
      /* ONE NUMBER, DATE AND BIG-FIGURE RULE (switch lineHold): a correction may be minus; nothing else caps this figure, so a big one is asked about */
      if (lineHoldOn()) {
        const u = v.unit === 'm' ? 'm' : 'pcs', why = (v.kind === 'ADJUST' ? '' : ptNumErr(v.qty, 'How many', u)) || ptDateErr(v.date, 'Date', 'done');
        if (why) return why;
        const big = ptNumBig(Math.abs(parseFloat(v.qty)), 'How many', u);
        if (big && !confirm(big)) return 'Not saved — change the figure, then save.';
      }
      const id = editId || (lineHoldOn() ? lineHoldDraftId(SO_DRAFTS, 'st_', v) : '');
      const err = await stSave(id ? Object.assign({}, v, { id }) : v);
      if (!err) { if (id && !editId) lineHoldDraftDone(SO_DRAFTS, id); renderFab(); if (editId && backKey) setTimeout(() => stEntriesOpen(backKey), 0); }
      return err;
    },
    onCancel: editId && backKey ? () => stEntriesOpen(backKey) : undefined,
  });
}

/* ---- the opening stock, a sheet at a time ---- */
const ST_COLS = ['Pieces or cloth', 'SKU', 'Fabric', 'Colour', 'Quantity', 'Remark'];
function stSheetEntries(grid) {
  if (!grid || !grid.length) return { err: 'The file is empty.' };
  const hi = grid.findIndex(r => (r || []).some(c => /^quantity$|^qty$/i.test(String(c || '').trim())));
  if (hi < 0) return { err: 'The file needs a Quantity column (and SKU for pieces, or Fabric and Colour for cloth).' };
  const head = grid[hi].map(h => String(h || '').trim().toLowerCase());
  const ix = n => head.findIndex(h => n.includes(h));
  const at = { unit: ix(['pieces or cloth', 'unit', 'type']), sku: ix(['sku']), fabric: ix(['fabric']), colour: ix(['colour', 'color']),
    qty: ix(['quantity', 'qty']), remark: ix(['remark', 'remarks']) };
  const entries = [], bad = [];
  grid.slice(hi + 1).forEach((r, k) => {
    const g = i => (i < 0 ? '' : String((r || [])[i] == null ? '' : r[i]).trim());
    if (!(r || []).some(c => String(c || '').trim())) return;
    const line = hi + k + 2;
    const sku = g(at.sku), fabric = g(at.fabric);
    const unit = /^(m|metre|meters|metres|cloth|fabric)$/i.test(g(at.unit)) ? 'm' : (g(at.unit) ? 'pcs' : (sku ? 'pcs' : 'm'));
    const qty = parseFloat(g(at.qty));
    if (!isFinite(qty) || qty <= 0) { bad.push(`line ${line}: "${g(at.qty)}" is not a quantity`); return; }
    entries.push({ line, unit, sku, fabric, colour: g(at.colour), qty, remark: g(at.remark) });
  });
  return { entries, bad };
}
function stSheetPlan(entries) {
  const ok = [], bad = [];
  (entries || []).forEach(e => {
    if (e.unit === 'pcs') {
      if (!obUC(e.sku)) { bad.push(`line ${e.line}: no SKU`); return; }
      if (!mdbOf(e.sku)) { bad.push(`line ${e.line}: ${obUC(e.sku)} is not in the master database`); return; }
      if (Math.round(e.qty) !== e.qty) { bad.push(`line ${e.line}: ${obUC(e.sku)} — pieces have to be whole`); return; }
    } else if (!String(e.fabric || '').trim()) { bad.push(`line ${e.line}: no fabric`); return; }
    ok.push(e);
  });
  return { ok, bad };
}
async function stSheetRun(list) {
  if (!ptCanEdit()) return PT_NO_EDIT;
  const now = new Date().toISOString(), t = Date.now().toString(36), patch = {}, added = [];
  (list || []).forEach((e, i) => {
    const id = 'st_' + t + '_' + String(i).padStart(4, '0');
    const row = { id, kind: 'OPENING', unit: e.unit, qty: e.qty, sku: e.unit === 'pcs' ? obUC(e.sku) : '',
      fabric: e.unit === 'm' ? String(e.fabric).trim() : '', colour: String(e.colour || '').trim(),
      date: attToday(), remark: e.remark || 'Opening stock', by: ME.email, at: now };
    patch['pt_storeLedger/' + id] = row;
    added.push(Object.assign({ _key: id }, row));
  });
  if (!added.length) return 'Nothing to write.';
  try { await ptPatch(patch); } catch (e) { return 'Not saved: ' + (e.message || e); }
  STORE.rows = (STORE.rows || []).concat(added);
  return '';
}

/* ---- the screens ---- */
/* THE STORE, TYPED BY HAND (Ravi, 14 Oct). One line per printed cloth (fabric + colour, in metres) or printed piece (SKU):
 * what was typed in, typed out, and what is left. "+ Store entry" adds opening stock, In, Out or a correction.
 * THE PAGE (25 Nov): the totals, then quick filters (cloth, pieces, below zero, returned), then the whole list in one go — it was
 * 50 items a page for an hour, and the store asked for the complete list back (25 Nov). What went back to a printer has its own column and total.
 * Receiving what a printer sent is done on the Vendor Orders screen only; the list that stood here is gone (25 Nov). */
const ST_PICKS = [['all', 'All'], ['m', 'Cloth (m)'], ['pcs', 'Pieces'], ['neg', 'Below zero'], ['ret', 'Returned'], ['noord', 'No open order']];
const stPickHas = (b, pick) => (pick === 'm' || pick === 'pcs' ? b.unit === pick : pick === 'neg' ? b.qty < 0 : pick === 'ret' ? b.returned > 0 : pick === 'noord' ? !!b.noOrder : true);
/** PRINTED CLOTH NO OPEN ORDER NEEDS (Ravi, 29 Nov: "kitna fabric pada jinka order open nahi h"). A cloth (fabric + colour) on the shelf is flagged when no open order line is for any
 *  SKU whose master row uses that cloth (the same match the Fabric issue uses to offer its orders). Marked on each balance as b.noOrder; null when the order book is not read yet. */
function stMarkNoOrder(all) {
  const open = new Set();
  (typeof ordLines === 'function' ? ordLines() : []).forEach(l => { if (l && l.open && !l.shopDoneAt && l.qty > 0 && !/^TEST-/.test(String(l.orderNo || ''))) open.add(obUC(l.sku)); });
  if (!open.size || typeof soFabSame !== 'function' || typeof soColKey !== 'function') { all.forEach(b => { b.noOrder = false; }); return null; }
  const mrows = [].concat(Array.isArray(PTG.mdb) ? PTG.mdb : [], (typeof MDBX !== 'undefined' && MDBX && Array.isArray(MDBX.custom)) ? MDBX.custom : []).filter(m => m && m.sku && open.has(obUC(m.sku)));
  let n = 0, metres = 0;
  all.forEach(b => {
    b.noOrder = false;
    if (b.unit !== 'm' || !(b.qty > 0.001)) return;
    const c = soColKey(b.colour);
    const has = mrows.some(m => (!c || soColKey(m.color) === c) && [m.fabric, m.ruffleFabric, m.pipingFabric].some(x => x && soFabSame(b.fabric, x)));
    if (!has) { b.noOrder = true; n++; metres += b.qty; }
  });
  return { n, metres: Math.round(metres * 10) / 10 };
}
function renderStoreHand() {
  const f = fabFilters();
  const moves = stMoves().filter(mv => (!f.q || [stName(mv), mv.what, mv.remark, mv.who].join(' ').toLowerCase().includes(f.q))
    && (!f.d1 || String(mv.date || '') >= f.d1) && (!f.d2 || String(mv.date || '') <= f.d2));
  const all = stBalances(moves).slice().sort((a, b) => (a.unit === b.unit ? 0 : a.unit === 'm' ? -1 : 1) || String(a.name).localeCompare(String(b.name)));
  const noOrd = stMarkNoOrder(all);
  const pick = ST_PICKS.some(p => p[0] === STORE.pick) ? STORE.pick : 'all';
  const bal = all.filter(b => stPickHas(b, pick));
  const met = all.filter(b => b.unit === 'm'), pcs = all.filter(b => b.unit === 'pcs');
  const sum = (l, k) => Math.round(l.reduce((a, b) => a + b[k], 0) * 10) / 10;
  const backM = sum(met, 'returned'), backP = sum(pcs, 'returned');
  const back = [backM ? nf(backM) + ' m' : '', backP ? nf(backP) + ' pcs' : ''].filter(Boolean).join(' · ');
  $('fbKpis').innerHTML = `<div class="kpi" style="flex-basis:100%">
    <div class="kpihead"><span class="kpiname">Printed fabric in store — by hand, and from the production flow since 1 Dec</span>
      <span class="kpiwhen">read live${STORE.at ? ' · ' + esc(STORE.at) : ''}</span></div>
    <div class="metrics">
      <div class="metric"><div class="v"${sum(met, 'qty') < 0 ? ' style="color:var(--bad)"' : ''}>${nf(sum(met, 'qty'))}</div><div class="l">Printed cloth in store (m)</div><div class="l muted">${nf(met.length)} fabric &amp; colour</div></div>
      <div class="metric"><div class="v"${sum(pcs, 'qty') < 0 ? ' style="color:var(--bad)"' : ''}>${nf(sum(pcs, 'qty'))}</div><div class="l">Printed pieces in store</div><div class="l muted">${nf(pcs.length)} SKU(s)</div></div>
      <div class="metric"><div class="v"${back ? ' style="color:#b45309"' : ''}>${back || '—'}</div><div class="l">Returned to printers</div></div>
      <div class="metric" data-st-pick="noord" style="cursor:pointer" title="Printed cloth on the shelf that no open order needs: no open order line is for a SKU whose master row uses that fabric and colour. Click to show only these."><div class="v"${noOrd && noOrd.n ? ' style="color:#b45309"' : ''}>${noOrd ? nf(noOrd.metres) + ' m' : '…'}</div><div class="l">Cloth with no open order</div><div class="l muted">${noOrd ? nf(noOrd.n) + ' fabric &amp; colour' : 'order book not read yet'}</div></div>
      <div class="metric"><div class="v">${nf(moves.length)}</div><div class="l">Entries</div></div>
    </div>
    <div class="seg" style="margin-top:10px;flex-wrap:wrap" role="group" aria-label="Show which items">${ST_PICKS.map(p =>
      `<button type="button" class="segbtn${p[0] === pick ? ' on' : ''}" data-st-pick="${p[0]}">${p[1]} <span class="muted">${nf(all.filter(b => stPickHas(b, p[0])).length)}</span></button>`).join('')}</div></div>`;
  FAB.shown = bal;
  $('fbMsg').className = STORE.err ? 'err' : 'muted';
  $('fbMsg').title = 'The balance is the sum of what was typed by hand and, since 1 Dec, what the production flow moved: printed cloth received on a challan (in), PPC plans and cutting entries that take it (out). Never a stored figure.';
  $('fbMsg').textContent = (bal.length ? `${nf(bal.length)} item(s)` : all.length ? 'No item under this filter' : 'Nothing entered yet')
    + ' · typed by hand, plus since 1 Dec by itself: in when printed cloth is received on a challan, out when a PPC plan or a cutting entry takes it'
    + (STORE.err ? ' · ' + STORE.err : '');
  if (!all.length) { ptEmpty('fbTable', 'Nothing in the store yet — press "+ Store entry" to add the printed fabric you have.'); return; }
  if (!bal.length) { ptEmpty('fbTable', 'No item under this filter — press "All" to see every item.'); return; }
  /* THE SHELF AS RAVI DREW IT (29 Nov, his Excel: SKU · Picture · Item · IN Stock · Issued · Received). IN Stock is what is on the shelf now, Received
   * is everything that came in (typed in, or received on a challan), Issued is everything that left except what went back to a printer — that is
   * said under the figure, so no number is lost: Received − Issued − Returned = IN Stock. Cloth has no SKU; the Item says what it is. The entries of
   * the item (return to a printer, delete one typed by hand) are one click away, under the Item. */
  const cols = ['SKU', 'Picture', 'Item', 'IN Stock', 'Issued', 'Received', 'Action'];
  const head = '<thead><tr>' + cols.map((h, i) => `<th${i === 0 ? ' class="frz"' : ([3, 4, 5].indexOf(i) >= 0 ? ' class="num"' : '')}>${h}</th>`).join('') + '</tr></thead>';
  const drawn = bal;
  const z = v => (v ? nf(Math.round(v * 100) / 100) : '<span class="muted">—</span>');
  $('fbTable').innerHTML = head + '<tbody>' + drawn.map(b => { const r = stAllRow(b), out = b.outQty - b.returned; return '<tr>'
    + `<td class="frz" style="text-align:left;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px">${r.sku ? esc(r.sku) : (r.unit === 'm' && typeof soFabSkuCell === 'function' ? soFabSkuCell(b) : '<span class="muted">—</span>')}</td>`
    + `<td style="width:60px">${r.unit === 'pcs' ? ptImgSpan(r.sku, 44) : (typeof soFabPicCell === 'function' ? soFabPicCell(b) : '')}</td>`
    + `<td style="text-align:left"><b>${esc(r.item)}</b> <span class="muted" style="font-size:11px">${r.unit === 'pcs' ? 'pieces' : 'cloth (m)'}</span>`
    + `<div class="muted" style="font-size:11.5px">last entry ${esc(ptIsoDate(r.last) || '—')} · <button type="button" class="ghost" data-st-ent="${esc(r.key)}" title="Every entry of this item — return goods to the printer, or delete one typed by hand" style="width:auto;padding:1px 10px;font-size:11.5px">View ${nf(b.n)} entr${b.n === 1 ? 'y' : 'ies'}</button></div></td>`
    + `<td class="num" style="font-weight:700${r.inStock < 0 ? ';color:var(--bad)' : ''}" title="Received − Issued − Returned"${r.inStock < 0 ? ' data-neg="1"' : ''}>${nf(r.inStock)}</td>`
    + `<td class="num" style="color:var(--bad)" title="${esc('PPC plans: ' + nf(b.planOut || 0) + ' · cutting: ' + nf(b.cutOut || 0) + ' · typed out: ' + nf(Math.max(0, out - (b.planOut || 0) - (b.cutOut || 0))))}">${z(r.issued)}${r.returned ? `<div style="font-size:11px;color:#b45309;white-space:nowrap" title="Sent back to the printer it came from">${nf(r.returned)} returned</div>` : ''}</td>`
    + `<td class="num" style="color:#166534" title="${esc('typed in: ' + nf(Math.max(0, b.inQty - (b.fromPrinter || 0))) + ' · received on challans: ' + nf(b.fromPrinter || 0))}">${z(r.received)}</td>`
    + `<td style="white-space:nowrap">${ptCanEdit() ? (r.unit === 'm' ? `<button type="button" class="ghost" data-so-fab="${esc(r.key)}" style="width:auto;padding:5px 14px" title="Issue this printed cloth out of the store">Issue</button>`
      : `<button type="button" class="ghost" data-so-pcs="${esc(r.sku)}" style="width:auto;padding:5px 14px" title="Issue these pieces to a karigar">Issue</button>`) : ''}</td></tr>`; }).join('') + '</tbody>';
  ptImgFill(drawn.filter(b => b.unit === 'pcs').map(b => b.sku).filter(Boolean), false, ptIfTab('fab', ptImgPatch));
}

/* DELETE A STORE ENTRY (Ravi, 15 Nov: "store entry fabric entry ko delete kar saku"). The Entries figure opens every entry of the item;
 * one typed by hand (opening, in, out, correction — pt_storeLedger) has a Delete button, which removes it through ptDelete, so a copy
 * goes to the recycle bin first. What the production flow moved (challans, PPC plans, cutting) is shown but is not deleted here —
 * it follows its own entry. */
function stEntriesOpen(key) {
  const list = stMoves().filter(mv => stKey(mv) === key).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  if (!list.length) return;
  const can = ptCanEdit(), q = v => nf(Math.round(v * 100) / 100), u = list[0].unit === 'pcs' ? 'pcs' : 'm';
  const src = { typed: 'typed by hand', plan: 'PPC plan', cut: 'cutting', printer: 'challan', challan: 'challan', waste: 'cutting left over', jobwork: 'job work' };
  /* THE HISTORY (Ravi, 24 Nov): what came in, what went out, what went back to a printer, and what is left — like the fabric stock history. */
  const came = list.filter(mv => mv.qty > 0).reduce((a, mv) => a + mv.qty, 0), back = list.filter(mv => mv.kind === 'RETURN').reduce((a, mv) => a - mv.qty, 0);
  const went = list.filter(mv => mv.qty < 0 && mv.kind !== 'RETURN').reduce((a, mv) => a - mv.qty, 0);
  const tile = (l, v, c) => `<div style="flex:1 1 120px;border:1px solid var(--line);border-radius:10px;padding:7px 10px"><div class="muted" style="font-size:11px">${l}</div><div style="font-size:18px;font-weight:700${c ? ';color:' + c : ''}">${q(v)}</div></div>`;
  const tiles = '<div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px">' + tile('Came in', came, '#166534') + tile('Went out', went, 'var(--bad)')
    + tile('Returned to printers', back, back > 0 ? '#b45309' : '') + tile('On the shelf', came - went - back) + '</div>';
  /* One word in front of each entry says what it is, so the eye finds the receipts (the only lines that can go back). */
  const tag = mv => (mv.kind === 'RETURN' ? '<span class="pill pill-low">Returned</span>' : mv.src === 'printer' ? '<span class="pill pill-ok">Received</span>'
    : mv.qty < 0 ? '<span class="pill pill-out">Out</span>' : '<span class="pill pill-ok">In</span>');
  const act = mv => {
    if (!can) return '';
    if (mv.src === 'typed' && mv.id && mv.kind !== 'RETURN') return `<button class="ghost" data-st-edit="${esc(mv.id)}" data-st-key="${esc(key)}" style="width:auto;padding:2px 10px;font-size:12px;margin-right:4px">Edit</button>`
      + `<button class="ghost" data-st-del="${esc(mv.id)}" data-st-key="${esc(key)}" style="width:auto;padding:2px 10px;font-size:12px;color:var(--bad)">Delete</button>`;
    if (mv.kind === 'RETURN' && mv.id) return `<button class="ghost" data-st-del="${esc(mv.id)}" data-st-key="${esc(key)}" title="Entered by mistake? Take this return back — the goods count on the shelf again" style="width:auto;padding:2px 10px;font-size:12px;color:var(--bad)">Undo return</button>`;
    const left = mv.src === 'printer' && mv.printer ? stReturnLeft(mv) : 0;
    return left > 0 ? `<button class="ghost" data-st-ret="${esc(mv.id)}" title="${esc('Send back to ' + mv.printer + ' — you choose how much, up to ' + q(left) + ' ' + u)}" style="width:auto;padding:2px 10px;font-size:12px;color:#b45309">Return</button>` : '';
  };
  /* Under a receipt: how much of it can still go back, or that all of it has. */
  const still = mv => { if (mv.src !== 'printer' || !mv.printer) return ''; const left = stReturnLeft(mv);
    return `<div class="muted" style="font-size:11px">${left > 0 ? (left < mv.qty ? q(left) + ' ' + u + ' of this receipt can still go back' : '') : 'all of this receipt went back'}</div>`; };
  ptOpenDialog({
    title: 'Entries — ' + stName(list[0]),
    subtitle: nf(list.length) + ' entr' + (list.length === 1 ? 'y' : 'ies') + ' · newest first' + (can ? ' · Return sends goods back to the printer they came from · an entry typed by hand can be deleted (it goes to the recycle bin)' : ''),
    wide: true,
    html: tiles + '<div style="max-height:60vh;overflow:auto"><table class="xl" style="font-size:12.5px"><thead><tr><th style="text-align:left">Date</th><th style="text-align:left">What</th>'
      + '<th class="num">Qty</th><th style="text-align:left">From</th><th style="text-align:left">By</th><th style="text-align:left">Remark</th><th></th></tr></thead><tbody>'
      + list.map(mv => '<tr>'
        + `<td style="white-space:nowrap">${esc(mv.date || '')}</td><td style="text-align:left">${tag(mv)} ${esc(mv.what || '')}${still(mv)}</td>`
        + `<td class="num" style="font-weight:700;color:${mv.kind === 'RETURN' ? '#b45309' : mv.qty < 0 ? 'var(--bad)' : '#166534'}">${mv.qty > 0 ? '+' : ''}${q(mv.qty)}</td>`
        + `<td style="text-align:left" class="muted">${esc(mv.kind === 'RETURN' ? 'returned to printer' : (src[mv.src] || mv.src || ''))}</td>`
        + `<td style="text-align:left">${esc(String(mv.who || '').split('@')[0])}</td><td style="text-align:left">${esc(mv.remark || '')}</td>`
        + `<td style="white-space:nowrap">${act(mv)}</td></tr>`).join('')
      + '</tbody></table></div>',
  });
}
/* RETURN TO THE PRINTER (Ravi, 24 Nov: "baad me pata chalta h ki jo pcs aay the wo reject h to store return kare, jaha se aaya wahi wapas jana chahiye, same
 * method me jisase order track rahe"). Taken from one receipt (the challan line it came in on), never more than is left of it. It is a typed OUT of
 * the store — "Returned to <printer> · challan" with the order and the reason — and it follows the order into its journey. The order itself does NOT
 * reopen: if more is needed, a new sales order is opened. */
function stReturnLeft(mv) {
  const done = (STORE.rows || []).filter(r => r && r.kind === 'RETURN' && r.ref === mv.id).reduce((a, r) => a + (+r.qty || 0), 0);
  return Math.round(Math.max(0, mv.qty - done) * 100) / 100;
}
async function stReturnSave(mv, rec, id) {
  if (!ptCanEdit()) return PT_NO_EDIT;
  if (!mv || mv.src !== 'printer') return 'Only goods received from a printer can be returned to it.';
  const qty = parseFloat(rec.qty), left = stReturnLeft(mv);
  /* ONE NUMBER RULE and ONE DATE RULE (switch lineHold): the same words as every other form */
  if (lineHoldOn()) { const numErr = ptNumErr(rec.qty, 'How many go back', mv.unit === 'pcs' ? 'pcs' : 'm') || ptDateErr(rec.date, 'Return date', 'done'); if (numErr) return numErr; }
  if (!isFinite(qty) || qty <= 0) return mv.unit === 'pcs' ? 'How many pieces go back?' : 'How many metres go back?';
  if (mv.unit === 'pcs' && Math.round(qty) !== qty) return 'Pieces have to be a whole number.';
  if (qty > left + 1e-9) return `Only ${nf(left)} ${mv.unit === 'pcs' ? 'pcs' : 'm'} of this receipt can still go back (the rest is returned already).`;
  const reason = String(rec.reason || '').trim();
  if (!reason) return 'Say why it goes back (rejected, wrong colour, damaged ...).';
  const row = { id: id || 'st_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), kind: 'RETURN', unit: mv.unit, qty,
    sku: mv.sku || '', fabric: mv.fabric || '', colour: mv.colour || '', printer: mv.printer || '', printerCode: mv.printerCode || '', challan: mv.challan || '',
    orderNo: mv.orderNo || '', ref: mv.id, reason, date: String(rec.date || '').trim() || attToday(), remark: '', by: ME.email, at: new Date().toISOString() };
  try { await ptPut('pt_storeLedger/' + row.id, row); }
  catch (e) { return 'Not saved: ' + (e.message || e); }
  STORE.rows = (STORE.rows || []).concat([Object.assign({ _key: row.id }, row)]);
  return '';
}
function stReturnOpen(id) {
  if (!ptCanEdit()) { alert(PT_NO_EDIT); return; }
  const mv = stMoves().find(x => x.src === 'printer' && x.id === id);
  if (!mv) { alert('That receipt is not on the list any more - press Refresh.'); return; }
  const left = stReturnLeft(mv), u = mv.unit === 'pcs' ? 'pcs' : 'm';
  /* Saved or cancelled, the item's entries come back in front, so the return (or nothing) is seen where it was started. */
  const backToEntries = () => stEntriesOpen(stKey(mv));
  ptOpenDialog({
    title: 'Return to ' + mv.printer,
    subtitle: stName(mv) + ' · ' + nf(mv.qty) + ' ' + u + ' came on ' + (mv.challan || 'a challan') + (mv.orderNo ? ' for ' + mv.orderNo : ''),
    note: "It goes out of the store and is recorded against this printer, challan and order, so the order's journey shows it. The order does not reopen - if you need more, open a new sales order.",
    fields: [
      { key: 'qty', label: 'How many go back (up to ' + nf(left) + ' ' + u + ')', type: 'number', min: u === 'pcs' ? 1 : 0.01, step: u === 'pcs' ? '1' : '0.01', value: left },
      { key: 'reason', label: 'Why', value: '', span: true },
      { key: 'date', label: 'Date', type: 'date', value: attToday() },
    ],
    saveLabel: 'Return to printer',
    /* TWO PCs, ONE STORE (switch lineHold; store-ops.js): the receipt is held, the store book read again, and how much can still go back worked out on that fresh book */
    onSave: async v => { const err = await stReturnHeld(mv, v); if (!err) { renderFab(); setTimeout(backToEntries, 0); } return err; },
    onCancel: backToEntries,
  });
}
async function stDelete(id) {
  if (!ptCanEdit()) return PT_NO_EDIT;
  const r = (STORE.rows || []).find(x => x && (x.id === id || x._key === id));
  if (!r) return 'That entry is gone already — press Refresh.';
  try { await ptDelete('pt_storeLedger/' + (r._key || r.id)); } catch (e) { return 'Not deleted: ' + (e.message || e); }
  STORE.rows = (STORE.rows || []).filter(x => x !== r);
  return '';
}
document.addEventListener('click', async e => {
  /* Return sits in the entries dialog, which is not inside the store table — so it is listened for on the whole page (25 Nov:
   * it was listened for on the table only, and the button did nothing). */
  const rt = e.target.closest('[data-st-ret]');
  if (rt) { e.preventDefault(); stReturnOpen(rt.getAttribute('data-st-ret')); return; }
  const ed = e.target.closest('[data-st-edit]');
  if (ed) {
    e.preventDefault();
    const id = ed.getAttribute('data-st-edit'), key = ed.getAttribute('data-st-key');
    const r = (STORE.rows || []).find(x => x && (x.id === id || x._key === id));
    if (!r) { alert('That entry is gone already — press Refresh.'); return; }
    ptDlgClose();
    stEntryOpen({ id: r.id || r._key, kind: r.kind, unit: r.unit, sku: r.sku, fabric: r.fabric, colour: r.colour, qty: r.qty, date: r.date, remark: r.remark, editReturnKey: key });
    return;
  }
  const d = e.target.closest('[data-st-del]');
  if (!d) return;
  e.preventDefault();
  const id = d.getAttribute('data-st-del'), key = d.getAttribute('data-st-key');
  const r = (STORE.rows || []).find(x => x && (x.id === id || x._key === id));
  if (!r || !confirm(`Delete this store entry?\n\n${stName(r)} · ${r.kind} · ${nf(+r.qty || 0)} ${r.unit === 'm' ? 'm' : 'pcs'} · ${r.date || ''}\n\nIt goes to the recycle bin.`)) return;
  d.disabled = true;
  const err = await stDelete(id);
  if (err) { d.disabled = false; alert(err); return; }
  ptDlgClose();
  renderFab();
  if (stMoves().some(mv => stKey(mv) === key)) stEntriesOpen(key);
  $('fbMsg').className = 'muted'; $('fbMsg').textContent = 'Store entry deleted — a copy is in the recycle bin.';
});
function renderStore(view) {
  if (STORE.rows === null && !STORE.busy) { ensureStore(); }
  if (STORE.busy) { $('fbMsg').className = 'muted'; $('fbMsg').textContent = 'Reading the store…'; ptEmpty('fbTable', 'Loading…'); $('fbKpis').innerHTML = ''; return; }
  if (view === 'storeord') return renderStoreOrd();
  if (ST_MANUAL_ONLY) return renderStoreHand();
  const moves = stMoves();
  const start = stStart();
  const f = fabFilters();
  const pick = mv => (!f.q || [stName(mv), mv.what, mv.remark, mv.who].join(' ').toLowerCase().includes(f.q))
    && (!f.fab || ptCi(mv.fabric, f.fab)) && (!f.col || ptCi(mv.colour, f.col))
    && (!f.d1 || String(mv.date || '') >= f.d1) && (!f.d2 || String(mv.date || '') <= f.d2);
  const shown = moves.filter(pick);
  const balAll = stBalances(view === 'store' ? moves.filter(mv => !f.q || pick(mv)) : shown);
  /* THE SHELF IS THE PRINTERS' GOODS. What nothing ever arrived for is set apart, counted, and said. */
  const bal = balAll.filter(stFromPrinter), apart = stNotFromPrinter(balAll);
  const toCheck = stToCheck(moves);
  const pcs = bal.filter(b => b.unit === 'pcs'), met = bal.filter(b => b.unit === 'm');
  const sum = (list, k) => Math.round(list.reduce((a, b) => a + b[k], 0) * 10) / 10;
  const apartPcs = sum(apart.filter(b => b.unit === 'pcs'), 'issued');
  $('fbKpis').innerHTML = `<div class="kpi" style="flex-basis:100%">
    <div class="kpihead"><span class="kpiname">Store — the printers' goods, before stitching</span>
      <span class="kpiwhen">read live${STORE.at ? ' · ' + esc(STORE.at) : ''}</span></div>
    <div class="metrics">
      <div class="metric"><div class="v" style="color:#166534">${nf(sum(pcs, 'fromPrinter'))}</div><div class="l">Pieces from printers</div></div>
      <div class="metric"><div class="v">${nf(sum(pcs, 'issued'))}</div><div class="l">Issued to karigars</div>${sum(pcs, 'beyond') ? `<div class="l muted" title="Pieces issued that the printers' goods did not hold — older stock, or the same SKU stitched from white in-house. Not a hole in the shelf.">${nf(sum(pcs, 'beyond'))} beyond the printers' goods</div>` : ''}</div>
      <div class="metric"><div class="v"${sum(pcs, 'qty') < 0 ? ' style="color:var(--bad)"' : ''}>${nf(sum(pcs, 'qty'))}</div><div class="l">Pieces in store</div><div class="l muted">${nf(pcs.length)} SKU(s)</div></div>
      <div class="metric"><div class="v" style="color:#166534">${nf(sum(met, 'fromPrinter'))}</div><div class="l">Printed cloth from printers (m)</div></div>
      <div class="metric"><div class="v"${sum(met, 'qty') < 0 ? ' style="color:var(--bad)"' : ''}>${nf(sum(met, 'qty'))}</div><div class="l">Cloth in store (m)</div><div class="l muted">${nf(met.length)} fabric &amp; colour</div></div>
      <div class="metric"><div class="v"${toCheck.length ? ' style="color:#b45309"' : ''}>${nf(toCheck.length)}</div><div class="l">To cross-check</div></div>
      <div class="metric" title="Pieces issued to karigars, and cloth cut, that no printer delivered here — older or in-house stock. Not on this shelf; not a hole in it either."><div class="v muted">${nf(apart.length)}</div><div class="l">Not from a printer</div>${apartPcs ? `<div class="l muted">${nf(apartPcs)} pcs issued</div>` : ''}</div>
    </div></div>`;
  if (view === 'storemov') {
    const head = '<thead><tr>' + ['Date', 'What', 'Item', 'In', 'Out', 'Who', 'Cross-check']
      .map((h, i) => `<th${i === 0 ? ' class="frz"' : ([3, 4].indexOf(i) >= 0 ? ' class="num"' : '')}>${h}</th>`).join('') + '</tr></thead>';
    const rows = shown.slice().reverse().slice(0, 600);
    $('fbTable').innerHTML = head + '<tbody>' + rows.map(mv => '<tr>'
      + `<td class="frz" style="text-align:left">${esc(mv.date || '')}</td>`
      + `<td style="text-align:left">${esc(mv.what)}${mv.remark ? `<div class="muted" style="font-size:11px">${esc(mv.remark)}</div>` : ''}</td>`
      + `<td style="text-align:left">${esc(stName(mv))} <span class="muted" style="font-size:11px">${ST_UNITS[mv.unit]}</span></td>`
      + `<td class="num" style="color:#166534">${mv.qty > 0 ? nf(Math.round(mv.qty * 100) / 100) : ''}</td>`
      + `<td class="num" style="color:var(--bad)">${mv.qty < 0 ? nf(Math.round(-mv.qty * 100) / 100) : ''}</td>`
      + `<td style="text-align:left;font-size:12px">${esc(String(mv.who || '').split('@')[0])}</td>`
      + `<td>${mv.src !== 'printer' ? '<span class="muted">—</span>'
        : stChecked(mv.checkKey) ? `<span class="pill pill-ok" title="Checked by ${esc(String((STORE.checks[mv.checkKey] || {}).by || '').split('@')[0])}">✓ checked</span>`
          + (ptCanEdit() ? ` <button class="ghost" data-st-uncheck="${esc(mv.checkKey)}" style="padding:2px 8px;font-size:11px">undo</button>` : '')
        : ptCanEdit() ? `<button data-st-check="${esc(mv.checkKey)}" style="padding:3px 10px;font-size:12px">Mark checked</button>`
          : '<span class="pill pill-low">not checked</span>'}</td>`
      + '</tr>').join('') + '</tbody>';
    $('fbMsg').className = STORE.err ? 'err' : 'muted';
    $('fbMsg').title = start ? ''
      : 'Every movement is here, but the balance is not the shelf until the opening stock is uploaded.';
    $('fbMsg').innerHTML = esc(`${nf(rows.length)} of ${nf(moves.length)} movement(s)`)
      + (start ? '' : ' · from the first delivery on record')
      + (STORE.err ? ' · ' + esc(STORE.err) : '');
    FAB.shown = shown;
    return;
  }
  /* WHERE IT CAME FROM AND WHERE IT WENT, on the row (Ravi: "printer ke goods ka full track"): the printers' deliveries,
   * what cutting made or took, what the karigars were given, and the shelf. Track opens the item's own movements. */
  const head = '<thead><tr>' + ['Item', 'Kind', 'From printers', 'Cut', 'Issued / cut out', 'By hand', 'Balance', 'Last', '']
    .map((h, i) => `<th${i === 0 ? ' class="frz"' : ([2, 3, 4, 5, 6].indexOf(i) >= 0 ? ' class="num"' : '')}>${h}</th>`).join('') + '</tr></thead>';
  /* The same ceiling as every other register. The totals above still count every item. */
  const drawn = bal.slice(0, ST_MAX_ROWS);
  const z = v => (v ? nf(v) : '<span class="muted">—</span>');
  $('fbTable').innerHTML = head + '<tbody>' + drawn.map(b => '<tr>'
    + `<td class="frz" style="text-align:left">${b.unit === 'pcs' ? ptImgSpan(b.sku, 28) + ' ' : ''}${esc(b.name)}${b.printers.length ? `<div class="muted" style="font-size:11px">${esc(b.printers.join(', '))}</div>` : ''}</td>`
    + `<td>${b.unit === 'pcs' ? 'Pieces' : 'Cloth'}</td>`
    + `<td class="num" style="color:#166534">${z(b.fromPrinter)}</td>`
    + `<td class="num">${z(b.unit === 'pcs' ? b.cutIn : b.cutIn)}</td>`
    + `<td class="num" style="color:var(--bad)">${z(b.unit === 'pcs' ? b.issued : b.cutOut)}${b.beyond ? `<div class="muted" style="font-size:10.5px;white-space:nowrap" title="Issued beyond what the printers delivered — older stock, or the same SKU stitched from white in-house.">${nf(b.beyond)} beyond</div>` : ''}</td>`
    + `<td class="num">${b.typed ? nf(b.typed) : '<span class="muted">—</span>'}</td>`
    + `<td class="num" style="font-weight:700${b.qty < 0 ? ';color:var(--bad)' : ''}"${b.qty < 0 ? ' title="Below zero only by a figure somebody typed — check the Out by hand / correction entries."' : ''}>${nf(b.qty)}</td>`
    + `<td style="font-size:12px">${esc(ptIsoDate(b.last) || '')}</td>`
    + `<td><button class="ghost" data-st-track="${esc(b.name)}" style="padding:3px 10px;font-size:12px" title="Every movement of this item — which printer, which order, which karigar, when">Track</button></td></tr>`).join('') + '</tbody>';
  FAB.shown = bal;
  $('fbMsg').className = STORE.err ? 'err' : 'muted';
  $('fbMsg').title = 'The balance is the sum of the movements, never a stored figure.'
    + (start ? '' : ' With no opening stock this is what has MOVED since the first entry, not what is on the shelf.'
      + ' Upload the opening stock and it becomes the shelf.');
  $('fbMsg').innerHTML = esc(drawn.length < bal.length
      ? `${nf(drawn.length)} of ${nf(bal.length)} item(s) shown — search to find the rest`
      : `${nf(bal.length)} item(s) from the printers`)
    + (apart.length ? ` · <span title="${esc(apart.slice(0, 12).map(b => b.name + ' ' + nf(b.unit === 'pcs' ? b.issued : b.cutOut) + ' ' + b.unit).join(' · '))}">${nf(apart.length)} item(s) moved that no printer delivered — not counted</span>` : '')
    + (start ? '' : ' · counting the printers\' goods from their first delivery on record')
    + (toCheck.length ? ` · <a href="#" id="stToCheck">${nf(toCheck.length)} delivery(ies) to cross-check</a>` : '')
    + (STORE.err ? ' · ' + esc(STORE.err) : '');
  /* PICTURES ARE PATCHED IN, NOT A REASON TO REDRAW. The lookup used to end with renderFab, which
   * worked the whole store out again and asked for the next 120 pictures — fourteen full rebuilds for
   * 1,576 SKUs. Now it fills the cells already on screen and stops. */
  ptImgFill(drawn.filter(b => b.unit === 'pcs').map(b => b.sku).filter(Boolean), false, ptIfTab('fab', ptImgPatch));
}

/* ================= THE STORE BY ORDER NUMBER =================
 *
 * Ravi, 2026-10-03: "is system ko order number base banao yadi hamare pas base rahega ki ye mal kis order number ke
 * against me aaya h apan easily track kar payenge … har koi bhi order banta h to uska ek order number banta h usi se
 * track karo".
 *
 * The SKU-wide shelf said 11,066 pieces went to karigars "beyond" what the printers delivered, and could not say why.
 * Read order by order, most of it has a name: the printer still holds pieces for that very order (the delivery is
 * not entered yet — 142 issued on 1 Oct for AMZ-25082026-01, the 162 entered on 3 Oct), no printer order was ever
 * placed for it, or the issue named no order at all. Totals per order, not a running balance through time, so a
 * delivery entered late settles itself the moment it is entered.
 *
 * Per (order, SKU) of every printer-made SKU:
 *   Given / Back — the printers' lines for that order: a Shopify line names its order; the rest are the Order
 *                  Console's own share (ordVendorAlloc — stamped orders first, then open orders oldest first).
 *                  Back that no order in the book wants is kept on a "no order" row, never dropped.
 *   Cut          — cutting entries naming the order.
 *   Issued       — Job Work issues naming the order; issues naming none sit on the "no order" row.
 *   Available    — what the store got for the order: the printer's pieces, or — for an SKU printed as running cloth
 *                  and cut here — what was cut.
 */
function stOrderRows() {
  const lines = typeof ordLines === 'function' ? ordLines() : [];
  const book = new Map(lines.map(r => [r.orderNo + '|' + r.sku, r]));
  const g = new Map();
  const at = (orderNo, sku) => {
    const k = (orderNo || '') + '|' + sku;
    let e = g.get(k);
    if (!e) {
      const l = orderNo ? book.get(k) : null;
      e = { orderNo: orderNo || '', sku, ordered: l ? l.qty : null, open: l ? !!l.open : null, inBook: !!l,
        given: 0, back: 0, cut: 0, issued: 0, issues: 0, vpos: new Set() };
      g.set(k, e);
    }
    return e;
  };
  /* ---- the printers ---- */
  const printerSku = new Set(), pileBack = new Map();
  (VO.rows || []).forEach(o => {
    if (!o || o.status === 'Cancelled') return;
    voLines(o).forEach(l => {
      if (!l || l.cancelled || voKind(l) !== 'cut') return;
      const sku = obUC(l.sku), qty = parseFloat(l.qty) || 0;
      if (!sku || !(qty > 0)) return;
      printerSku.add(sku);
      const back = voDels(l).reduce((t, d) => { const ok = vlOk(d); return t + (ok ? (parseFloat(ok.qty) || 0) : 0); }, 0);
      if (l.shopKey || l.shopOrderNo) {
        /* A Shopify line was placed FOR one order and says which. */
        const e = at(obUC(l.shopOrderNo || String(l.shopKey).split('__')[0]), sku);
        e.given += qty; e.back += Math.min(back, qty); e.vpos.add(o.orderNo || o.id);
      } else {
        pileBack.set(sku, (pileBack.get(sku) || 0) + Math.min(back, qty));
      }
    });
  });
  const dealtBack = new Map();
  (typeof ordVendorAlloc === 'function' ? ordVendorAlloc() : new Map()).forEach((v, k) => {
    const i = k.lastIndexOf('|'), orderNo = k.slice(0, i), sku = k.slice(i + 1);
    if (!printerSku.has(sku)) return;
    const e = at(orderNo, sku);
    e.given += v.given; e.back += v.back;
    (v.parts || []).forEach(p => e.vpos.add(p.vpo));
    dealtBack.set(sku, (dealtBack.get(sku) || 0) + v.back);
  });
  /* What came back that no order in the book is waiting for — real pieces, kept on the no-order row. */
  pileBack.forEach((back, sku) => {
    const left = Math.round((back - (dealtBack.get(sku) || 0)) * 100) / 100;
    if (left > 0) at('', sku).back += left;
  });
  /* ---- the floor ---- */
  (PT.cut || []).forEach(c => {
    const sku = obUC(c && c.sku);
    if (!sku || !printerSku.has(sku)) return;
    at(obUC(c.orderNo), sku).cut += stNum(c.pieces);
  });
  (PT.base || []).forEach(r => {
    const sku = obUC(r && r.sku);
    if (!sku || !printerSku.has(sku)) return;
    const q = stNum(r.issuePieces);
    if (!(q > 0)) return;
    const e = at(obUC(r.orderNo), sku);
    e.issued += q; e.issues++;
  });
  /* ---- per row: what the store got for it, what is left, how far beyond, and why ---- */
  const running = new Map();
  return [...g.values()].map(e => {
    if (!running.has(e.sku)) { const m = mdbOf(e.sku); running.set(e.sku, !!m && ptPrintIssueAs(m) === 'running'); }
    e.running = running.get(e.sku);
    e.avail = e.running ? e.cut : e.back;
    e.left = Math.max(0, e.avail - e.issued);
    e.beyond = Math.max(0, e.issued - e.avail);
    e.atPrinter = Math.max(0, e.given - e.back);
    e.vpos = [...e.vpos].filter(Boolean);
    e.why = !e.beyond ? (e.left ? 'In store' : (e.issued || e.avail ? 'Balanced' : 'Nothing moved yet'))
      : !e.orderNo ? 'Issued with no order number'
      : e.running ? 'Issued more than was cut for this order'
      : e.atPrinter >= e.beyond ? 'Printer delivery not entered yet'
      : e.atPrinter > 0 ? 'Part not entered yet, part never given to a printer'
      : e.given ? 'Issued more than the printer was given for this order'
      : 'No printer order for this order';
    return e;
  }).filter(e => e.given || e.back || e.cut || e.issued);
}

function renderStoreOrd() {
  const f = fabFilters();
  const all = stOrderRows();
  const rows = all.filter(e => !f.q || [e.orderNo || 'no order', e.sku, e.why, e.vpos.join(' ')].join(' ').toLowerCase().includes(f.q));
  /* Worst first: the most pieces issued beyond, then the most waiting in store. */
  rows.sort((a, b) => (b.beyond - a.beyond) || (b.left - a.left) || String(a.orderNo).localeCompare(String(b.orderNo)));
  const sum = (list, k) => list.reduce((t, e) => t + (e[k] || 0), 0);
  const bad = rows.filter(e => e.beyond > 0);
  const byWhy = w => sum(bad.filter(e => e.why === w), 'beyond');
  const late = byWhy('Printer delivery not entered yet') + byWhy('Part not entered yet, part never given to a printer');
  const noOrder = byWhy('Issued with no order number');
  const noPrinter = byWhy('No printer order for this order') + byWhy('Issued more than the printer was given for this order');
  const orders = new Set(rows.filter(e => e.orderNo).map(e => e.orderNo));
  $('fbKpis').innerHTML = `<div class="kpi" style="flex-basis:100%">
    <div class="kpihead"><span class="kpiname">Store by order number — the printers' goods, order by order</span>
      <span class="kpiwhen">read live${STORE.at ? ' · ' + esc(STORE.at) : ''}</span></div>
    <div class="metrics">
      <div class="metric"><div class="v">${nf(orders.size)}</div><div class="l">Orders</div></div>
      <div class="metric"><div class="v" style="color:#166534">${nf(sum(rows, 'avail'))}</div><div class="l">Came in for them</div><div class="l muted">from printers, or cut here</div></div>
      <div class="metric"><div class="v">${nf(sum(rows, 'issued'))}</div><div class="l">Issued to karigars</div></div>
      <div class="metric"><div class="v">${nf(sum(rows, 'left'))}</div><div class="l">In store, by order</div></div>
      <div class="metric"><div class="v"${sum(bad, 'beyond') ? ' style="color:var(--bad)"' : ''}>${nf(sum(bad, 'beyond'))}</div><div class="l">Issued beyond their order</div><div class="l muted">${nf(bad.length)} order line(s)</div></div>
      <div class="metric" title="The printer still holds pieces for that very order — the delivery has not been entered in the app yet."><div class="v" style="color:#b45309">${nf(late)}</div><div class="l">Delivery not entered yet</div></div>
      <div class="metric" title="No printer order was placed for that order, or less than was issued."><div class="v">${nf(noPrinter)}</div><div class="l">No printer order for it</div></div>
      <div class="metric" title="The Job Work issue named no order — it cannot be matched to anything."><div class="v">${nf(noOrder)}</div><div class="l">Issued with no order number</div></div>
    </div></div>`;
  const head = '<thead><tr>' + ['Order', 'SKU', 'Ordered', 'Given to printer', 'Back from printer', 'Cut', 'Issued', 'In store', 'Issued beyond', 'Why', '']
    .map((h, i) => `<th${i === 0 ? ' class="frz"' : ([2, 3, 4, 5, 6, 7, 8].indexOf(i) >= 0 ? ' class="num"' : '')}>${h}</th>`).join('') + '</tr></thead>';
  const z = v => (v ? nf(v) : '<span class="muted">—</span>');
  const drawn = rows.slice(0, 300);                 // 600 rows came to 643 KB of table — half that, search for the rest
  $('fbTable').innerHTML = head + '<tbody>' + drawn.map(e => '<tr>'
    + `<td class="frz" style="text-align:left">${e.orderNo ? `<a href="#" data-ordj="${esc(e.orderNo)}">${esc(e.orderNo)}</a>` : '<span class="muted">no order</span>'}`
      + `${e.vpos.length ? `<div class="muted" style="font-size:11px" title="${esc(e.vpos.join(', '))}">${esc(e.vpos.slice(0, 2).join(', '))}${e.vpos.length > 2 ? ' +' + (e.vpos.length - 2) : ''}</div>` : ''}</td>`
    + `<td style="text-align:left">${ptImgSpan(e.sku, 24)} ${esc(e.sku)}</td>`
    + `<td class="num">${e.ordered == null ? '<span class="muted" title="Not in the order book">—</span>' : nf(e.ordered)}</td>`
    + `<td class="num">${z(e.given)}${e.atPrinter ? `<div class="muted" style="font-size:10.5px">${nf(e.atPrinter)} still there</div>` : ''}</td>`
    + `<td class="num" style="color:#166534">${z(e.back)}</td>`
    + `<td class="num">${z(e.cut)}</td>`
    + `<td class="num" style="color:var(--bad)">${z(e.issued)}</td>`
    + `<td class="num" style="font-weight:700">${z(e.left)}</td>`
    + `<td class="num"${e.beyond ? ' style="font-weight:700;color:var(--bad)"' : ''}>${z(e.beyond)}</td>`
    + `<td style="text-align:left;font-size:12.5px${e.beyond ? ';color:var(--bad)' : ''}">${esc(e.why)}</td>`
    + `<td><button class="ghost" data-st-track="${esc(e.sku)}" style="padding:3px 10px;font-size:12px" title="Every movement of this SKU — printer, order, karigar, date">Track</button></td></tr>`).join('') + '</tbody>';
  FAB.shown = rows;
  $('fbMsg').className = STORE.err ? 'err' : 'muted';
  $('fbMsg').title = 'Totals per order, not a running balance — a delivery entered late settles the moment it is entered.';
  $('fbMsg').innerHTML = esc(drawn.length < rows.length ? `${nf(drawn.length)} of ${nf(rows.length)} order line(s) shown — search an order or SKU to find the rest`
      : `${nf(rows.length)} order line(s)`)
    + ' · printer pieces are shared to orders the same way as on the Order Console (named orders first, then open orders, oldest first)'
    + (STORE.err ? ' · ' + esc(STORE.err) : '');
  ptImgFill(drawn.map(e => e.sku), false, ptIfTab('fab', ptImgPatch));
}

$('fbTable').addEventListener('click', async e => {
  /* An order number opens that order's whole journey (2026-10-03, the by-order view). */
  const oj = e.target.closest('[data-ordj]');
  if (oj) { e.preventDefault(); try { ordJourney(oj.getAttribute('data-ordj')); } catch (err) { /* the order book is not readable here */ } return; }
  /* TRACK: the item's own movements, newest first — printer, order, date, karigar. */
  const en = e.target.closest('[data-st-ent]');
  if (en) { e.preventDefault(); stEntriesOpen(en.getAttribute('data-st-ent')); return; }
  const tr = e.target.closest('[data-st-track]');
  if (tr) { if ($('fbQ')) $('fbQ').value = tr.getAttribute('data-st-track'); $('fbView').value = 'storemov'; renderFab(); return; }
  const on = e.target.closest('[data-st-check]'), off = e.target.closest('[data-st-uncheck]');
  if (!on && !off) return;
  const key = (on || off).getAttribute(on ? 'data-st-check' : 'data-st-uncheck');
  const err = await stCheckSet(key, !!on);
  if (err) { $('fbMsg').className = 'err'; $('fbMsg').textContent = err; return; }
  renderFab();
});
/* The quick filters above the store list. */
$('fbKpis').addEventListener('click', e => {
  const p = e.target.closest('[data-st-pick]');
  if (!p) return;
  STORE.pick = p.getAttribute('data-st-pick');
  renderFab();
});
$('fbMsg').addEventListener('click', e => {
  if (!e.target.closest('#stToCheck')) return;
  e.preventDefault();
  $('fbView').value = 'storemov';
  renderFab();
});
$('fbStoreFile').onchange = async e => {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return;
  try {
    const grid = /\.xlsx$/i.test(file.name) ? await pkReadXlsx(new Uint8Array(await file.arrayBuffer())) : parseCsv(await file.text());
    const read = stSheetEntries(grid);
    if (read.err) { $('fbMsg').className = 'err'; $('fbMsg').textContent = read.err; return; }
    const plan = stSheetPlan(read.entries);
    const bad = (read.bad || []).concat(plan.bad);
    if (!plan.ok.length) {
      $('fbMsg').className = 'err';
      $('fbMsg').textContent = 'Nothing to write. ' + bad.slice(0, 4).join(' · ');
      return;
    }
    const pcsN = plan.ok.filter(x => x.unit === 'pcs').length;
    ptOpenDialog({
      title: 'Put this on the shelf?',
      subtitle: `${nf(pcsN)} piece line(s) · ${nf(plan.ok.length - pcsN)} cloth line(s)${bad.length ? ' · ' + nf(bad.length) + ' refused' : ''}`,
      note: 'Each line becomes an opening entry. The registers — printers, cutting, job work — start counting from the first one.',
      html: '<div style="max-height:45vh;overflow:auto;font-size:12.5px">'
        + plan.ok.slice(0, 300).map(x => `${esc(x.unit === 'pcs' ? obUC(x.sku) : [x.fabric, x.colour].filter(Boolean).join(' · '))}: <b>${nf(x.qty)}</b> ${ST_UNITS[x.unit]}`).join('<br>')
        + (bad.length ? '<br><span style="color:var(--bad)">' + bad.map(esc).join('<br>') + '</span>' : '') + '</div>',
      saveLabel: 'Write ' + nf(plan.ok.length),
      onSave: async () => {
        const err = await stSheetRun(plan.ok);
        if (!err) { renderFab(); $('fbMsg').className = 'muted'; $('fbMsg').textContent = `Opening stock written for ${nf(plan.ok.length)} line(s).`; }
        return err;
      },
    });
  } catch (err) { $('fbMsg').className = 'err'; $('fbMsg').textContent = 'Could not read the file: ' + (err.message || err); }
};
$('fbStoreNew').onclick = () => stEntryOpen({});

const RECIPE_FIELDS = [
  /* FIRST, because it is the first thing anybody asks about a product. 'fab' is text picked from the
   * Fabric Type master rather than typed: see RECIPE_FAB below. */
  ['fabric', 'Fabric', 'fab'],
  ['consumption', 'Consumption (m)', 'num'],
  ['packOf', 'Pack of', 'txt'],
  ['cuttingRequired', 'Cutting required', 'yn'],
  ['isZip', 'Zip', 'yn'],
  ['zipQty', 'Zips per piece', 'num'],
  ['chainLength', 'Zip size', 'num'],
  ['isRuffle', 'Ruffle', 'yn'],
  ['ruffleMeters', 'Ruffle metres', 'num'],
  ['ruffleFabric', 'Ruffle fabric', 'fab'],
  ['isPiping', 'Piping dori', 'yn'],
  ['pipingMeters', 'Piping dori metres', 'num'],
  ['fillerFabricRequired', 'Filler fabric', 'yn'],
  ['standardFillingQty', 'Filling qty', 'num'],
  /* PACKING (Ravi, 2026-10-11: "packing ko recipe me bhi daal do") — every colour of a size packs the same way.
   * 'pack' is Polythene or Box only. */
  ['packType', 'Packing', 'pack'],
  ['packMaterial', 'Polythene / box used', 'txt'],
];
/* A YES/NO ON A SKU IS NEVER BLANK — mdbRecord writes true or false — so "nobody has said" and "no"
 * cannot be told apart on the SKU. A recipe CAN be silent about one, which is why these are stored
 * as the strings 'yes', 'no' or '' rather than as booleans. */
const RECIPE_YN = RECIPE_FIELDS.filter(f => f[2] === 'yn').map(f => f[0]);
/* THE CLOTH FIELDS. Stored as text like any other, but only ever a spelling the Fabric Type master
 * already has — anywhere one can be typed, it is checked against that list first. */
const RECIPE_FAB = RECIPE_FIELDS.filter(f => f[2] === 'fab').map(f => f[0]);

/* ONE SPELLING OF A SIZE. "16x16", "16X16", "16 × 16" and "16 x 16" are one size, and a recipe typed
 * one way has to be found by a SKU written the other (Ravi, 2026-09-23: a short-template import filled
 * nothing in). The × is what a spreadsheet leaves behind when it tidies up. */
const recNorm = v => String(v == null ? '' : v).trim().toLowerCase().replace(/\s+/g, ' ')
  .replace(/\s*[x×]\s*/g, 'x');
/** The one key. Article, subtype and size — brand was tested and does not help. */
const recKey = m => [recNorm(m && m.articleType), recNorm(m && m.subtype), recNorm(m && m.size)].join('|');
const recSaid = v => v !== undefined && v !== null && String(v).trim() !== '';

let RECIPE_IX = { src: null, map: null };
/** Every recipe, by key, built once per change of the master. */
function recipeMap() {
  const src = (PTG.masters || {}).recipe;
  if (RECIPE_IX.src === src && RECIPE_IX.map) return RECIPE_IX.map;
  const map = new Map();
  ptList(src).forEach(r => { if (r) map.set(recKey(r), r); });
  RECIPE_IX = { src, map };
  return map;
}
const recipeRows = () => ptList((PTG.masters || {}).recipe).filter(Boolean);
/** The recipe for a SKU — or for a bare {articleType, subtype, size}. */
const recipeOf = m => recipeMap().get(recKey(m)) || null;

/**
 * What a SKU's field should be, given the recipe behind it.
 *
 * The SKU wins wherever it has said something. A recipe is a default, not an override: somebody who
 * typed 2.7 on one row meant to, even when forty-two of its siblings say 2.8, and silently replacing
 * it would be this tool deciding a question that belongs to Ravi.
 */
function recipeValue(m, field) {
  if (recSaid(m && m[field])) return m[field];
  const r = recipeOf(m);
  if (!r || !recSaid(r[field])) return null;
  if (RECIPE_YN.indexOf(field) >= 0) return recNorm(r[field]) === 'yes';
  const spec = RECIPE_FIELDS.find(f => f[0] === field);
  return spec && spec[2] === 'num' ? (MDB_M2.indexOf(field) >= 0 ? mdbM2(r[field]) : mdbNum(r[field])) : String(r[field]).trim();
}

/**
 * A brand-new SKU, filled in from its recipe.
 *
 * ONLY ON THE WAY IN. Applied to a record being created — from the New SKU form or from an import —
 * never to one being edited, because on an edit a blank is somebody clearing a value on purpose.
 *
 * The yes/no fields are taken from the recipe outright. They are the ones a SKU cannot be silent
 * about — mdbRecord turns them into true or false whatever the form said — so on a new row the
 * choice is between the recipe's answer and whatever the form happened to default to, and the
 * recipe is the one somebody thought about.
 */
function recipeFill(rec) {
  const r = recipeOf(rec);
  if (!r) return { rec, from: [] };
  const out = Object.assign({}, rec), from = [];
  RECIPE_FIELDS.forEach(([f, , kind]) => {
    if (!recSaid(r[f])) return;
    if (kind === 'yn') {
      const want = recNorm(r[f]) === 'yes';
      if (out[f] !== want) { out[f] = want; from.push(f); }
      return;
    }
    if (recSaid(out[f])) return;                  // the row said something; leave it alone
    out[f] = kind === 'num' ? mdbNum(r[f]) : kind === 'pack' ? mdbPackType(r[f]) : String(r[f]).trim();
    from.push(f);
  });
  /* A zip that is off carries no size and no count, and a ruffle that is off carries no metres — the
   * same tidying mdbRecord does, so a recipe cannot leave a contradiction behind it. */
  if (out.isZip !== true) { out.chainLength = null; out.zipQty = null; }
  else if (!(mdbNum(out.zipQty) > 0)) out.zipQty = 1;
  if (out.isRuffle !== true) { out.ruffleMeters = null; out.ruffleFabric = ''; }
  if (out.isPiping !== true) out.pipingMeters = null;
  if (out.fillerFabricRequired !== true) out.standardFillingQty = null;
  return { rec: out, from };
}

/**
 * What the SKUs of one combination currently say about one field.
 *
 * { values: [{ value, n }], said, blank, agreed, conflict } — the counts travel with it because
 * "forty-two say 2.8 and one says 2.7" is the whole story and a bare "conflict" is not.
 */
function recipeSays(rows, field) {
  const by = new Map();
  let said = 0, blank = 0;
  rows.forEach(m => {
    const v = m[field];
    /* A yes/no is never blank on a SKU, so all of them count as having spoken. */
    if (RECIPE_YN.indexOf(field) >= 0) { said++; const k = v === true ? 'yes' : 'no'; by.set(k, (by.get(k) || 0) + 1); return; }
    if (!recSaid(v)) { blank++; return; }
    said++;
    const k = MDB_M2.indexOf(field) >= 0 && mdbM2(v) != null ? String(mdbM2(v)) : String(v).trim();
    by.set(k, (by.get(k) || 0) + 1);
  });
  const values = [...by].map(([value, n]) => ({ value, n })).sort((a, b) => b.n - a.n);
  return { values, said, blank, agreed: values.length === 1 ? values[0].value : null,
    conflict: values.length > 1 };
}

/** Every combination in the catalogue, with its recipe and what its SKUs say. */
function recipeCombos() {
  const by = new Map();
  (PTG.mdb || []).forEach(m => {
    if (!m) return;
    const k = recKey(m);
    if (!by.has(k)) by.set(k, { key: k, articleType: String(m.articleType || '').trim(),
      subtype: String(m.subtype || '').trim(), size: String(m.size || '').trim(), rows: [] });
    by.get(k).rows.push(m);
  });
  return [...by.values()].map(c => {
    const says = {};
    RECIPE_FIELDS.forEach(([f]) => { says[f] = recipeSays(c.rows, f); });
    return Object.assign(c, { n: c.rows.length, recipe: recipeMap().get(c.key) || null, says });
  }).sort((a, b) => b.n - a.n
    || a.articleType.localeCompare(b.articleType) || a.subtype.localeCompare(b.subtype)
    || a.size.localeCompare(b.size));
}

/**
 * What a seed would write, and what it would leave alone.
 *
 * ONLY WHERE EVERY SKU THAT HAS SPOKEN SAYS THE SAME THING. Forty-two against one is not a majority
 * to this — it is a question, and it goes on the list for Ravi rather than being decided here. A
 * recipe that already says something is never overwritten either.
 */
function recipeSeedPlan() {
  const rows = [], skipped = [];
  recipeCombos().forEach(c => {
    const rec = Object.assign({}, c.recipe || {}, { articleType: c.articleType, subtype: c.subtype, size: c.size });
    let filled = 0;
    RECIPE_FIELDS.forEach(([f]) => {
      if (recSaid(rec[f])) return;                        // the recipe has already been told
      const s = c.says[f];
      if (s.conflict) { skipped.push({ key: c.key, field: f, values: s.values, n: c.n }); return; }
      if (!s.agreed) return;                              // nobody has said anything
      rec[f] = RECIPE_YN.indexOf(f) >= 0 ? s.agreed : String(s.agreed);
      filled++;
    });
    if (filled) rows.push({ key: c.key, rec, filled, n: c.n });
  });
  return { rows, skipped };
}

/**
 * Write what recipeApplyPlan showed, and nothing else.
 *
 * Built from the plan rather than worked out again, so what is written is what was agreed to — a
 * second pass over a catalogue that may have been edited in between would write something nobody saw.
 */
async function recipeApplyRun(plan) {
  if (!mdbCanEdit()) return MDB_NO_EDIT;
  const bySku = new Map();
  plan.fill.concat(plan.change).forEach(x => {
    if (!bySku.has(x.sku)) bySku.set(x.sku, {});
    bySku.get(x.sku)[x.field] = x.to;
  });
  if (!bySku.size) return 'There is nothing to write.';
  const patch = {}, next = [];
  (PTG.mdb || []).forEach(m => {
    const ch = bySku.get(m.sku);
    if (!ch) { next.push(m); return; }
    const row = Object.assign({}, m, ch);
    MDB_M2.forEach(f => { if (f in ch && ch[f] != null && ch[f] !== '') row[f] = mdbM2(ch[f]); });
    /* The same tidying mdbRecord does, so an applied recipe cannot leave a contradiction behind. */
    if (row.isZip !== true) { row.chainLength = null; row.zipQty = null; }
    else if (!(mdbNum(row.zipQty) > 0)) row.zipQty = 1;
    if (row.isRuffle !== true) { row.ruffleMeters = null; row.ruffleFabric = ''; }
    if (row.isPiping !== true) row.pipingMeters = null;
    if (row.fillerFabricRequired !== true) row.standardFillingQty = null;
    next.push(row);
    const key = m._key || m.sku;
    Object.keys(ch).forEach(f => { patch['pt_masterDB/' + key + '/' + f] = row[f]; });
  });
  try { await ptPatch(patch); }
  catch (e) { return 'Not saved: ' + (e.message || e); }
  PTG.mdb = next;
  if (typeof PT !== 'undefined' && PT) PT.mdb = next;
  return '';
}

/** The key a recipe is stored under — safe for a database path. */
const recPath = k => String(k).replace(/[.#$\[\]\/]/g, '_');

/**
 * FILL THE BLANKS OF THESE COMBINATIONS' SKUs FROM THEIR RECIPES (2026-09-25, the permanent fix). Called by every
 * recipe save and upload, so a recipe never again sits apart from the SKUs it describes. Only empty fields are
 * written; a SKU that says something keeps it. Returns { skus, fields } or { err }.
 */
async function recipeFillBlanks(keys) {
  const want = new Set(keys || []);
  const rows = (PTG.mdb || []).filter(m => m && want.has(recKey(m)));
  if (!rows.length) return { skus: 0, fields: 0 };
  const plan = recipeApplyPlan(rows);
  if (!plan.fill.length) return { skus: 0, fields: 0 };
  const err = await recipeApplyRun({ fill: plan.fill, change: [] });
  if (err) return { err };
  return { skus: new Set(plan.fill.map(x => x.sku)).size, fields: plan.fill.length };
}
/** What the last save or upload filled, for the message that follows it. */
let RECIPE_FILLED = null;
const recipeFilledTxt = f => !f ? '' : (f.err ? ' The SKUs could not be filled from it: ' + f.err
  : (f.skus ? ` ${nf(f.skus)} SKU(s) had ${nf(f.fields)} blank field(s) filled from it.` : ''));

async function recipeSave(rec) {
  if (!mdbCanEdit()) return MDB_NO_EDIT;
  const k = recKey(rec);
  if (k === '||') return 'A recipe needs an article, a subtype and a size.';
  const next = Object.assign({}, rec, { articleType: String(rec.articleType || '').trim(),
    subtype: String(rec.subtype || '').trim(), size: String(rec.size || '').trim(),
    editedBy: ME.email, editedAt: new Date().toISOString() });
  RECIPE_FIELDS.forEach(([f, , kind]) => {
    if (!recSaid(next[f])) { delete next[f]; return; }
    next[f] = kind === 'yn' ? (recNorm(next[f]) === 'yes' ? 'yes' : 'no')
      : (MDB_M2.indexOf(f) >= 0 && mdbM2(next[f]) != null ? String(mdbM2(next[f])) : String(next[f]).trim());
  });
  try { await ptPut('pt_masters/recipe/' + recPath(k), next); }
  catch (e) { return 'Not saved: ' + (e.message || e); }
  const masters = Object.assign({}, PTG.masters || {});
  masters.recipe = Object.assign({}, masters.recipe || {}, { [recPath(k)]: next });
  PTG.masters = masters;
  RECIPE_IX = { src: null, map: null };
  RECIPE_FILLED = await recipeFillBlanks([k]);
  return '';
}

/** Write a whole seed in one go — a hundred separate saves is a hundred chances to stop halfway. */
async function recipeSeedRun(rows) {
  if (!mdbCanEdit()) return MDB_NO_EDIT;
  if (!rows.length) return 'There is nothing to seed.';
  const now = new Date().toISOString();
  const patch = {}, keep = {};
  rows.forEach(({ key, rec }) => {
    const next = Object.assign({}, rec, { seededBy: ME.email, seededAt: now });
    RECIPE_FIELDS.forEach(([f, , kind]) => {
      if (!recSaid(next[f])) { delete next[f]; return; }
      next[f] = kind === 'yn' ? (recNorm(next[f]) === 'yes' ? 'yes' : 'no')
        : (MDB_M2.indexOf(f) >= 0 && mdbM2(next[f]) != null ? String(mdbM2(next[f])) : String(next[f]).trim());
    });
    patch['pt_masters/recipe/' + recPath(key)] = next;
    keep[recPath(key)] = next;
  });
  try { await ptPatch(patch); }
  catch (e) { return 'Not saved: ' + (e.message || e); }
  const masters = Object.assign({}, PTG.masters || {});
  masters.recipe = Object.assign({}, masters.recipe || {}, keep);
  PTG.masters = masters;
  RECIPE_IX = { src: null, map: null };
  return '';
}

/**
 * What applying the recipes to the SKUs would change, SKU by SKU.
 *
 * Shown before anything is written, the way the worked-out consumption already is. A blank filled in
 * and a value contradicted are different things and are counted apart: filling a blank is what this
 * is for, and changing 2.7 to 2.8 is a decision.
 */
function recipeApplyPlan(rows) {
  const fill = [], change = [];
  (rows || PTG.mdb || []).forEach(m => {
    const r = recipeOf(m);
    if (!r) return;
    RECIPE_FIELDS.forEach(([f, label, kind]) => {
      if (!recSaid(r[f])) return;
      const want = kind === 'yn' ? (recNorm(r[f]) === 'yes')
        : kind === 'num' ? mdbNum(r[f]) : String(r[f]).trim();
      const had = m[f];
      if (kind === 'yn') {
        if (had === want) return;
        change.push({ sku: m.sku, field: f, label, from: had === true ? 'yes' : 'no', to: want ? 'yes' : 'no' });
        return;
      }
      if (!recSaid(had)) { fill.push({ sku: m.sku, field: f, label, from: '', to: want }); return; }
      if (String(had).trim() === String(want).trim()) return;
      change.push({ sku: m.sku, field: f, label, from: had, to: want });
    });
  });
  return { fill, change };
}

