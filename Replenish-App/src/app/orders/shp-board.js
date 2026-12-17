/* ================= SHP BOARD — Shopify orders, stage by stage (TEST WINDOW) =================
 *
 * Ravi, 28 Oct: "Ek test window banao for only SHP … sath sath me mention kar saku ki ye order kab ready hoga (live nahi karna
 * h, test window m rakhna h)". One row per ORDER LINE, with a column for each stage — printer receive · cut · issued · received ·
 * QC passed · press — and every step is done from the row, in a dialog, through the SAME forms and checks the registers use
 * (the PPC plan, the cutting form, the Job Work issue form, Receive, Waiting for QC, the shipping hand-over).
 *
 * A stage cell reads "waiting − (done moved)": "1 − (0 moved)" until the work is done, "0 − (1 moved)" once it is. The buckets on
 * top count the orders waiting at each stage. A strip in the row (FLOW) shows the whole way of the line — which steps it has been
 * through (green), where it is now (orange), what is still ahead (grey).
 *
 * PRESS (Ravi, 28 Oct: "pressman add karo … press entry hote hi order showing in complete, and complete me hi shipping team accept
 * or not received kar sake"): after QC the pressman presses the pieces — a press entry names who (Keshav, Jagdish, …). From then
 * the line is in the COMPLETE tab, where shipping accepts the pieces (the real hand-over, shpReceive) or says "not received".
 * Press entries and "not received" notes are kept on TEST nodes (pt_shpBoardPress, pt_shpBoardShip): the live registers (the press
 * register has been closed since 5 Oct) are not written. The ready date of each order is on pt_shpBoardTest/<order>__<sku>.
 *
 * LIVE since 28 Oct (Ravi: "ab isko live kardo"). It shows only the Shopify orders the board OWNS — dated from FLOW_BOARD_FROM on
 * (flow-core.js) — and those are planned HERE, not in PPC: the Plan button opens the plan form (flowPpcOpen) and a line with no plan
 * waits in the 'To plan' bucket, never in PPC's. Press entries, "not received" notes and ready dates are on pt_shpBoardPress /
 * pt_shpBoardShip / pt_shpBoardTest (the names date from the test window; the data is real). */
const SHPB_ON = (() => { try { return localStorage.getItem('shpBoard') !== '0'; } catch (e) { return true; } })();   // on for everyone; shpBoard = '0' hides it on one computer
const SHPB_NODE = 'pt_shpBoardTest', SHPB_PRESS = 'pt_shpBoardPress', SHPB_SHIP = 'pt_shpBoardShip';
const SHPB_PRESSMEN = ['Keshav', 'Jagdish', 'Anokhi', 'Mangal', 'Om Prakash', 'Deepak', 'Chetram', 'Kuldeep', 'Shankar'];
let SHPB_FILLCOL = false;
let SHPB = { tab: 'pending', stage: '', ready: {}, press: {}, ship: {}, pressBy: {}, readyAt: 0, busy: false, err: '' };
try { SHPB.group = localStorage.getItem('shpbGroup') === '1'; } catch (e) { /* off */ }
/* PLAN FROM EXCEL (Ravi, 2 Nov: "excel se printer ko plan de saku … sirf plan window ka data aay sara nahi and tick wala option remove"):
 * the lines in the TO PLAN bucket as PPC's sheet — fill Printer (and anything else), Raise = yes, upload; the plan form opens with those lines
 * ticked, 40 at a time (flowXlOpenNext), and its Save raises the print orders. */
const shpbPickKey = r => (typeof flowKey === 'function' ? flowKey(r.orderNo, r.sku) : shpbKey(r.orderNo, r.sku));
const shpbToPlan = pend => pend.filter(r => shpbStages([r]).planW > 0);
const shpbKey = (orderNo, sku) => obUC(orderNo) + '__' + obUC(sku);
/* STATUS and READY DATE of a line, at the END of its row (Ravi, 29 Oct: "press ke end me status ka option chahiye like OOS, and ready date dal sake").
 * Both live on pt_shpBoardTest/<ORDER__SKU> with the pieces taken from ready stock (stockQty): { orderNo, sku, date, status, stockQty, by, at }. */
const SHPB_STATUS = [['', 'In production'], ['OOS', 'OOS — out of stock'], ['Need from printer', 'Need from printer']];
/** A TABLECLOTH that production has marked OOS or Need from printer goes the printer way — plan it, give it to the printer, receive it back, then the rest —
 *  so until it has a plan it waits in "To plan" and nothing downstream is open for it (Ravi, 29 Oct). Only while no work has started on it. */
const shpbIsCloth = r => /tablecloth/i.test(String(r.articleType || r.articleSubtype || r.itemName || ''));
const shpbGated = r => !(+r.cut > 0) && !(+r.issued > 0) && !shpbPlanOf(r) && (shpbIsShp()
  ? ((shpbIsCloth(r) && shpbStatusOf(r) === 'OOS') || shpbStatusOf(r) === 'Need from printer')
  : ((shpbFlowState(r) || {}).bucket === 'ppc'));   // AMZ / B2B / SPY: still waiting in PPC
const shpbStatusOf = r => String((((SHPB || {}).ready || {})[shpbKey(r.orderNo, r.sku)] || {}).status || '');
/** Pieces of this line completed from the India store's ready stock (never more than the line). */
const shpbStockOf = r => Math.max(0, Math.min(+r.qty || 0, parseInt((((SHPB || {}).ready || {})[shpbKey(r.orderNo, r.sku)] || {}).stockQty, 10) || 0));
/** THE STATUS THAT FOLLOWS THE ORDER (Ravi, 29 Oct): OOS / Need from printer is set by hand ONCE; from then on the line's status is the furthest step
 *  its pieces have reached — Printer received, Cut, Issued, Received, QC passed, Pressed, Accepted by shipping — or At printer / Planned once it has a plan.
 *  { label, auto } — auto false means nothing has moved yet, so the hand-set status (or In production) still shows and can be changed. */
function shpbStatusInfo(r, s) {
  s = s || shpbStages([r]);
  const steps = [['handD', 'Accepted by shipping'], ['prsD', shpbIsQuilt(r) ? 'Filled' : 'Pressed'], ['qcD', 'QC passed'], ['recD', 'Received'], ['issD', 'Issued'], ['cutD', 'Cut'], ['prcD', 'Printer received']];
  const hit = steps.find(x => s[x[0]] > 0);
  if (hit) return { label: hit[1], auto: true };
  if (s.stk) return { label: 'From stock', auto: true };
  if (shpbPlanOf(r)) return { label: s.prcA ? 'At printer' : 'Planned', auto: true };
  return { label: shpbStatusOf(r) || 'In production', auto: false };
}
let SHPB_STK = null;   // sku → India store row, taken once per draw (fgiStock is not cheap); null until the ledger is read
const shpbDmy = iso => { const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? m[3] + '-' + m[2] + '-' + m[1] : ''; };
const shpbCanEdit = () => !!(ME.admin || (typeof ptCanEdit === 'function' && ptCanEdit()));
const shpbToday = () => (typeof dToday === 'function' ? dToday() : new Date().toISOString().slice(0, 10));

/** The orders this board owns: Shopify, dated from FLOW_BOARD_FROM on, made by Ridhi. */
const shpbOwns = r => flowBoardOwns(r) && shpbIsMine(r);
/* THE SAME BOARD FOR AMAZON, B2B AND SPY (Ravi, 2 Nov: "jesa SHP board banaya h same thing B2B orders and amazon, shopify (SPY jo order bulk me
 * open krte h) ke liye bhi … ye sare PPC me jane chahiye jo abhi jate h and yaha se bhi plan kar sake"). One view per channel; the SHP board alone
 * OWNS its orders (planned only here, never in PPC). The others are only SHOWN here: they stay in PPC as before, and the Plan button opens the same
 * plan form PPC opens. Their "To plan" is what PPC still has to plan; they have no "Shipping to accept" (they end at the press / the store). */
const SHPB_KINDS = { shpboard: ['shp', 'SHP board — Shopify orders', ''], amzboard: ['amz', 'AMZ board — Amazon orders', 'AMZ'],
  b2bboard: ['b2b', 'B2B board — B2B orders', 'B2B'], spyboard: ['spy', 'SPY board — Shopify bulk orders', 'SPY'] };
const shpbIsBoard = v => !!SHPB_KINDS[v];
const shpbKind = () => { const v = typeof ordView === 'function' ? ordView() : ''; return SHPB_KINDS[v] ? SHPB_KINDS[v][0] : 'shp'; };
const shpbIsShp = () => shpbKind() === 'shp';
/** The lines a board shows: the SHP board its own orders; the others every line of their channel made by Ridhi. */
function shpbBelongs(r) {
  const k = SHPB_KINDS[typeof ordView === 'function' ? ordView() : ''];
  if (!k || k[0] === 'shp') return shpbOwns(r);
  /* EVERY AMAZON ORDER (Ravi, 15 Nov: "jitne bhi amazon ke order h unko amz board me shift krdo"): the AMZ board shows Amazon lines made
   * by another maker too (12 Shree Sai lampshades were missing, CPCLS-CO-002…); only a pillow insert stays off, as it never opens in
   * production. The B2B and SPY boards still show Ridhi's own lines. */
  if (k[0] === 'amz') return String(r.orderNo || '').split('-')[0] === 'AMZ' && !(typeof shpInsertProduct === 'function' && shpInsertProduct(r.sku));
  return String(r.orderNo || '').split('-')[0] === k[2] && shpbIsMine(r);
}
/** The date typed for a line, else the date PPC planned it ready, else its make-to-order due date. */
function shpbReadyOf(r) {
  const k = shpbKey(r.orderNo, r.sku), set = SHPB.ready[k];
  if (set && set.date) return { date: set.date, how: 'set', by: String(set.by || '').split('@')[0] };
  const plan = ((typeof FLOW !== 'undefined' && FLOW && FLOW.ppc) || {})[typeof flowKey === 'function' ? flowKey(r.orderNo, r.sku) : k];
  const pd = plan && plan.dates && plan.dates.ready;
  if (pd) return { date: String(pd).slice(0, 10), how: 'PPC plan' };
  if (r.mtoDue) return { date: r.mtoDue, how: '5 working days' };
  const so = typeof SOX !== 'undefined' && SOX.rows && typeof ordDueIndex === 'function' ? ordDueIndex().get(r.orderNo + '|' + r.sku) : '';
  if (so) return { date: so, how: 'sales order' };
  return { date: '', how: '' };
}
/** Press entries added up per line: { pcs, last (day), men: [names] }. */
function shpbIndexPress(press) {
  const by = {};
  Object.values(press || {}).forEach(e => { if (!e || !e.orderNo) return; const k = shpbKey(e.orderNo, e.sku), x = by[k] || (by[k] = { pcs: 0, last: '', men: [] });
    x.pcs += Math.max(0, +e.pieces || 0); if (String(e.date || '') > x.last) x.last = String(e.date || ''); if (e.pressman && !x.men.includes(e.pressman)) x.men.push(e.pressman); });
  return by;
}
async function shpbLoad(force) {
  if (SHPB.busy || (!force && SHPB.readyAt && Date.now() - SHPB.readyAt < 60e3)) return;
  SHPB.busy = true;
  const get = async n => { try { return (await ptGet(n)) || {}; } catch (e) { SHPB.err = 'Some of the board\'s own records could not be read (' + (e.message || e) + ') — ready dates, press entries and "not received" notes may be missing.'; return {}; } };
  SHPB.err = '';
  [SHPB.ready, SHPB.press, SHPB.ship] = await Promise.all([get(SHPB_NODE), get(SHPB_PRESS), get(SHPB_SHIP)]);
  /* The India store's ledger, once, so the board can say how many pieces of a SKU are ready to complete an order from. */
  if (!Array.isArray(FGI.rows)) { try { FGI.rows = ptList(await ptGet('pt_fgiLedger')); } catch (e) { /* the stock button still reads it when pressed */ } }
  SHPB.pressBy = shpbIndexPress(SHPB.press);
  SHPB.busy = false; SHPB.readyAt = Date.now();
  if (typeof ordView === 'function' && shpbIsBoard(ordView())) renderShpBoard();
}
async function shpbSetReady(key, patch) {
  const [orderNo, sku] = key.split('__'), now = new Date().toISOString();
  const next = Object.assign({}, SHPB.ready[key] || {}, patch, { orderNo, sku, by: ME.email, at: now });
  const empty = !next.date && !next.status && !(parseInt(next.stockQty, 10) > 0) && !(next.fill && (next.fill.code || next.fill.name));
  try {
    if (empty) await ptDelete(SHPB_NODE + '/' + key); else await ptPut(SHPB_NODE + '/' + key, next);
  } catch (e) { return 'Not saved: ' + (e.message || e); }
  SHPB.ready = Object.assign({}, SHPB.ready);
  if (empty) delete SHPB.ready[key]; else SHPB.ready[key] = next;
  return '';
}

/** What the Production flow says of a line that goes to a printer: the printer, the pieces owed and the pieces back (the challan person's receipts). */
let SHPB_FM = { src: null, map: null };
/** The line's flow state (bucket, plan, route…), or null. */
function shpbFlowState(r) {
  let rows; try { rows = typeof flowRows === 'function' ? flowRows() : null; } catch (e) { rows = null; }
  if (!rows) return null;
  if (SHPB_FM.src !== rows) SHPB_FM = { src: rows, map: new Map(rows.map(x => [x.r.orderNo + '|' + x.r.sku, x.s])) };
  return SHPB_FM.map.get(r.orderNo + '|' + r.sku) || null;
}
function shpbFlowOf(r) {
  const s = shpbFlowState(r);
  if (!s || !s.plan || !flowPrinted(s.route) || s.fromStock || flowInHand(s.plan)) return null;
  const q = +r.qty || 0;
  return { printer: (s.plan.printer && (s.plan.printer.code || s.plan.printer.name)) || '', back: Math.max(0, Math.min(q, +s.back || 0)) };
}
/** What was scrapped on a line (Ravi, 27 Nov; switch lineHold): qc — at QC; scrap — those and the karigar's receive together. */
function shpbScrapOf(r) {
  if (typeof flowRejOf !== 'function') return { qc: 0, scrap: 0 };
  const x = flowRejOf(r.orderNo, r.sku);
  return { qc: x.qcNew, scrap: x.scrap };
}
/** The stage figures of a set of lines. For each stage: A = what has ARRIVED (can be worked on), D = what it has DONE and moved on, W = what waits here. */
function shpbStages(lines) {
  const s = { pcs: 0, cutX: 0, cutMv: 0, cutNone: 0, toCut: 0, issX: 0, issMv: 0, toIssue: 0, recX: 0, recMv: 0, qcX: 0, qcMv: 0, ready: 0,
    planA: 0, planW: 0, planD: 0, prcA: 0, prcW: 0, prcD: 0, cutA: 0, cutW: 0, cutD: 0, issA: 0, issW: 0, issD: 0, recA: 0, recW: 0, recD: 0, qcA: 0, qcW: 0, qcD: 0,
    prsA: 0, prsW: 0, prsD: 0, handA: 0, handW: 0, handD: 0, stk: 0 };
  lines.forEach(r => {
    /* q = what is still to be MADE: the line less the pieces completed from ready stock (those go straight to shipping). */
    const q0 = +r.qty || 0, stk = shpbStockOf(r), q = q0 - stk, cap = n => Math.max(0, Math.min(q, +n || 0));
    /* A PIECE REJECTED AT KARIGAR RECEIVE GOES BACK TO ISSUE (Ravi, 14 Nov: order 8180 sat "Stuck" at Receive with nobody holding it —
     * the register closes the entry on a rejection, the board still counted it out). Issued is net of it, so Receive stops waiting
     * on it and Issue shows it again to give out.
     * A SCRAPPED PIECE IS GONE (Ravi, 27 Nov; switch lineHold): it is no longer well cut, and one QC scrapped is no longer issued
     * or received — so Cut asks for a new one and Issue offers what the Job Work form accepts. */
    const gone = shpbScrapOf(r), cutGood = cap((+r.cut || 0) - gone.scrap);
    const iss = cap((+r.issued || 0) - (+r.rejected || 0) - gone.qc), rec = cap((+r.received || 0) - gone.qc), qc = cap(r.pressed);
    const sp = (typeof spOf === 'function' ? spOf(r.orderNo, r.sku) : null) || {}, got = Math.min(q0, Number(sp.handedQty) || (r.handedAt ? q0 : 0));
    /* A QUILT IS NOT PRESSED (Ravi, 4 Nov: "quilt artile press nahi hota h direct filling ke liye jata h"): after QC it goes to the filler
     * vendor, and what comes back filled stands where pressed pieces stand — so Complete, shipping and the reports need no other change. */
    const prs = shpbIsQuilt(r) ? Math.min(qc, cap(shpbFillSum(shpbFillOf(r), 'rec'))) : Math.min(qc, cap(((SHPB.pressBy || {})[shpbKey(r.orderNo, r.sku)] || {}).pcs));
    /* WORK FURTHER ON SAYS IT WAS CUT (Ravi, 30 Nov: 9034 and RBP9628 showed "Cut 8 waiting" although the 8 were issued, received and at QC — the
     * pieces were given to the karigar with no cutting entry on that order). A piece issued, received or passed is past the cutting table, the same
     * rule Printer receive follows: Cut counts at least that many. */
    const cutSeen = Math.max(cutGood, iss, rec, qc);
    s.pcs += q0; s.stk += stk;
    if (r.cutReq) { const c = cutSeen; s.cutX += c; s.cutMv += Math.min(c, iss); s.toCut += Math.max(0, q - c); s.toIssue += Math.max(0, c - iss); }
    else { s.cutNone += q; s.toIssue += Math.max(0, q - iss); }
    s.issX += iss; s.issMv += Math.min(iss, rec);
    s.recX += rec; s.recMv += Math.min(rec, qc);
    s.qcX += qc; s.qcMv += qc;
    s.ready += Math.max(0, qc - got);
    /* TO PLAN holds only what production sent to the printer (status Need from printer, or a tablecloth marked OOS) and nobody has planned yet; every other line sits at its own stage. */
    if (shpbGated(r)) { s.planA += q; s.planW += q; }
    /* A line that goes to a printer can be cut / issued only as far as the printed cloth has come back (flowState does the same). */
    /* WORK FURTHER ON SAYS THE CLOTH CAME (Ravi, 2 Nov: "kuch entry aise h jo issue press ho chuki but show kar rahi printer receive me"): a piece
     * cut, issued, received, passed or pressed is past the printer whatever the challan says — the printer receive counts at least that many. */
    const fl = shpbFlowOf(r), past = Math.max(r.cutReq ? cap(r.cut) : 0, iss, rec, qc, prs), flBack = fl ? Math.min(q, Math.max(+fl.back || 0, past)) : 0;
    const base = shpbGated(r) ? 0 : (fl ? flBack : q);
    if (fl) { s.prcA += q; s.prcD += flBack; s.prcW += q - flBack; }
    const cutDone = r.cutReq ? cutSeen : base;
    if (r.cutReq) { s.cutA += base; s.cutD += cutSeen; s.cutW += Math.max(0, base - cutSeen); }
    s.issA += cutDone; s.issD += iss; s.issW += Math.max(0, cutDone - iss);
    s.recA += iss; s.recD += rec; s.recW += Math.max(0, iss - rec);
    s.qcA += rec; s.qcD += qc; s.qcW += Math.max(0, rec - qc);
    s.prsA += qc; s.prsD += prs; s.prsW += Math.max(0, qc - prs);          // passed QC → the pressman presses it
    s.handA += prs + stk; s.handD += Math.min(got, (prs + stk) || got); s.handW += Math.max(0, prs + stk - got);   // pressed → shipping accepts it
  });
  return s;
}

const SHPB_STAGE_BG = 'background:#fdf0e8', SHPB_PAD = 'padding:3px 7px;';
/* THE STAGES, in the order the work moves — [id, label, action, waiting, done, arrived]. */
const SHPB_STAGES = [['plan', 'To plan', 'plan', 'planW', 'planD', 'planA'], ['prcv', 'Printer receive', 'prcv', 'prcW', 'prcD', 'prcA'], ['cut', 'Cut', 'cut', 'cutW', 'cutD', 'cutA'], ['issue', 'Issue', 'issue', 'issW', 'issD', 'issA'],
  ['receive', 'Receive', 'receive', 'recW', 'recD', 'recA'], ['qc', 'QC pass', 'qc', 'qcW', 'qcD', 'qcA'], ['press', 'Press', 'press', 'prsW', 'prsD', 'prsA'],
  ['hand', 'Shipping to accept', 'accept', 'handW', 'handD', 'handA']];
/* THE "TO …" NAMES (Ravi, 16 Dec): the tab of each step and its table column both read "To …" — what is still to do there. Steps not
 * listed (To plan, Shipping to accept) keep their own name. The step names themselves stay as they are for the status text and the filter note. */
const SHPB_TO_NAMES = { prcv: 'To printer receive', cut: 'To cut', issue: 'To issue', receive: 'To receive', qc: 'To QC pass', press: 'To press' };
const shpbTabName = stage => SHPB_TO_NAMES[stage[0]] || stage[1];
/** One stage cell: "waiting − (done moved)", and the button for the work that is waiting. */
/* EACH BUTTON TO THOSE WHO HOLD ITS WORK (Ravi, 2 Nov: "jiske pas access h wo hi cut issue receive kar pay — abhi cutting wala issue receive ki
 * entry kar pa rha h"). The board lets a person do from the row only what their rights let them do on the register itself: [the rights, any one
 * of them]. An admin does everything. The figures stay for everybody; only the buttons go. */
const SHPB_RIGHT = { plan: ['flppc'], print: ['flppc'], prcv: ['flchl'], cut: ['pcut', 'flcut'], issue: ['pbase', 'flraw'], receive: ['pbase', 'flwip'],
  qc: ['qc'], press: ['ppress', 'qc'], stock: ['fgi'], fill: ['pbase', 'flraw', 'flwip'] };
/* BOARD RIGHTS, ONE PER BUTTON (Ravi, 4 Nov: "access me thoda refine version … jisko jis cheej ka access du wo hi kar pay like cut,
 * issue, receive, qc, press"). Somebody given ANY board right does exactly those steps on the boards and no other — whatever screens
 * they also hold. Somebody given none keeps the rule above (the screens they hold), so nobody's work stops the day this goes live. */
const SHPB_BD = { cut: 'bdCut', issue: 'bdIssue', receive: 'bdRecv', qc: 'bdQc', press: 'bdPress', fill: 'bdFill' };
var SHPB_BD_RIGHTS = Object.values(SHPB_BD);   // var: core/auth.js reads it at sign-in
function shpbMay(act) {
  if (ME.admin) return true;
  const need = SHPB_RIGHT[act];
  if (!need) return true;   // accept / not received: shpCanReceive decides
  if (SHPB_BD[act] && SHPB_BD_RIGHTS.some(k => ME[k])) return !!ME[SHPB_BD[act]];
  return need.some(t => (ME.tabs || []).includes(t));
}
/* THE FILLER VENDOR, QUILTS ONLY (Ravi, 4 Nov: "board me yaha se only for quilt article ke liye filler vendor select kar saku — Filler
 * Vendor · Issued Qty · Received Qty — and iska access view me jodna h"). A quilt's stitched cover goes out to a filling vendor and
 * comes back filled. Kept on the line's own board record (pt_shpBoardTest/<ORDER__SKU>.fill = { code, name, iss: {id: {qty, date,
 * by, at}}, rec: {…} }) — the record the board already reads and writes, so no new rule. The button needs Board — Filler (bdFill). */
const shpbIsQuilt = r => /quilt/i.test([r.articleSubtype, r.articleType, r.itemName].filter(Boolean).join(' '));
const shpbFillOf = r => ((SHPB.ready[shpbKey(r.orderNo, r.sku)] || {}).fill) || null;
const shpbFillSum = (f, k) => Object.values((f && f[k]) || {}).reduce((a, x) => a + (+(x && x.qty) || 0), 0);
const shpbFillers = () => { let all = []; try { all = voAllVendors(); } catch (e) { all = []; }
  const f = all.filter(v => /fill/i.test(String(v.category || ''))); return f.length ? f : all; };
/* THREE COLUMNS AFTER QC (Ravi, 4 Nov: "quilt ke liye press required nahi h and qc ke bad Filler · Qty · Rec"): the filler vendor and
 * its button, the pieces issued to it, the pieces received back filled. A line that is not a quilt shows a dash in all three. */
function shpbFillCell(r, k) {
  const dash = '<td class="num" style="' + SHPB_STAGE_BG + ';' + SHPB_PAD + '"><span class="muted">—</span></td>';
  if (!shpbIsQuilt(r)) return dash + dash + dash;
  const f = shpbFillOf(r), iss = shpbFillSum(f, 'iss'), rec = shpbFillSum(f, 'rec'), qc = shpbStages([r]).qcD;
  const td = (x, al) => '<td style="' + SHPB_STAGE_BG + ';' + SHPB_PAD + 'text-align:' + (al || 'center') + ';white-space:nowrap;line-height:1.25;font-size:11.5px">' + x + '</td>';
  return td((f && (f.name || f.code) ? '<b>' + esc(f.name || f.code) + '</b>' : '<span class="muted">not given</span>')
      + (shpbMay('fill') ? '<div><button type="button" class="ghost" data-shpb-act="fill" data-key="' + esc(k) + '" style="width:auto;padding:0 7px;font-size:10.5px;line-height:18px">Filler</button></div>' : ''), 'left')
    + td('<b style="font-size:13px">' + nf(iss) + '</b>' + (qc > iss ? '<div style="color:#b45309">' + nf(qc - iss) + ' passed QC, not issued</div>' : ''))
    + td('<b style="font-size:13px;color:' + (rec < iss ? '#b45309' : '#166534') + '">' + nf(rec) + '</b>' + (iss > rec ? '<div class="muted">' + nf(iss - rec) + ' with filler</div>' : '')
      + (iss > rec && shpbMay('fill') ? '<div><button type="button" class="ghost" data-shpb-act="fillrec" data-key="' + esc(k) + '" style="width:auto;padding:0 7px;font-size:10.5px;line-height:18px">Receive</button></div>' : ''));
}
async function shpbFillSave(r, v) {
  const key = shpbKey(r.orderNo, r.sku), was = shpbFillOf(r) || {}, all = shpbFillers();
  /* A FILLER NOT ON THE VENDOR LIST (Ravi, 4 Nov: "vendor yadi list me nahi h to manually feed kar sake"): its name is typed, kept with no code */
  const typed = String(v.venTxt || '').trim().replace(/\s+/g, ' ');
  const ven = typed ? { code: '', name: typed } : (all.find(x => String(x.code) === String(v.ven)) || null);
  if (!ven && !was.code && !was.name) return 'Pick the filler vendor, or type its name.';
  const iq = Math.round(+v.iss || 0), rq = Math.round(+v.rec || 0), qty = +r.qty || 0;
  if (iq < 0 || rq < 0) return 'Quantities cannot be below 0.';
  const iss = shpbFillSum(was, 'iss') + iq, rec = shpbFillSum(was, 'rec') + rq;
  const qcd = shpbStages([r]).qcD;
  if (iss > qty) return `Only ${nf(qty)} piece(s) on this line — ${nf(iss)} would be issued.`;
  if (iq > 0 && iss > qcd) return `Only ${nf(qcd)} piece(s) have passed QC — a quilt goes to the filler after QC.`;
  if (rec > iss) return `Only ${nf(iss)} issued — ${nf(rec)} cannot come back.`;
  const now = new Date().toISOString(), id = 'f' + Date.now().toString(36), day = v.date || shpbToday(), by = ME.email || '';
  const next = { code: ven ? String(ven.code || '') : (was.code || ''), name: ven ? String(ven.desc || ven.name || ven.code) : (was.name || ''),
    iss: Object.assign({}, was.iss || {}, iq > 0 ? { [id + 'i']: { qty: iq, date: day, by, at: now } } : {}),
    rec: Object.assign({}, was.rec || {}, rq > 0 ? { [id + 'r']: { qty: rq, date: day, by, at: now } } : {}) };
  return shpbSetReady(key, { fill: next });
}
function shpbCell(a, w, d, act, label, key, title, fmt) {
  const f = fmt || nf;
  if (!a && !d) return '<td class="num" style="' + SHPB_STAGE_BG + ';' + SHPB_PAD + '"><span class="muted">—</span></td>';
  return '<td class="num" style="' + SHPB_STAGE_BG + ';' + SHPB_PAD + 'white-space:nowrap;line-height:1.25" title="' + esc(title || '') + '">'
    + (w ? '<b style="color:#b45309">' + f(w) + '</b>' : '<b style="color:#166534">0</b>') + '<span class="muted" style="font-size:11px"> − (' + f(d) + ' moved)</span>'
    + (w && shpbMay(act) ? '<div><button type="button" class="ghost" data-shpb-act="' + act + '" data-key="' + esc(key) + '" style="width:auto;padding:0 7px;font-size:10.5px;line-height:18px">' + esc(label) + '</button></div>' : '') + '</td>';
}
/* RUNNING CLOTH AT THE PRINTER, NOT PIECES (Ravi, 6 Dec: "aise article jinme running me se article bante h uske liye required fabric
 * dikhe n ki orders pcs"): for an article printed on running cloth (same rule the board-report PDF and the Printing demand report
 * already use — ordPrintAsPcs), the printer is holding running cloth, not cut pieces, until Cut happens — so the Printer receive
 * cell shows the fabric still owed, in metres. A cut-piece article (sent to the printer already cut) keeps showing pieces. Only
 * the display changes here: the piece counts underneath (and the Receive action) are unchanged. */
function shpbPrcvFmt(r) {
  try {
    const m = typeof mdbOf === 'function' ? mdbOf(r.sku) : null, cons = m ? parseFloat(m.consumption) || 0 : 0;
    if (m && cons > 0 && typeof ordPrintAsPcs === 'function' && !ordPrintAsPcs(m)) return n => nf(Math.round(n * cons * 10) / 10) + ' m';
  } catch (e) { /* no master row — pieces, as before */ }
  return null;
}
const shpbLineOf = key => { const [o, k] = String(key).split('__'); return ordLines().find(r => r.orderNo === obUC(o) && r.sku === obUC(k)) || null; };
const shpbPlanOf = r => ((typeof FLOW !== 'undefined' && FLOW && FLOW.ppc) || {})[typeof flowKey === 'function' ? flowKey(r.orderNo, r.sku) : ''] || null;
const shpbPrinterOf = r => { const p = shpbPlanOf(r), pr = p && p.printer; return (pr && (pr.name || pr.code)) || r.printer || ''; };
const shpbIsMine = r => { try { const m = typeof mdbOf === 'function' ? mdbOf(r.sku) : null; return !(m && typeof mdbIsReady === 'function' && mdbIsReady(m)) && !(typeof shpInsertProduct === 'function' && shpInsertProduct(r.sku)); } catch (e) { return true; } };

/** The item, compact: a small picture, what it is, colour • size, the code. */
function shpbItem(r) {
  const what = [r.color, r.size].filter(Boolean).join(' • ');
  /* A LONG NAME WRAPS INSIDE ITS CELL (30 Oct: a Shopify title over the Pcs and Printer columns): the cell has a width, the text breaks to fit it. */
  return '<td style="' + SHPB_PAD + 'text-align:left;min-width:240px;width:260px;max-width:280px;white-space:normal"><div style="display:flex;gap:7px;align-items:center">' + (typeof ptImgSpan === 'function' ? ptImgSpan(r.sku, 30) : '')
    + '<div style="line-height:1.25;min-width:180px;overflow-wrap:break-word"><div style="font-weight:600;font-size:12.5px">' + esc(r.articleSubtype || r.articleType || r.itemName || '—') + '</div>'
    + '<div class="muted" style="font-size:11px">' + esc(what) + ' · <span style="font-family:ui-monospace,monospace">' + esc(r.sku) + '</span></div></div></div></td>';
}
/** PRINTED FABRIC THE LINE NEEDS (Ravi, 2 Dec: metres per piece from the master data × the line's pieces): the same
 *  figure the PPC plan raises (flowFabricFor). No metres known: a red "fabric not set", so the master gets filled. */
/** A fabric's name with any trailing roll-width number taken off — "Sheeting 62" -> "sheeting" — so every width of
 *  the same cloth groups together. '' when the name is only a number or blank (nothing to group it with). */
function shpbFabFamily(fabric) {
  return String(fabric || '').replace(/\s*\d{2,3}\s*$/, '').trim().toLowerCase();
}
/** WHAT IS ON THE SHELF, NOT PER PIECE (Ravi, 2 Dec: "yaha per piece ki jagah ye show kare ki hamare store me kitna
 *  stock h iske liye"): the store balance for this exact fabric + colour. null when the store has not loaded.
 *  ALSO ANOTHER WIDTH (Ravi, same note: "master me man lo 82 ki sheeting lagti h but hamare pas other width me padi
 *  h to wo bhi suggest kare"): when the exact roll is short of what the line needs, every other width of the same
 *  cloth (same family, stripped of its width number) that DOES have some, in the same colour — widest stock first. */
function shpbStockFor(fabric, colour, need) {
  if (typeof stBalances !== 'function' || typeof stMoves !== 'function' || typeof soColKey !== 'function') return { metres: null, alt: [] };
  const c = soColKey(colour), fam = shpbFabFamily(fabric);
  const same = (typeof soFabSame === 'function' ? x => soFabSame(x, fabric) : x => String(x || '').trim().toLowerCase() === String(fabric || '').trim().toLowerCase());
  const cloth = stBalances(stMoves()).filter(b => b.unit === 'm' && b.qty > 0.001 && soColKey(b.colour) === c);
  const exact = cloth.find(b => same(b.fabric));
  const metres = exact ? exact.qty : 0;
  const alt = (metres + 0.005 < (need || 0) && fam) ? cloth.filter(b => !same(b.fabric) && shpbFabFamily(b.fabric) === fam).sort((a, b) => b.qty - a.qty) : [];
  return { metres, alt };
}
function shpbFabric(r) {
  const f = flowFabricFor(cutSkuOf(r.sku) || {}, +r.qty || 0);
  if (!(f.perPc > 0)) return `<td style="${SHPB_PAD}text-align:left;white-space:nowrap" title="${esc(f.why || '')}"><span style="color:#b91c1c;font-size:11.5px;font-weight:600">fabric not set</span></td>`;
  const st = shpbStockFor(f.name, r.color, f.metres);
  const short = st.metres != null && st.metres + 0.005 < f.metres;
  const stockLine = st.metres == null ? '' : `<div class="muted" style="font-size:10.5px${short ? ';color:#b91c1c' : ''}">${nf(st.metres)} m in store</div>`;
  const altLine = st.alt.length ? `<div class="muted" style="font-size:10.5px;color:#b45309">or ${st.alt.map(a => nf(a.qty) + ' m ' + esc(a.fabric)).join(', ')}</div>` : '';
  return `<td class="num" style="${SHPB_PAD}white-space:nowrap" title="${esc([f.name, 'from ' + f.how, nf(f.perPc) + ' m/pc'].filter(Boolean).join(' · '))}"><b>${nf(f.metres)} m</b>`
    + stockLine + altLine + `</td>`;
}
/** THE LINE'S WHOLE WAY, as a strip: done (green), here now (orange), partly done (amber), still ahead (grey). */
function shpbFlowSpans(r, s) {
  const qf = +r.qty || 0, q = qf - shpbStockOf(r), plan = shpbPlanOf(r), fl = shpbFlowOf(r);
  const st = (a, w, d, qq) => (!a && !d) ? 'future' : (w === 0 && d >= (qq == null ? q : qq) ? 'done' : (d > 0 ? 'part' : 'active'));
  const steps = [['Plan', plan ? 'done' : 'na', 'PPC plan'], ['Printer', fl ? (fl.printer ? 'done' : 'active') : 'na', 'Printer given'],
    ['P.recv', fl ? st(s.prcA, s.prcW, s.prcD) : 'na', 'Printed cloth back from the printer'], ['Cut', r.cutReq ? st(s.cutA, s.cutW, s.cutD) : 'na', 'Cut'],
    ['Issue', st(s.issA, s.issW, s.issD), 'Issued to a karigar'], ['Recv', st(s.recA, s.recW, s.recD), 'Received from the karigar'], ['QC', st(s.qcA, s.qcW, s.qcD), 'Passed QC'],
    shpbIsQuilt(r) ? ['Filling', st(s.prsA, s.prsW, s.prsD), 'Back filled from the filler vendor'] : ['Press', st(s.prsA, s.prsW, s.prsD), 'Pressed'], ['Ship', st(s.handA, s.handW, s.handD, qf), 'Accepted by shipping']];
  const look = { done: 'background:#dcfce7;color:#166534', part: 'background:#fef3c7;color:#92400e', active: 'background:#f59e0b;color:#fff;font-weight:700', future: 'background:#f1f5f9;color:#94a3b8' };
  return steps.filter(x => x[1] !== 'na').map(x =>
    `<span title="${esc(x[2])}" style="font-size:10px;padding:1px 5px;border-radius:7px;${look[x[1]]}">${x[1] === 'done' ? '✓ ' : ''}${esc(x[0])}</span>`).join('<span class="muted" style="font-size:9px"> ›</span>');
}
const shpbFlow = (r, s) => '<td style="' + SHPB_PAD + 'text-align:left;white-space:nowrap">' + shpbFlowSpans(r, s) + '</td>';

/** One order line: date, order, ready date, item, flow, pieces, printer, then the stages. */
/** The red "Stuck N days" pill under a line's date (Ravi, 19 Nov — as it was on 13 Nov). */
const shpbStuckPill = x => `<div title="Nothing done on this line since ${esc(shpbDmy(x.since))} — Sundays not counted"><span class="pill" style="background:#dc2626;color:#fff;font-size:10px">Stuck ${nf(x.days)} day${x.days === 1 ? '' : 's'}</span></div>`;
function shpbRow(r) {
  const k = shpbKey(r.orderNo, r.sku), s = shpbStages([r]), rd = shpbReadyOf(r), edit = shpbCanEdit(), late = rd.date && rd.date < dToday();
  const prn = shpbPrinterOf(r);
  const tips = { prcv: 'Owed by the printer − printed cloth received back on the challan', cut: 'Still to cut − cut so far', issue: 'Cut and not yet issued − issued to karigars', receive: 'Out with karigars − received back', qc: 'Received, not checked − passed QC', press: 'Passed QC, not pressed − pressed' };
  const dl = shpbLate(r), stuck = shpbStuck(r), waits = stuck || (dl && dl.tone === 'late' ? dl : null);
  return (dl ? '<tr class="vo-' + dl.tone + '" title="' + esc(dl.why) + '">' : '<tr>') + '<td class="frz" style="' + SHPB_PAD + 'text-align:left;white-space:nowrap;font-size:12px">' + esc(shpbDmy(shpbDateOf(r)))
    + (stuck ? shpbStuckPill(stuck) : '')
    + (waits ? `<div style="font-size:10.5px;color:#b91c1c;white-space:normal;max-width:110px">last step: ${esc(waits.at)}${waits.since ? ' · since ' + esc(shpbDmy(waits.since)) : ''}</div>` : '') + '</td>'
    + '<td style="' + SHPB_PAD + 'text-align:left;white-space:nowrap;line-height:1.25">' + shpbOrderLink(r) + '</td>'
    + shpbItem(r)
    + `<td class="num" style="${SHPB_PAD}"><b>${nf(r.qty)}</b></td>`
    + shpbFabric(r)
    + `<td style="${SHPB_PAD}text-align:left;font-size:11.5px;white-space:nowrap;line-height:1.25">${prn ? '<b>' + esc(prn) + '</b>' : (shpbPlanOf(r) ? '<span class="muted">no printer</span>' : '<b style="color:#b91c1c">not planned</b>')}`
    + (!shpbMay('print') ? '' : `<div><button type="button" class="ghost" data-shpb-act="print" data-key="${esc(k)}" style="width:auto;padding:0 7px;font-size:10.5px;line-height:18px" title="${shpbIsShp() ? 'The plan of this line: printer, fabric, accessories, dates — planned here, not in PPC' : 'The plan of this line — the same plan PPC raises; the line stays in PPC too'}">${shpbPlanOf(r) ? (prn ? 'Change' : 'Plan') : 'Plan'}</button></div>`) + '</td>'
    + shpbCell(s.prcA, s.prcW, s.prcD, 'prcv', 'Receive', k, tips.prcv, shpbPrcvFmt(r))
    + (!r.cutReq ? `<td class="num" style="${SHPB_STAGE_BG};${SHPB_PAD}"><span class="muted" style="font-size:11px">not needed</span></td>` : shpbCell(s.cutA, s.cutW, s.cutD, 'cut', 'Cut', k, tips.cut))
    + shpbCell(s.issA, s.issW, s.issD, 'issue', 'Issue', k, tips.issue)
    + shpbCell(s.recA, s.recW, s.recD, 'receive', 'Receive', k, tips.receive)
    + shpbCell(s.qcA, s.qcW, s.qcD, 'qc', 'QC pass', k, tips.qc)
    + (SHPB_FILLCOL ? shpbFillCell(r, k) : '')
    + (shpbIsQuilt(r) ? `<td class="num" style="${SHPB_STAGE_BG};${SHPB_PAD}"><span class="muted" style="font-size:11px">not needed</span></td>` : shpbCell(s.prsA, s.prsW, s.prsD, 'press', 'Press', k, tips.press))
    + shpbStatusCell(r, k, rd, late, edit) + '</tr>';
}
/* The order number, and under it the buyer of a B2B order (Ravi, 21 Nov: so the board shows whose order it is at a glance —
 * the same buyer Order Console and PPC show, from ordBuyerOf). Nothing under it for Shopify, Amazon or SPY. */
function shpbOrderLink(r) {
  const buyer = ordBuyerOf(r.orderNo);
  return '<a href="#" data-ordj="' + esc(r.orderNo) + '" style="color:inherit;text-decoration:underline dotted;font-weight:700">'
    + esc(String(r.shopOrderNo || r.orderNo).replace(/^#\s*/, '')) + '</a>'
    + (buyer ? '<div style="font-size:11.5px;font-weight:600;white-space:normal;max-width:180px">' + esc(buyer) + '</div>' : '');
}
/** THE LAST COLUMN: the line's status (In production / OOS / Delayed / On hold), the date it will be ready, and the way to complete it from ready stock. */
function shpbStatusCell(r, k, rd, late, edit) {
  const sx = shpbStages([r]), inf = shpbStatusInfo(r, sx), st = inf.auto ? '' : shpbStatusOf(r), stk = shpbStockOf(r), have = SHPB_STK ? Math.floor(((SHPB_STK.get(obUC(r.sku)) || {}).current) || 0) : null;
  const left = Math.max(0, (+r.qty || 0) - stk - sx.prsD);
  const badge = inf.auto ? `<b style="color:#166534" title="Follows the order by itself">${esc(inf.label)}</b>` : (st ? `<b style="color:${st === 'OOS' ? '#b91c1c' : '#b45309'}">${esc(st)}</b>` : '<span class="muted">In production</span>');
  return '<td style="' + SHPB_PAD + 'text-align:left;white-space:nowrap;line-height:1.3">'
    + (edit && !inf.auto ? '<select data-shpb-status="' + esc(k) + '" style="font-size:11px;height:22px;padding:0 3px;width:auto;' + (st === 'OOS' ? 'color:#b91c1c;font-weight:700' : '') + '" title="Where this order stands">'
      + SHPB_STATUS.map(o => '<option value="' + esc(o[0]) + '"' + (o[0] === st ? ' selected' : '') + '>' + esc(o[1]) + '</option>').join('') + '</select>' : badge)
    + '<div>' + (edit ? '<input type="date" data-shpb-ready="' + esc(k) + '" value="' + esc(rd.date) + '" style="width:118px;padding:0 3px;font-size:11px;height:22px' + (late ? ';color:#b91c1c' : '') + '" title="When production will have this order ready">'
        : '<span style="font-size:11.5px">' + esc(shpbDmy(rd.date) || '—') + '</span>')
      + (rd.how ? ' <span class="muted" style="font-size:10px">' + (rd.how === 'set' ? 'set' + (rd.by ? ' · ' + esc(rd.by) : '') : esc(rd.how)) + '</span>' : '') + '</div>'
    + (stk ? '<div><span class="pill" style="background:#dcfce7;color:#166534" title="Completed from the ready stock in the India store, handed to shipping">' + nf(stk) + ' from stock</span></div>' : '')
    + (edit && left > 0 && have !== 0 && shpbIsShp() && shpbMay('stock') ? '<div><button type="button" class="ghost" data-shpb-act="stock" data-key="' + esc(k) + '" style="width:auto;padding:0 7px;font-size:10.5px;line-height:18px" title="Complete this order from pieces already made and held in the India store">From stock' + (have ? ' (' + nf(have) + ')' : '') + '</button></div>' : '')
    /* SHIP BY MCF / BACK TO SALES (Ravi, 14 Nov: "ek option or add krna h back to sales team ya direct ek option that show ki ye order MCF me
     * baha se ship karo jisase ye order yaha se close ho sake"). MCF closes the line here with that reason (orders/close-lines.js); Back to
     * sales puts it with the sales team (flow/flow-back.js) — it leaves the board until they send it again.
     * Back to sales is on EVERY board (Ravi, 17 Dec: "back to sale wala option sabhi board par add kardo"); Ship by MCF stays on the SHP board. */
    + (r.open && ((shpbIsShp() && shpbCanMcf()) || shpbCanBack()) ? '<div style="display:flex;gap:4px;margin-top:2px">'
      + (shpbIsShp() && shpbCanMcf() ? '<button type="button" class="ghost" data-shpb-act="mcf" data-key="' + esc(k) + '" style="width:auto;padding:0 7px;font-size:10.5px;line-height:18px" title="Ship this line from Amazon by MCF — it closes here">Ship by MCF</button>' : '')
      + (shpbCanBack() ? '<button type="button" class="ghost" data-shpb-act="back" data-key="' + esc(k) + '" style="width:auto;padding:0 7px;font-size:10.5px;line-height:18px" title="Send to the sales team with what is wrong">Back to sales</button>' : '')
      + '</div>' : '')
    + '</td>';
}

/** What the board shows now. PENDING = lines with pieces not yet pressed; COMPLETE = lines pressed (waiting for shipping, or handed over) and closed ones. */
/* LATE AT ITS STAGE (Ravi, 16 Nov — MIS meeting, printer delays; in place of "Stuck > 24h" of 13 Nov). A pending line is measured
 * where its work waits now — the first stage holding pieces — against the date PPC planned for that stage:
 *   printer receive, cut → the Cut date · issue, receive, QC → the QC date · press / filler, shipping → the Ready date (shpbReadyOf)
 * red once past it, yellow on it and the day before, white otherwise. A stage with no date (a line not planned, or no date set for
 * that stage) is red when nothing has happened on the line for 7 days, every day counted. A red row keeps "last step: … since …".
 * Display only: a line whose flow cannot be read is never coloured. */
const SHPB_LATE_DAYS = 7;
const SHPB_DUE_OF = { prcv: 'cut', cut: 'cut', issue: 'qc', receive: 'qc', qc: 'qc', press: 'ready', hand: 'ready' };
const SHPB_DUE_NAME = { cut: 'Cut', qc: 'QC', ready: 'Ready' };
const shpbDaysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
/** The last day anything happened to a line — every date its own flow shows (ordered, plan, printer, cloth back, cut, issued, received, QC, filler, press). */
function shpbLastMove(r) {
  let best = '';
  try { shpbSteps(r).forEach(x => String(x.when || '').replace(/(\d{2})-(\d{2})-(\d{4})/g, (t, d, mo, y) => { const iso = y + '-' + mo + '-' + d; if (iso > best) best = iso; return t; })); }
  catch (e) { /* a line whose flow cannot be read is never coloured */ }
  return best;
}
/** The stage where the line's work waits now — the first one holding pieces — or '' when nothing waits. */
function shpbStageNow(r) {
  const s = shpbStages([r]), st = SHPB_STAGES.find(x => s[x[3]] > 0);
  return st ? st[0] : '';
}
/** The date that stage was planned to be done by: the plan's Cut or QC date, or the line's Ready date; '' when none was set. */
function shpbStageDue(r, stage) {
  const k = SHPB_DUE_OF[stage];
  if (!k) return '';
  if (k === 'ready') return shpbReadyOf(r).date || '';
  const p = shpbPlanOf(r);
  return String((p && p.dates && p.dates[k]) || '').slice(0, 10);
}
/* THE STUCK PILL, BACK (Ravi, 19 Nov: "add the stuck pill on each order back"). Beside the row colour, which says late against the
 * plan, a red "Stuck N days" under the date says how long a pending line has sat: nothing done on it for a whole working day,
 * Monday to Saturday, Sundays not counted (the 13 Nov rule), with "last step: … since …" under it. Display only. */
const SHPB_STUCK_DAYS = 1;
/** Working days (Monday–Saturday) wholly between two ISO days. */
function shpbWorkDaysBetween(a, b) {
  const t0 = Date.parse(a + 'T00:00:00Z'), t1 = Date.parse(b + 'T00:00:00Z');
  if (!(t0 < t1)) return 0;
  let n = 0;
  for (let t = t0 + 864e5; t < t1; t += 864e5) if (new Date(t).getUTCDay() !== 0) n++;
  return n;
}
/** { days, since, at } for a pending line nothing has happened to for a whole working day, else null. */
function shpbStuckNow(r, today) {
  if (!r.open) return null;
  const last = shpbLastMove(r), days = last ? shpbWorkDaysBetween(last, today) : 0;
  return days >= SHPB_STUCK_DAYS ? { days, since: last, at: shpbStatusInfo(r).label } : null;
}
let SHPB_LATEC = { sig: null, map: new Map() };
/** A line's two marks on the board, worked out once until its records change: late against its stage date, and stuck. */
function shpbMarks(r) {
  const today = shpbToday(), sig = [today, PT.base, PT.cut, (typeof QC !== 'undefined' && QC.checks) || null, SHPB.ready, SHPB.press,
    (typeof FLOW !== 'undefined' && FLOW && FLOW.ch) || null, (typeof FLOW !== 'undefined' && FLOW && FLOW.ppc) || null];
  if (!SHPB_LATEC.sig || SHPB_LATEC.sig.some((x, i) => x !== sig[i])) SHPB_LATEC = { sig, map: new Map() };
  const k = shpbKey(r.orderNo, r.sku);
  if (!SHPB_LATEC.map.has(k)) SHPB_LATEC.map.set(k, { late: shpbLateNow(r, today), stuck: shpbStuckNow(r, today) });
  return SHPB_LATEC.map.get(k);
}
/** { tone: 'late' | 'near', at, since, why } for a pending line late or nearly due at its stage, else null. */
const shpbLate = r => shpbMarks(r).late;
/** { days, since, at } for a pending line stuck a working day or more, else null. */
const shpbStuck = r => shpbMarks(r).stuck;
function shpbLateNow(r, today) {
  if (!r.open) return null;
  const stage = shpbStageNow(r);
  if (!stage) return null;
  const due = shpbStageDue(r, stage), last = shpbLastMove(r), at = shpbStatusInfo(r).label;
  if (due) {
    const d = shpbDaysBetween(due, today), name = SHPB_DUE_NAME[SHPB_DUE_OF[stage]];
    if (d > 0) return { tone: 'late', at, since: last, why: nf(d) + ' day' + (d === 1 ? '' : 's') + ' past its ' + name + ' date (' + shpbDmy(due) + ')' };
    if (d >= -1) return { tone: 'near', at, since: last, why: (d === 0 ? 'its ' + name + ' date is today' : 'its ' + name + ' date is tomorrow') + ' (' + shpbDmy(due) + ')' };
    return null;
  }
  const idle = last ? shpbDaysBetween(last, today) : 0;
  return idle >= SHPB_LATE_DAYS ? { tone: 'late', at, since: last, why: 'no ' + (stage === 'plan' ? 'plan' : 'date for this stage') + ' and nothing done for ' + nf(idle) + ' days' } : null;
}
function shpbView() {
  const f = Object.assign(ordFilters(), { dateOf: shpbDateOf }), all = ordLines().filter(r => shpbBelongs(r) && !(typeof flowIsBack === 'function' && flowIsBack(r))), shown = ordApply(all, f);
  const sOf = r => shpbStages([r]);
  const pend = shown.filter(r => r.open && sOf(r).prsD + sOf(r).stk < (+r.qty || 0));
  const done = shown.filter(r => { if (!r.open) return true; return sOf(r).prsD > 0 || sOf(r).stk > 0; });
  const stg = SHPB_STAGES.find(x => x[0] === SHPB.stage);
  let list = SHPB.tab === 'done' ? (stg && stg[0] === 'hand' ? done.filter(r => r.open && sOf(r)[stg[3]] > 0) : done) : (stg && stg[0] !== 'hand' ? pend.filter(r => sOf(r)[stg[3]] > 0) : pend);
  if (SHPB.late && SHPB.tab !== 'done') list = list.filter(r => (shpbLate(r) || {}).tone === 'late');
  return { f, all, shown, pend, done, list };
}

const shpbStagesShown = () => SHPB_STAGES.filter(x => shpbIsShp() || x[0] !== 'hand');
function renderShpBoard() {
  if (!$('odTable')) return;
  /* AMZ / B2B / SPY have no "Shipping to accept" list. */
  if (!shpbIsShp() && SHPB.stage === 'hand') SHPB.stage = '';
  /* SHIPPING TO ACCEPT ONLY: the one list this account works — pieces pressed and waiting for shipping — without the buckets, the tabs, the view
   * picker or Close lines. */
  /* the SHP board alone (ME.shpBoardOnly, core/auth.js): no picker to the Order Console's other views, no Close lines or Export */
  if (ME.shpBoardOnly) {
    ['odClose', 'odExport'].forEach(id => { const b = $(id); if (b && b.classList) b.classList.add('hide'); });
    /* the picker stays, offering the four boards only (19 Nov: Laxmi could not reach the AMZ board) */
    const vw = $('odView');
    if (vw && vw.options) [...vw.options].forEach(o => { const ok = shpbIsBoard(o.value); o.hidden = !ok; o.disabled = !ok; });
  }
  if (ME.shpAccOnly) { SHPB.tab = 'done'; SHPB.stage = 'hand'; ['odView', 'odClose', 'odExport'].forEach(id => { const b = $(id); if (b && b.classList) b.classList.add('hide'); }); }
  if (!SHPB.readyAt && !SHPB.busy) shpbLoad(true);
  SHPB_STK = Array.isArray(FGI.rows) ? fgiStock() : null;
  const { f, all, pend, done, list } = shpbView(), tab = SHPB.tab;
  ptFill('odArt', ordApply(all, f, 'art').map(r => r.articleType), 'All articles');
  ptFill('odSub', ordApply(all, f, 'sub').map(r => r.articleSubtype), 'All subtypes');
  ptFill('odCol', ordApply(all, f, 'col').map(r => r.color), 'All colors');
  ptFill('odSz', ordApply(all, f, 'sz').map(r => r.size), 'All sizes');
  const tabBtn = (v, t) => `<button type="button" data-shpb-tab="${v}" style="height:36px;padding:0 16px;border-radius:999px;font:inherit;font-weight:700;cursor:pointer;box-shadow:none;transform:none;`
    + (tab === v ? 'background:#15803D;color:#fff;border:1px solid #15803D' : 'background:#fff;color:#17202B;border:1px solid #D5DCE5') + `">${t}</button>`;
  /* PENDING PIECES next to the pending lines (Ravi, 14 Dec: "order pending ke sath total pending qty bhi"): what is still to be made and shipped on the lines shown — the line's pieces less those pressed or completed from stock. */
  /* COMPLETE shows its pieces beside the count, as Order pending does (Ravi, 15 Dec: "complete me bhi qty show ho"). */
  const donePcs = done.reduce((a, r) => a + (+r.qty || 0), 0);
  const pendPcs = pend.reduce((a, r) => { const s = shpbStages([r]); return a + Math.max(0, (+r.qty || 0) - s.prsD - s.stk); }, 0);
  /* THE BUCKETS: how many orders wait at each stage, and how many pieces. A click shows only those lines; click again for all. */
  const bucket = x => { const src = x[0] === 'hand' ? done.filter(r => r.open) : pend,   // a closed line waits for nobody (28 Nov: 124 shown, 4 waiting)
       ls = src.filter(r => shpbStages([r])[x[3]] > 0), pcs = ls.reduce((a, r) => a + shpbStages([r])[x[3]], 0), on = SHPB.stage === x[0];
    return `<button type="button" data-shpb-stage="${x[0]}" title="Show only the lines waiting at ${esc(x[1])}" style="padding:6px 12px;border-radius:12px;font:inherit;cursor:pointer;box-shadow:none;transform:none;text-align:left;line-height:1.25;`
      + (on ? 'background:#b45309;color:#fff;border:1px solid #b45309' : 'background:#fdf0e8;color:#17202B;border:1px solid #f0cdb5') + `"><b>${esc(shpbTabName(x))}</b> <span style="font-weight:700">(${nf(new Set(ls.map(r => r.orderNo)).size)})</span>`
      + `<div style="font-size:10.5px;opacity:.85">orders · ${nf(pcs)} pcs</div></button>`; };
  /* No title and no KPI cards (Ravi, 28 Oct) — the buckets are the summary. */
  /* ONE LINE: the stage buckets, and the two tabs at the right end (Ravi, 28 Oct: no "Waiting at:", no long note, the tabs up with the buckets). */
  $('odKpis').innerHTML = ME.shpAccOnly ? `<div style="margin:2px 0 8px;font-weight:700;font-size:15px">Shipping to accept · ${nf(done.filter(r => r.open && shpbStages([r]).handW > 0).length)} line(s)</div>`
    : `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:2px 0 8px">${shpbStagesShown().map(bucket).join('')}`
    + (() => { const n = pend.filter(r => (shpbLate(r) || {}).tone === 'late').length, on = !!SHPB.late;
        return `<button type="button" data-shpb-late="1" title="Pending lines past the date planned for the stage they are at — or, with no date, nothing done for 7 days" style="height:36px;padding:0 14px;border-radius:999px;font:inherit;font-weight:700;cursor:pointer;box-shadow:none;transform:none;`
          + (on ? 'background:#b91c1c;color:#fff;border:1px solid #b91c1c' : 'background:#fef2f2;color:#b91c1c;border:1px solid #fecaca') + `">Late · ${nf(n)}</button>`; })()
    /* THE REPORT BUCKET (23 Nov, orders/board-report.js): what is pending at each step and printer, as a PDF to send on WhatsApp */
    + (typeof renderShpBoardReport === 'function' && brMay() ? `<button type="button" data-shpb-report="1" title="What is pending at each step — each printer on its own — as a PDF to send on WhatsApp" style="height:36px;padding:0 14px;border-radius:999px;font:inherit;font-weight:700;cursor:pointer;box-shadow:none;transform:none;`
      + (SHPB.report ? 'background:#1D4ED8;color:#fff;border:1px solid #1D4ED8' : 'background:#eef3fe;color:#1D4ED8;border:1px solid #c7d6fb') + `">Report</button>` : '')
    /* GROUP BY SKU (Ravi, 23 Nov: "same sku me multiple orders h to unko combine krke dekhne ka option … sku grouping yaha karni h report me nahi") */
    + `<button type="button" data-shpb-group="1" title="Lines of the same SKU together, with the SKU's total pieces and orders above them" style="height:36px;padding:0 14px;border-radius:999px;font:inherit;font-weight:700;cursor:pointer;box-shadow:none;transform:none;`
      + (SHPB.group ? 'background:#7c3aed;color:#fff;border:1px solid #7c3aed' : 'background:#f5f3ff;color:#6d28d9;border:1px solid #ddd6fe') + `">Group by SKU</button>`
    + `<div style="display:flex;gap:8px;margin-left:auto">${tabBtn('pending', 'Order pending · ' + nf(pend.length) + ' · ' + nf(pendPcs) + ' pcs')}${tabBtn('done', 'Complete · ' + nf(done.length) + ' · ' + nf(donePcs) + ' pcs')}</div></div>`
    + (tab === 'pending' && shpbMay('plan') ? (() => {
      const can = shpbToPlan(pend).length, left = typeof FLOW_XL_IMP !== 'undefined' && FLOW_XL_IMP.length ? flowXlLeft().length : 0;
      const b = 'height:34px;padding:0 14px;border-radius:12px;font:inherit;font-weight:700;cursor:pointer;box-shadow:none;transform:none;width:auto;';
      return can || left ? `<div style="display:flex;gap:8px;align-items:center;margin:0 0 8px">`
        + (can ? `<button type="button" class="ghost" data-shpb-xlout="1" style="${b}" title="The ${nf(can)} line(s) in To plan, as the PPC sheet — fill Printer and Raise = yes">Excel — To plan (${nf(can)})</button>` : '')
        + `<button type="button" class="ghost" data-shpb-xlin="1" style="${b}" title="Upload the filled sheet — rows marked Raise = yes open in the plan form">Import plan</button><input type="file" accept=".xlsx,.csv" data-shpb-xlfile="1" class="hide">`
        + (left ? `<button type="button" data-shpb-xlnext="1" style="${b}">Open imported (${nf(left)})</button>` : '')
        + `<span class="muted" style="font-size:12px">fill Printer and Raise = yes, then Import plan · the form opens 40 lines at a time</span></div>` : '';
    })() : '');
  $('odMsg').className = SHPB.err ? 'err' : 'muted';
  $('odMsg').textContent = SHPB.err || '';

  if (SHPB.report && typeof renderShpBoardReport === 'function' && brMay()) return renderShpBoardReport(pend, done);
  if (tab === 'done') return renderShpBoardDone(list);
  if (!list.length) { ptEmpty('odTable', SHPB.stage ? 'No line is waiting at that stage.' : 'No ' + ({ shp: 'Shopify', amz: 'Amazon', b2b: 'B2B', spy: 'SPY' }[shpbKind()]) + ' order is pending.'); return; }
  SHPB_FILLCOL = list.some(shpbIsQuilt);   // the Filler vendor column only when a quilt is on the list
  const rows = ordNewest(list.slice().sort((a, b) => shpbDateOf(a).localeCompare(shpbDateOf(b)) || a.orderNo.localeCompare(b.orderNo) || a.sku.localeCompare(b.sku)));
  const th = (t, c) => `<th class="${c || ''}" style="${SHPB_PAD}${c === 'num' ? SHPB_STAGE_BG : ''}">${t}</th>`;
  const head = '<thead><tr><th class="frz" style="' + SHPB_PAD + 'text-align:left">Date</th><th style="' + SHPB_PAD + 'text-align:left">Order ID</th><th style="' + SHPB_PAD + 'text-align:left">Item</th>'
    + '<th class="num" style="' + SHPB_PAD + '">Pcs</th><th class="num" style="' + SHPB_PAD + '" title="What the line needs (master data × pieces), what is on the shelf for it, and any other width of the same cloth that has some when the exact roll is short">Printed fabric</th><th style="' + SHPB_PAD + 'text-align:left">Printer</th>'
    + ['prcv', 'cut', 'issue', 'receive', 'qc'].map(id => SHPB_TO_NAMES[id]).concat(SHPB_FILLCOL ? ['Filler', 'Qty', 'Rec'] : [], [SHPB_TO_NAMES.press]).map(h => th(h, 'num')).join('') + '<th style="' + SHPB_PAD + 'text-align:left">Status · ready by</th></tr></thead>';
  /* 100 AT A TIME (20 Nov, "order console bahut hang"): 300 rows were ~1.1 MB of table on every redraw. Show more adds 100. */
  const cap = Math.max(SHPB_SHOW_STEP, SHPB.show || 0), cols = SHPB_FILLCOL ? 15 : 12;
  /* GROUP BY SKU: the SKU's lines one under another (the oldest SKU first), each SKU with a line of its own — total pieces, orders, the
   * pieces waiting at the bucket picked. Every line keeps its own buttons: work is still entered against an order. */
  let body;
  if (SHPB.group) {
    const g = new Map(); rows.forEach(r => { const k = obUC(r.sku); (g.get(k) || g.set(k, []).get(k)).push(r); });
    const stg = SHPB_STAGES.find(x => x[0] === SHPB.stage);
    const groups = [...g.values()].sort((a, b) => b.length - a.length || shpbDateOf(a[0]).localeCompare(shpbDateOf(b[0])));
    const flat = []; groups.forEach(ls => { flat.push({ head: ls }); ls.forEach(r => flat.push({ r })); });
    let n = 0; const out = [];
    for (const x of flat) {
      if (x.r) { if (n >= cap) break; n++; out.push(shpbRow(x.r)); continue; }
      if (n >= cap) break;
      const ls = x.head, r0 = ls[0], pcs = ls.reduce((a, r) => a + (+r.qty || 0), 0), at = stg ? ls.reduce((a, r) => a + (+shpbStages([r])[stg[3]] || 0), 0) : 0;
      out.push(`<tr><td colspan="${cols}" style="${SHPB_PAD}text-align:left;background:#f5f3ff;border-top:2px solid #ddd6fe">`
        + `<b>${esc(r0.sku)}</b> · ${esc([r0.articleSubtype, r0.color, r0.size].filter(Boolean).join(' · '))}`
        + ` — <b>${nf(pcs)} pcs</b> in ${nf(new Set(ls.map(r => r.orderNo)).size)} order${ls.length === 1 ? '' : 's'}`
        + (stg ? ` · <b>${nf(at)}</b> waiting at ${esc(stg[1])}` : '') + `</td></tr>`);
    }
    body = out.join('');
  } else body = rows.slice(0, cap).map(shpbRow).join('');
  $('odTable').innerHTML = head + '<tbody>' + body + '</tbody>'
    + (rows.length > cap ? '<tfoot><tr><td colspan="' + cols + '" class="muted" style="padding:10px;text-align:left">Showing the first ' + nf(cap) + ' of ' + nf(rows.length) + ' lines '
      + '<button type="button" class="ghost" data-shpb-more="1" style="margin:0 8px;padding:3px 12px">Show ' + nf(Math.min(SHPB_SHOW_STEP, rows.length - cap)) + ' more</button> or search / filter to narrow them. Export has all of them.</td></tr></tfoot>' : '');
}

/** COMPLETE: pressed lines waiting for shipping (Accept / Not received), then handed-over lines, newest day first. */
function renderShpBoardDone(list) {
  if (!list.length) { ptEmpty('odTable', SHPB.stage === 'hand' ? 'Nothing is waiting for shipping to accept.' : 'Nothing is pressed or handed over yet.'); return; }
  const waiting = !shpbIsShp() ? [] : list.filter(r => r.open && shpbStages([r]).handW > 0).sort((a, b) => String(a.orderDate).localeCompare(String(b.orderDate)) || a.orderNo.localeCompare(b.orderNo));
  const rest = list.filter(r => !waiting.includes(r)).map(r => ({ r, at: String(r.handedAt || r.shopDoneAt || (shpbIsShp() ? '' : ((SHPB.pressBy || {})[shpbKey(r.orderNo, r.sku)] || {}).last || r.openIso || '')) })).sort((a, b) => b.at.localeCompare(a.at) || a.r.orderNo.localeCompare(b.r.orderNo)).slice(0, 500);
  const edit = shpbCanEdit() || !!ME.shpAccOnly;
  const th = t => `<th style="${SHPB_PAD}text-align:left">${t}</th>`;
  const head = `<thead><tr>${th('Date')}${th('Order ID')}${th('Item')}<th class="num" style="${SHPB_PAD}">Pcs</th>${th('Pressed')}<th class="num" style="${SHPB_PAD}">Accepted</th>${th('Shipping')}</tr></thead>`;
  const common = r => { const s = shpbStages([r]), px = (SHPB.pressBy || {})[shpbKey(r.orderNo, r.sku)] || {};
    const stk = shpbStockOf(r), pr = px.pcs ? `<b>${nf(Math.min(px.pcs, +r.qty || 0))}</b> <span class="muted" style="font-size:11px">${esc((px.men || []).join(', '))}${px.last ? ' · ' + esc(shpbDmy(px.last)) : ''}</span>` : '';
    return { s, press: pr + (stk ? `<div style="font-size:11px"><b>${nf(stk)}</b> from stock</div>` : '') || '<span class="muted">—</span>' }; };
  const wRow = r => { const { s, press } = common(r), k = shpbKey(r.orderNo, r.sku), ns = (SHPB.ship || {})[k], pd = ((SHPB.pressBy || {})[k] || {}).last || '';
    return `<tr><td style="${SHPB_PAD}white-space:nowrap;font-size:12px">${esc(shpbDmy(pd || shpbDateOf(r)))}</td><td style="${SHPB_PAD}text-align:left">${shpbOrderLink(r)}</td>${shpbItem(r)}<td class="num" style="${SHPB_PAD}"><b>${nf(r.qty)}</b></td>`
      + `<td style="${SHPB_PAD}text-align:left;white-space:nowrap">${press}</td><td class="num" style="${SHPB_PAD}">${nf(s.handD)}</td>`
      + `<td style="${SHPB_PAD}text-align:left;white-space:nowrap">${nf(s.handW)} to accept `
      + (ns && ns.state === 'notrecv' ? `<span class="pill pill-out" title="${esc((ns.by || '').split('@')[0] + ' · ' + (ns.note || ''))}">not received${ns.note ? ' · ' + esc(String(ns.note).slice(0, 30)) : ''}</span> ` : '')
      + (edit ? `<button type="button" data-shpb-act="accept" data-key="${esc(k)}" style="width:auto;padding:0 9px;font-size:11px;line-height:20px">Accept</button> <button type="button" class="ghost" data-shpb-act="notrecv" data-key="${esc(k)}" style="width:auto;padding:0 9px;font-size:11px;line-height:20px">Not received</button>` : '') + '</td></tr>'; };
  let prev = '';
  const hRow = ({ r, at }) => { const day = ptIsoDate(at) || '', first = day !== prev, c = common(r); prev = day;
    return (first ? `<tr><td colspan="7" style="${SHPB_PAD}text-align:left;background:#eef2f7;font-weight:700;font-size:12px">${esc(shpbDmy(day) || 'no date')} — ${shpbIsShp() ? 'handed to shipping' : 'complete'}</td></tr>` : '')
      + `<tr><td style="${SHPB_PAD}white-space:nowrap;font-size:12px">${esc(shpbDmy(day))}</td><td style="${SHPB_PAD}text-align:left">${shpbOrderLink(r)}</td>${shpbItem(r)}<td class="num" style="${SHPB_PAD}">${nf(r.qty)}</td>`
      + `<td style="${SHPB_PAD}text-align:left">${c.press}</td><td class="num" style="${SHPB_PAD}">${nf(Math.min(+r.qty || 0, r.handedAt ? +r.qty || 0 : c.s.handD))}</td>`
      + `<td style="${SHPB_PAD}text-align:left;font-size:12px">${!shpbIsShp() ? (r.open ? 'Pressed' : 'Complete') : r.handedAt ? 'Handed over' + (r.handedBy ? ' · ' + esc(String(r.handedBy).split('@')[0]) : '') : esc(typeof SHP_DONE_TXT === 'function' ? SHP_DONE_TXT(r.shopDoneWhy) : 'Closed')}</td></tr>`; };
  $('odTable').innerHTML = head + '<tbody>'
    + (waiting.length ? `<tr><td colspan="7" style="${SHPB_PAD}text-align:left;background:#fdf0e8;font-weight:700;font-size:12px">Waiting for shipping to accept — ${nf(waiting.length)} line(s)</td></tr>` + waiting.map(wRow).join('') : '')
    + rest.map(hRow).join('') + '</tbody>';
}

/** What an export row says about how far the line has got (Ravi, 15 Dec: "itni qty issue me h, itni receive me h, itni complete ho chuki"):
 *  [complete qty, pending qty, where the pending pieces stand, Complete? yes/no]. Complete = through the last step the board has for the line:
 *  pressed (a quilt: filled) on the Shopify board, QC passed on AMZ / B2B / SPY (nothing is recorded at Press there — Ravi, 15 Dec, order
 *  AMZ-01122026-01-SEA showed 0 complete with 11,115 pieces through QC) — plus the pieces that came from ready stock. The rest stands at the
 *  steps that still hold it (the same waiting counts the stage columns give). A closed line is complete. */
function shpbDoneInfo(r, s) {
  const q = +r.qty || 0, last = shpbIsShp() || shpbIsQuilt(r) ? (+s.prsD || 0) : Math.max(+s.qcD || 0, +s.prsD || 0);
  const done = r.open ? Math.min(q, last + (+s.stk || 0)) : q, pend = Math.max(0, q - done);
  const noPress = !shpbIsShp() && !shpbIsQuilt(r);
  const at = [['Printer receive', s.prcA ? s.prcW : 0], ['Cut', r.cutReq ? s.cutW : 0], ['Issue', s.issW], ['Receive', s.recW], ['QC', s.qcW], [noPress ? '' : (shpbIsQuilt(r) ? 'Filler' : 'Press'), s.prsW]]
    .filter(x => x[0] && x[1] > 0).map(x => x[0] + ' ' + x[1]).join(' · ');
  return [done, pend, pend ? (at || 'To plan') : '', pend ? 'No' : 'Yes'];
}
/** One row per ORDER (Ravi, 15 Dec: "order id ke liye dekhu to pata lag jay ki complete ho gya h ya pending"): the lines of the order, whatever
 *  tab they sit on, added up. rows = [{ r, s }] (the line and its shpbStages). Returns [{ order, lines, pcs, complete, pending, ... }]. */
function shpbOrderSummary(rows) {
  const by = new Map();
  rows.forEach(({ r, s }) => {
    const o = by.get(r.orderNo) || { order: r.orderNo, date: ptIsoDate(r.orderDate) || '', lines: 0, linesDone: 0, pcs: 0, complete: 0, prc: 0, cut: 0, iss: 0, rec: 0, qc: 0, prs: 0, issD: 0, recD: 0, qcD: 0, prsD: 0 };
    const d = shpbDoneInfo(r, s), q = +r.qty || 0;
    o.lines++; o.linesDone += d[3] === 'Yes' ? 1 : 0; o.pcs += q; o.complete += d[0];
    if (r.open && d[1] > 0) { o.prc += s.prcA ? s.prcW : 0; o.cut += r.cutReq ? s.cutW : 0; o.iss += s.issW; o.rec += s.recW; o.qc += s.qcW; o.prs += shpbIsShp() || shpbIsQuilt(r) ? s.prsW : 0; }
    o.issD += Math.min(q, s.issD || 0); o.recD += Math.min(q, s.recD || 0); o.qcD += Math.min(q, s.qcD || 0); o.prsD += Math.min(q, s.prsD || 0);
    by.set(r.orderNo, o);
  });
  return [...by.values()].map(o => Object.assign(o, { pending: Math.max(0, o.pcs - o.complete) }));
}
/** One line in the same columns the order summary uses (Ravi, 16 Dec: "detail report summary ke jese"): pieces, how many have been issued / received / QC passed /
 *  pressed, complete and pending qty, the pieces waiting at each step, and the status. Same figures shpbOrderSummary adds up per order. */
function shpbLineRow(r, s) {
  const q = +r.qty || 0, d = shpbDoneInfo(r, s), wait = r.open && d[1] > 0, w = (on, n) => wait && on ? (+n || 0) : 0;
  return [q, Math.min(q, s.issD || 0), Math.min(q, s.recD || 0), Math.min(q, s.qcD || 0), Math.min(q, s.prsD || 0), d[0], d[1], q ? Math.round(100 * d[0] / q) : 0,
    w(s.prcA, s.prcW), w(r.cutReq, s.cutW), w(1, s.issW), w(1, s.recW), w(1, s.qcW), w(shpbIsShp() || shpbIsQuilt(r), s.prsW), d[1] ? (d[0] ? 'Part complete' : 'Pending') : 'Complete'];
}
const SHPB_XL_FIGS = ['Pieces', 'Issued', 'Received', 'QC passed', 'Pressed', 'Complete qty', 'Pending qty', 'Complete %',
  'Pending at: Printer receive', 'Pending at: Cut', 'Pending at: Issue', 'Pending at: Receive', 'Pending at: QC', 'Pending at: Press', 'Status'];
/** Export: ONE Excel file, two sheets (Ravi, 16 Dec: "1 excel me hi summary and detail view"): Summary = one row per order ID, Detail = one row per line,
 *  both in the same columns. Every line of the orders in view comes out, pending and complete; a stage bucket or the Late filter narrows Detail to those lines. */
function shpbExport() {
  const { list: tabList, shown } = shpbView(), list = SHPB.stage || SHPB.late ? tabList : shown;
  if (!list.length) return;
  const cmp = (x, y) => String(x).localeCompare(String(y));
  const sums = shpbOrderSummary(shown.map(r => ({ r, s: shpbStages([r]) }))).sort((a, c) => cmp(a.date, c.date) || cmp(a.order, c.order));
  const sumRows = sums.map(o => [o.date, o.order, o.lines, o.linesDone, o.pcs, o.issD, o.recD, o.qcD, o.prsD, o.complete, o.pending, o.pcs ? Math.round(100 * o.complete / o.pcs) : 0,
    o.prc, o.cut, o.iss, o.rec, o.qc, o.prs, !o.pending ? 'Complete' : o.complete ? 'Part complete' : 'Pending']);
  const detRows = list.slice().sort((a, b) => cmp(a.orderDate, b.orderDate) || cmp(a.orderNo, b.orderNo) || cmp(a.sku, b.sku)).map(r => {
    const s = shpbStages([r]), rd = shpbReadyOf(r);
    return [ptIsoDate(r.orderDate) || '', r.orderNo, r.sku, r.articleType || r.itemName || '', r.articleSubtype || '', r.color || '', r.size || ''].concat(shpbLineRow(r, s), [shpbStatusInfo(r).label, shpbPrinterOf(r), rd.date || '', r.shopOrderNo || '']);
  });
  const sheets = [
    { name: 'Summary', head: ['Order date', 'Order ID', 'Lines', 'Lines complete'].concat(SHPB_XL_FIGS), rows: sumRows },
    { name: 'Detail', head: ['Order date', 'Order ID', 'SKU', 'Article', 'Subtype', 'Colour', 'Size'].concat(SHPB_XL_FIGS, ['Production status', 'Printer', 'Ready on', 'Shopify order no']), rows: detRows }];
  const name = shpbKind() + '-board-order-report-' + (SHPB.stage ? 'waiting-' + SHPB.stage + '-' : SHPB.late ? 'late-' : '') + dToday();
  if (typeof p1Xlsx !== 'function') { ptDownload(name, [sheets[1].head].concat(detRows).map(r => r.map(csvCell).join(','))); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([p1Xlsx(sheets)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = name + '.xlsx'; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}

/* ---- the work, done from the row ------------------------------------------------------------------------------------
 * Cutting and the Job Work issue are written by the same save buttons of their own forms (the form's boxes are filled and its
 * Save pressed), so every check they make — the order's cap, a month frozen, a zipper short, the same issue twice — answers
 * here too. A refusal is the form's own message. */
async function shpbDrive(set, saveId, msgId) {
  Object.entries(set).forEach(([id, v]) => { const el = $(id); if (el) el.value = v; });
  await $(saveId).onclick();
  const m = $(msgId);
  return m && m.className === 'err' ? (m.textContent || 'Not saved.') : '';
}
/** The fabric this SKU is cut from: the PPC plan's, else the master row's (flowSuggest). */
function shpbOwnFabric(r) { try { return String(((shpbPlanOf(r) || {}).fabric || {}).name || flowSuggest(r).fabric.name || '').trim(); } catch (e) { return ''; } }
/** COMPLETE FROM READY STOCK (Ravi, 29 Oct): pieces already made and held in the India store complete this order. The store gives them up
 *  (an ISSUE row in the Finished Goods ledger, naming the order), the line is told how many came from stock (stockQty — the making stages
 *  then ask for that many fewer) and shipping is handed the pieces (shpReceive, the real hand-over). The ledger row and the note are ONE write.
 *  Finished Goods issues a Custom Shopify order through the same write (inventory/fg-custom-issue.js, Ravi 2 Dec). */
async function shpbStockSave(r, v) {
  const pcs = parseInt(v.pcs, 10);
  if (!(pcs > 0)) return 'Type how many pieces come from stock.';
  if (!shpCanReceive()) return 'Handing pieces to shipping needs the Shopify tab.';
  const line = await shpbStockLine(r); if (line.err) return line.err;
  if (pcs > line.need) return `Only ${nf(line.need)} piece(s) of this line still need to be made.`;
  const err = await shpbStockWrite(r, v);
  if (!err) shpbAfter();
  return err;
}
/** The line's own board record, read fresh (Finished Goods has not loaded the board, and another PC may have completed pieces of
 *  it a moment ago), and what it still needs made: { key, own, stk, need } or { err }. */
async function shpbStockLine(r) {
  const key = shpbKey(r.orderNo, r.sku);
  let own;
  try { own = await ptGetFresh(SHPB_NODE + '/' + key); }
  catch (e) { return { err: `Nothing was saved — ${r.orderNo}'s board record could not be read (${e.message || e}). Check the connection and try again.` }; }
  SHPB.ready = Object.assign({}, SHPB.ready);
  if (own) SHPB.ready[key] = own; else delete SHPB.ready[key];
  const s = shpbStages([r]);
  return { key, own, stk: s.stk, need: Math.max(0, (+r.qty || 0) - s.stk - s.prsD) };
}
/** The write itself, for a screen that has already checked who may make it. v: { pcs, note, reason? }. '' when the store gave the
 *  pieces up, else why not (nothing saved). The Custom box may give pieces for a line whose own pieces are already made or
 *  pressed (as ordStockWrite does): the issue row carries all of them, the line is told only about what it still needed made. */
async function shpbStockWrite(r, v) {
  const pcs = parseInt(v.pcs, 10);
  if (!(pcs > 0)) return 'Type how many pieces come from stock.';
  const line = await shpbStockLine(r); if (line.err) return line.err;
  /* asked before the store gives anything up: the hand-over below refuses more than shipping is still owed */
  const owed = Math.max(0, (+r.qty || 0) - (Number((spOf(r.orderNo, r.sku) || {}).handedQty) || 0));
  if (pcs > owed) return `Only ${nf(owed)} piece(s) of this line are still to go to shipping.`;
  const unread = await fgiStockReread(); if (unread) return unread;
  const short = fgiOutCheck(obUC(r.sku), pcs, 'ISSUE', 0); if (short) return short;
  const kept = typeof fgaIssueRefusal === 'function' ? fgaIssueRefusal([{ sku: r.sku, qty: pcs, orders: [{ orderNo: r.orderNo, qty: pcs }] }]) : ''; if (kept) return kept;
  const now = new Date().toISOString(), d = new Date(), p2 = x => String(x).padStart(2, '0');
  const issue = { _id: fgiNewId('ISS'), txnType: 'ISSUE', sku: obUC(r.sku), qty: pcs, date: p2(d.getDate()) + '/' + p2(d.getMonth() + 1) + '/' + d.getFullYear(),
    issuedFor: 'Shopify order ' + (r.shopOrderNo || r.orderNo), reason: v.reason || 'SHP board — completed from ready stock', remarks: String(v.note || '').trim(), shpOrderNo: r.orderNo,
    createdAt: now, createdBy: ME.email };
  const credit = Math.min(pcs, line.need), key = line.key;
  const next = Object.assign({}, line.own || {}, { orderNo: r.orderNo, sku: r.sku, stockQty: line.stk + credit, by: ME.email, at: now });
  const saves = { write: () => ptPatch(Object.assign({ ['pt_fgiLedger/' + issue._id]: issue }, credit ? { [SHPB_NODE + '/' + key]: next } : {})),
    undo: () => ptPatch(shpbStockUndo(issue, line, credit)) };
  try {
    const lost = await fgigIssue(issue, saves);
    if (lost) return lost;
  } catch (x) { return 'Not saved: ' + (x.message || x); }
  FGI.rows = (FGI.rows || []).concat(issue);
  if (credit) SHPB.ready = Object.assign({}, SHPB.ready, { [key]: next });
  /* The pieces have left the store, so the save is done whatever happens next: a refused hand-over is said, not returned, or the
   * dialog would stay open and a second press would issue the pieces twice. Accept on the line finishes it. */
  const err = await shpReceiveWrite([{ orderNo: r.orderNo, sku: r.sku, qty: pcs }]);
  if (err) shpbHandOverFailed(pcs, err);
  return '';
}
/** The writes that put the board back as it was when another PC took the pieces first: the issue row away, the line's count as read. */
function shpbStockUndo(issue, line, credit) {
  const undo = { ['pt_fgiLedger/' + issue._id]: null };
  if (!credit) return undo;
  const board = SHPB_NODE + '/' + line.key;
  return Object.assign(undo, line.own ? { [board + '/stockQty']: line.stk } : { [board]: null });
}
/** Pieces left the store but shipping was not handed them: said on the Order Console and as a note on whatever screen is open. */
function shpbHandOverFailed(pcs, err) {
  const text = `${nf(pcs)} piece(s) were issued from the store, but handing them to shipping failed (${err}) — press Accept on the line.`;
  console.warn('[from stock] ' + text);
  if ($('odMsg')) { $('odMsg').className = 'err'; $('odMsg').textContent = text; }
  toast(text);
}
async function shpbCutSave(r, v) {
  const pcs = parseInt(v.pcs, 10);
  if (!(pcs > 0)) return 'Type how many pieces were cut.';
  await ensureCutForm();
  $('cwSku').value = r.sku; $('cwSku').dataset.typed = '1'; renderCutPick(); renderCutForm();
  /* The cloth: the SKU's own fabric, a rejected tablecloth, wastage cloth, or another fabric of the master. */
  const other = Object.keys(CUT_OTHER_CLOTH).find(k => CUT_OTHER_CLOTH[k] === v.fabric) || '';
  if (!v.fabric) return 'Pick the cloth this was cut from.';
  CUT_FROM = other; CUT_OWN_OK = (!other && v.fabric === shpbOwnFabric(r)) ? v.fabric : '';
  try { return await shpbDrive({ cwOrd: r.orderNo, cwPcs: String(pcs), cwFabric: other ? CUT_OTHER_CLOTH[other] : v.fabric, cwDate: v.date || shpbToday() }, 'cwSave', 'cwMsg'); }
  finally { CUT_FROM = ''; CUT_OWN_OK = ''; }
}
/* ISSUE TO AN EMBROIDERY VENDOR (Ravi, 13 Nov: "embroidery piece ke liye job work bhi karwata hu to karigar ke sath sath mene bahar kis
 * vendor ko diye h embroidery ke liye wo bhi mention kar saku jisase order aage move ho" — "bas only embroidery wale orders ke liye").
 * An embroidery line (its article says Embroidery, or its PPC route is 'emb') may be issued to a vendor instead of a karigar. It is
 * the same Job Work register entry, so Receive brings it back and the line moves on exactly as it does for a karigar — only its type
 * is 'Embroidery vendor' (with the vendor's code), which no karigar payout counts (payouts.js reads Company / External Contractor). */
const SHPB_EMB_TYPE = 'Embroidery vendor';
const shpbIsEmb = r => /embroid/i.test([r.articleSubtype, r.articleType, r.itemName].filter(Boolean).join(' '))
  || (typeof flowPlanRouteOf === 'function' && flowPlanRouteOf(r.orderNo, r.sku) === 'emb');
const shpbEmbVendors = () => { let all = []; try { all = voAllVendors(); } catch (e) { all = []; }
  const f = all.filter(x => /embroid/i.test(String(x.category || ''))); return f.length ? f : all; };
/* TYPED WHEN NOT ON THE LIST (Ravi, 14 Nov: "yadi dropdown me vendor ka name nahi h to me manually type kar saku"): the box offers the
 * vendors as you type; a name on the list is saved with its vendor code, any other name is saved as typed (no code). */
const shpbEmbName = x => String(x.desc || x.name || x.code);
async function shpbIssueVendorSave(r, v) {
  const typed = String(v.ven || '').trim(), low = typed.toLowerCase();
  const pcs = parseInt(v.pcs, 10), ven = shpbEmbVendors().find(x => shpbEmbName(x).trim().toLowerCase() === low || String(x.code).toLowerCase() === low)
    || (typed ? { code: '', desc: typed } : null);
  if (!ven) return 'Pick or type the embroidery vendor.';
  if (!(pcs > 0)) return 'Type how many pieces are being issued.';
  const s = shpbStages([r]);
  if (pcs > s.issW) return `Only ${nf(s.issW)} piece(s) can be issued now.`;
  if (typeof bdGuard === 'function') { const g = bdGuard(r.orderNo, r.sku, pcs); if (g) return g; }
  const m = (typeof cutSkuOf === 'function' ? cutSkuOf(r.sku) : null) || {};
  const day = v.date || shpbToday(), name = String(ven.desc || ven.name || ven.code);
  const fields = { empType: SHPB_EMB_TYPE, empName: name, vendorCode: String(ven.code),
    sku: obUC(r.sku), articleType: m.articleType || r.articleType || '', articleSubtype: m.subtype || r.articleSubtype || '', color: m.color || r.color || '',
    size: m.size || r.size || '', orderNo: r.orderNo, issuePieces: pcs, issueDate: typeof ptStampDate === 'function' ? ptStampDate(day) : day,
    receivedPieces: 0, rejectionPieces: 0, receivingDate: '', pendingPieces: pcs, remarks: 'Embroidery — outside vendor', frozen: false,
    addedBy: ME.email, addedAt: new Date().toISOString() };
  const e = Object.assign({ id: lineHoldDraftId(BD_DRAFTS, 'bd_', fields) }, fields);
  try { return await bdWrite(e); } catch (x) { return 'Not saved: ' + (x.message || x); }
}
async function shpbIssueSave(r, v) {
  if (v.to === 'vendor') return shpbIssueVendorSave(r, v);
  const pcs = parseInt(v.pcs, 10), name = String(v.emp || '').trim();
  if (!name) return 'Pick the karigar.';
  if (!(pcs > 0)) return 'Type how many pieces are being issued.';
  const emp = (PTE.emp || []).find(e => String(e[1]).trim().toLowerCase() === name.toLowerCase());
  if (!emp) return `"${name}" is not on the employee list.`;
  await ensureBdForm();
  $('bwSku').value = r.sku; $('bwSku').dataset.typed = '1';
  $('bwType').value = String(emp[0] || '').trim(); renderBdForm(); bdSkuTyped();
  $('bwType').value = String(emp[0] || '').trim();
  $('bwEmp').value = String(emp[1]).trim();
  $('bwOrd').value = r.orderNo; $('bwPcs').value = String(pcs); $('bwDate').value = v.date || shpbToday(); $('bwDate').dataset.auto = '';
  if (typeof bdMatFill === 'function') bdMatFill();
  return shpbDrive({}, 'bwSave', 'bwMsg');
}
/** A press entry: the pressman, the pieces, the day. Never more than passed QC and is not yet pressed. */
async function shpbPressSave(r, v) {
  const man = String(v.man || '').trim(), pcs = parseInt(v.pcs, 10), s = shpbStages([r]);
  if (!SHPB_PRESSMEN.includes(man)) return 'Pick the pressman.';
  if (!(pcs > 0)) return 'Type how many pieces were pressed.';
  if (pcs > s.prsW) return `Only ${nf(s.prsW)} piece(s) have passed QC and are not pressed yet.`;
  const id = 'sbp_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), e = { id, orderNo: r.orderNo, sku: r.sku, pieces: pcs, pressman: man, date: v.date || shpbToday(), by: ME.email, at: new Date().toISOString() };
  try { await ptPut(SHPB_PRESS + '/' + id, e); } catch (x) { return 'Not saved: ' + (x.message || x); }
  SHPB.press = Object.assign({}, SHPB.press, { [id]: e }); SHPB.pressBy = shpbIndexPress(SHPB.press);
  return '';
}
const shpbAfter = () => { try { renderOrd(); } catch (e) { /* the next draw shows it */ } };

/* THE DATE IT CAME TO PRODUCTION (Ravi, 15 Nov: "yaha production me jab order aay wo date show honi chahiye n ki jis date me order aaya
 * — aaj ke order date se implement hona chahiye, old order mat chhuna"). A line put on the book from 15 Nov shows (and is filtered and
 * sorted by) the day it was opened in production (openIso: openedAt / uploadedAt); every line before that keeps its order date. */
const SHPB_PROD_DATE_FROM = '2026-11-15';
const shpbDateOf = r => (r && r.openIso && String(r.openIso) >= SHPB_PROD_DATE_FROM) ? String(r.openIso).slice(0, 10) : (ptIsoDate(r && r.orderDate) || '');
const shpbCanMcf = () => typeof ordCanClose === 'function' && ordCanClose() && typeof ordCloseRun === 'function';
const shpbCanBack = () => typeof flowBackWrite === 'function' && !!(ME.admin || shpbMay('plan') || (typeof flowCanBack === 'function' && flowCanBack()));
function shpbDialog(act, key) {
  const r = shpbLineOf(key); if (!r) return;
  if (!shpbMay(act)) { $('odMsg').className = 'err'; $('odMsg').textContent = 'You do not have the right for this step — ask an admin.'; return; }
  const s = shpbStages([r]), who = (r.shopOrderNo || r.orderNo) + ' · ' + r.sku;
  if (act === 'print' || act === 'plan') { if (typeof flowPpcOpen === 'function') flowPpcOpen(r.orderNo, r.sku); return; }
  if (act === 'mcf') {
    if (!shpbCanMcf()) return;
    return ptOpenDialog({ title: 'Ship by MCF — ' + who, subtitle: `${nf(+r.qty || 0)} pcs. The line closes on this board as "Ship by MCF" — the shipping team sends it from Amazon. Reopen it from the Order Console's Close lines if needed.`,
      fields: [{ key: 'note', label: 'Note (optional)', value: '' }],
      saveLabel: 'Close — ship by MCF',
      onSave: async v => { const res = await ordCloseRun([{ orderNo: r.orderNo, sku: r.sku }], 'mcf', String(v.note || '').trim());
        if (res && res.err) return res.err; if (res && res.skipped && res.skipped.length && !res.closed) return res.skipped.join(' · ');
        shpbAfter(); return ''; } });
  }
  if (act === 'back') {
    if (!shpbCanBack()) return;
    return ptOpenDialog({ title: 'Back to the sales team — ' + who, subtitle: 'The line leaves this board and waits on top of Sales Orders until the sales team puts it right and sends it again.',
      html: `<label>What is wrong<select id="shpbBkWhy">${FLOW_BACK_WHY.map(([x, t]) => `<option value="${x}">${esc(t)}</option>`).join('')}</select></label>`
        + '<label>Note for the sales team<textarea id="shpbBkNote" rows="3" placeholder="What needs fixing"></textarea></label>',
      saveLabel: 'Send back',
      onSave: async () => {
        const why = $('shpbBkWhy').value, note = $('shpbBkNote').value.trim();
        if (why === 'other' && !note) return 'Write why it goes back.';
        const at = new Date().toISOString(), by = ME.email || '';
        const err = await flowBackWrite([{ orderNo: r.orderNo, sku: r.sku }], old => ({ at, by, why, note,
          log: (old && Array.isArray(old.log) ? old.log.slice(-19) : []).concat([{ act: 'back', why, note, at, by }]) }));
        if (err) return err;
        shpbAfter(); return '';
      } });
  }
  if (act === 'stock') {
    return (async () => {
      try { if (!Array.isArray(FGI.rows)) FGI.rows = ptList(await ptGet('pt_fgiLedger')); } catch (e) { $('odMsg').className = 'err'; $('odMsg').textContent = 'Could not read the India store: ' + (e.message || e); return; }
      const have = Math.max(0, Math.floor(fgiOf(r.sku).current)), s2 = shpbStages([r]), need = Math.max(0, (+r.qty || 0) - s2.stk - s2.prsD), top = Math.min(have, need);
      if (!(top > 0)) return ptOpenDialog({ title: 'From stock — ' + who, subtitle: have > 0 ? 'Nothing more of this line needs to be made.' : `${r.sku} has no pieces in the India store, so nothing can be completed from stock.` });
      ptOpenDialog({ title: 'Complete from ready stock — ' + who, subtitle: `${nf(have)} piece(s) of ${r.sku} in the India store · this line still needs ${nf(need)}. The store gives the pieces up and shipping is handed them.`,
        fields: [{ key: 'pcs', label: 'Pieces from stock', type: 'number', step: 1, min: 1, max: top, value: top }, { key: 'note', label: 'Note (optional)', value: '' }],
        saveLabel: 'Complete from stock', onSave: v => shpbStockSave(r, v) });
    })();
  }
  if (act === 'accept') return shpbAcceptOpen(key);
  if (act === 'notrecv') return shpbNotRecvOpen(key);
  if (act === 'prcv') {
    const fl = shpbFlowOf(r);
    if (!fl || !fl.printer || typeof flowDueRecvOpen !== 'function') { $('odMsg').className = 'err'; $('odMsg').textContent = 'This line has no printer in the PPC plan.'; return; }
    /* Only this order's lines from the printer (16 Nov) — the same dialog as Printed fabric in, narrowed to the row it was opened from. */
    return flowDueRecvOpen(fl.printer, { orderNo: r.orderNo, sku: r.sku,
      none: () => { $('odMsg').className = 'err'; $('odMsg').textContent = `${r.shopOrderNo || r.orderNo} has nothing still to come from ${fl.printer.name || fl.printer.code || fl.printer} — it is not on that printer's challans.`; },
      after: said => { shpbAfter(); $('odMsg').className = 'muted'; $('odMsg').textContent = said || ''; } });
  }
  /* RECEIVE UNDER REC (28 Nov): the quilts that came back are entered from the row, pieces already filled in; the Filler button stays as it was. */
  if (act === 'fillrec') {
    const f = shpbFillOf(r) || {}, out = shpbFillSum(f, 'iss') - shpbFillSum(f, 'rec');
    if (!(out > 0)) return ptOpenDialog({ title: 'Receive from filler — ' + who, subtitle: 'Nothing is with the filler on this line.' });
    return ptOpenDialog({ title: 'Receive from filler — ' + who, subtitle: `${nf(out)} quilt(s) with ${f.name || f.code || 'the filler'}.`,
      fields: [{ key: 'rec', label: 'Pieces received back', type: 'number', step: 1, min: 1, max: out, value: out }, { key: 'date', label: 'Date', type: 'date', value: shpbToday() }],
      saveLabel: 'Receive', onSave: async v => {
        if (!(Math.round(+v.rec || 0) > 0)) return 'Put in the pieces received back.';
        const err = await shpbFillSave(r, v); if (!err) shpbAfter(); return err; } });
  }
  if (act === 'fill') {
    const f = shpbFillOf(r) || {}, iss = shpbFillSum(f, 'iss'), rec = shpbFillSum(f, 'rec'), vs = shpbFillers();
    const hist = ['iss', 'rec'].flatMap(k => Object.values(f[k] || {}).map(x => ({ k, x }))).sort((a, b) => String(a.x.at).localeCompare(String(b.x.at)));
    return ptOpenDialog({ title: 'Filler vendor — ' + who, subtitle: `${nf(+r.qty || 0)} quilt(s) on this line · ${nf(iss)} issued to the filler · ${nf(rec)} received back filled`,
      html: hist.length ? '<div style="font-size:12px;margin:-4px 0 8px">' + hist.map(h => `<div class="muted">${esc(shpbDmy(h.x.date))} · ${h.k === 'iss' ? 'issued' : 'received'} <b>${nf(h.x.qty)}</b> · ${esc(String(h.x.by || '').split('@')[0])}</div>`).join('') + '</div>' : '',
      fields: [{ key: 'ven', label: 'Filler vendor', type: 'select', options: [['', vs.length ? '— pick —' : 'no vendor with category Filling in the vendor master']].concat(vs.map(v => [String(v.code), String(v.desc || v.name || v.code)])), value: f.code || '' },
        { key: 'venTxt', label: 'Not in the list? Type the filler vendor', value: f.code ? '' : (f.name || '') },
        { key: 'iss', label: 'Issue now (pieces)', type: 'number', step: 1, min: 0, value: '' },
        { key: 'rec', label: 'Received back now (pieces)', type: 'number', step: 1, min: 0, value: '' },
        { key: 'date', label: 'Date', type: 'date', value: shpbToday() }],
      saveLabel: 'Save', onSave: async v => { const err = await shpbFillSave(r, v); if (!err) shpbAfter(); return err; } });
  }
  if (act === 'press' && shpbIsQuilt(r)) return ptOpenDialog({ title: 'Press — ' + who, subtitle: 'A quilt is not pressed — after QC it goes to the filler vendor (the Filler button).' });
  if (act === 'press') {
    return ptOpenDialog({ title: 'Press — ' + who, subtitle: nf(s.prsW) + ' passed QC and not pressed yet. After this entry the line is in Complete, for shipping to accept.',
      fields: [{ key: 'man', label: 'Pressman', type: 'select', options: [['', '— pick —']].concat(SHPB_PRESSMEN.map(x => [x, x])), value: '' },
        { key: 'pcs', label: 'Pieces pressed', type: 'number', step: 1, min: 1, value: s.prsW || '' }, { key: 'date', label: 'Press date', type: 'date', value: shpbToday() }],
      saveLabel: 'Save press entry', onSave: async v => { const err = await shpbPressSave(r, v); if (!err) shpbAfter(); return err; } });
  }
  if (act === 'cut') {
    /* THE SKU'S OWN FABRIC comes in by itself — the plan's, else the master row's — and is the default; a rejected tablecloth or wastage cloth is one pick away. */
    const fabs = typeof cutFabrics === 'function' ? cutFabrics() : [];
    const ownIn = shpbOwnFabric(r);
    const opts = (ownIn ? [[ownIn, ownIn + ' — this SKU\'s fabric']] : []).concat(Object.values(CUT_OTHER_CLOTH).map(x => [x, x + ' (not from the SKU\'s fabric)']), fabs.filter(x => String(x).toLowerCase() !== ownIn.toLowerCase()).map(x => [x, x]));
    const def = ownIn;
    return ptOpenDialog({ title: 'Cut — ' + who, subtitle: nf(s.cutW) + ' can be cut now (of ' + nf(r.qty) + '). Saved in Cutting Data, against this order.',
      fields: [{ key: 'pcs', label: 'Pieces cut', type: 'number', step: 1, min: 1, value: s.cutW || '' },
        { key: 'fabric', label: 'Cloth it is cut from', type: 'select', options: ownIn ? opts : [['', '— pick —']].concat(opts), value: def },
        { key: 'date', label: 'Cutting date', type: 'date', value: shpbToday() }],
      saveLabel: 'Save cutting', onSave: async v => { const err = await shpbCutSave(r, v); if (!err) shpbAfter(); return err; } });
  }
  if (act === 'issue') {
    const emb = shpbIsEmb(r);
    const go = () => ptOpenDialog({ title: (emb ? 'Issue to a karigar or an embroidery vendor — ' : 'Issue to a karigar — ') + who,
      subtitle: nf(s.issW) + ' can be issued now. Saved in the Job Work register, against this order.' + (emb ? ' An embroidery vendor\'s pieces come back with Receive, like a karigar\'s; they are not in any karigar payout.' : ''),
      fields: (emb ? [{ key: 'to', label: 'Issue to', type: 'select', options: [['karigar', 'Karigar'], ['vendor', 'Embroidery vendor (outside)']], value: 'karigar' },
          { key: 'ven', label: 'Embroidery vendor (if vendor) — pick or type', list: [...new Set(shpbEmbVendors().map(shpbEmbName))], value: '' }] : [])
        .concat([{ key: 'emp', label: emb ? 'Karigar / contractor (if karigar)' : 'Karigar / contractor', list: (PTE.emp || []).map(e => String(e[1]).trim()).filter(Boolean), value: '' },
        { key: 'pcs', label: 'Pieces issued', type: 'number', step: 1, min: 1, value: s.issW || '' }, { key: 'date', label: 'Issue date', type: 'date', value: shpbToday() }]),
      saveLabel: 'Issue', onSave: async v => { const err = await shpbIssueSave(r, v); if (!err) shpbAfter(); return err; } });
    if (PTE.emp) return go();
    return ptLoadEmp().then(go).catch(e => { $('odMsg').className = 'err'; $('odMsg').textContent = 'Could not read the employee list: ' + (e.message || e); });
  }
  if (act === 'receive') {
    const open = (PT.base || []).filter(b => b && !b.frozen && obUC(b.orderNo) === r.orderNo && obUC(b.sku) === r.sku && ptNum(b.pendingPieces) > 0);
    return ptOpenDialog({ title: 'Receive back — ' + who, subtitle: open.length ? 'Pick the entry the pieces came back on.' : 'Nothing is out with a karigar on this line.',
      html: open.map(b => `<div style="display:flex;align-items:center;gap:10px;margin:6px 0"><div style="flex:1"><b>${esc(b.empName)}</b> <span class="muted">· ${nf(ptNum(b.issuePieces))} issued ${esc(String(b.issueDate || '').slice(0, 10))} · ${nf(ptNum(b.receivedPieces))} back · <b>${nf(ptNum(b.pendingPieces))} out</b></span></div>`
        + `<button type="button" data-shpb-recv="${esc(b.id)}" style="width:auto">Receive</button></div>`).join('') });
  }
  if (act === 'qc') {
    return Promise.resolve(typeof ensureQc === 'function' ? ensureQc() : null).then(() => {
      const rows = qcInboxRows().filter(x => obUC(x.r.orderNo) === r.orderNo && obUC(x.r.sku) === r.sku);
      ptOpenDialog({ title: 'QC pass — ' + who, subtitle: rows.length ? 'Pieces received and waiting for QC. Type what passes now.' : 'Nothing is waiting for QC on this line.',
        fields: rows.map((x, i) => ({ key: 'q' + i, label: `${x.r.empName || ''} · ${nf(x.wait)} waiting`, type: 'number', step: 1, min: 0, value: x.wait })),
        saveLabel: 'QC pass',
        onSave: rows.length ? async v => {
          let n = 0;
          for (let i = 0; i < rows.length; i++) { const q = parseInt(v['q' + i], 10) || 0; if (!(q > 0)) continue; const err = await qcInboxAccept(rows[i].r.id, q, ''); if (err) return err; n++; }
          if (!n) return 'Type how many pieces pass.'; shpbAfter(); return '';
        } : undefined });
    });
  }
}
/** Shipping accepts the pressed pieces — the real hand-over (shpReceive), never more than was pressed. A "not received" note is cleared. */
function shpbAcceptOpen(key) {
  const r = shpbLineOf(key), s = r && shpbStages([r]);
  if (!r || typeof shpReceive !== 'function' || !shpCanReceive()) { $('odMsg').className = 'err'; $('odMsg').textContent = 'Accepting needs the Shopify tab.'; return; }
  if (!(s.handW > 0)) return;
  ptOpenDialog({
    title: 'Shipping accepts — ' + (r.shopOrderNo || r.orderNo) + ' · ' + r.sku, subtitle: 'Pressed and not accepted yet: ' + nf(s.handW) + '. Type what shipping has received.',
    fields: [{ key: 'q', label: 'Pieces received', type: 'number', step: 1, min: 1, value: s.handW }], saveLabel: 'Accept',
    onSave: async v => { const q = +v.q || 0; if (!(q > 0)) return 'Type how many pieces shipping received.';
      if (q > s.handW) return wpRefuse(`${q} typed, but only ${s.handW} pressed piece(s) are waiting.`);
      const err = await shpReceive([{ orderNo: r.orderNo, sku: r.sku, qty: q }]);
      if (!err && (SHPB.ship || {})[key]) { try { await ptDelete(SHPB_SHIP + '/' + key); } catch (e) { /* the note stays */ } SHPB.ship = Object.assign({}, SHPB.ship); delete SHPB.ship[key]; }
      if (!err) shpbAfter(); return err; },
  });
}
/** Shipping says the pressed pieces did not arrive: a note on the line, so production sees it. Nothing else changes. */
function shpbNotRecvOpen(key) {
  const r = shpbLineOf(key), s = r && shpbStages([r]); if (!r || !(s.handW > 0)) return;
  ptOpenDialog({
    title: 'Not received — ' + (r.shopOrderNo || r.orderNo) + ' · ' + r.sku, subtitle: nf(s.handW) + ' pressed piece(s) have not reached shipping. The line stays here, marked.',
    fields: [{ key: 'note', label: 'What is wrong (optional)', value: '' }], saveLabel: 'Mark not received',
    onSave: async v => { const e = { state: 'notrecv', orderNo: r.orderNo, sku: r.sku, qty: s.handW, note: String(v.note || '').trim(), by: ME.email, at: new Date().toISOString() };
      try { await ptPut(SHPB_SHIP + '/' + key, e); } catch (x) { return 'Not saved: ' + (x.message || x); }
      SHPB.ship = Object.assign({}, SHPB.ship, { [key]: e }); shpbAfter(); return ''; },
  });
}

/* ---- THE ORDER'S FLOW (Ravi, 28 Oct: "order id par click krne ke bad flow is bucket me aay — abhi jo banaya wo nahi") ----
 * A click on an Order ID here opens THIS, not the Order Console's start-to-finish: for each line of the order the flow strip, and under
 * it every step with what was done, by whom, and when — printer, printed cloth back, cut, issued to which karigar, received, QC, press,
 * shipping — and where the line is waiting now. Read from the same registers the cells read. */
const shpbDay = v => { const m = String(v || '').match(/^(\d{4}-\d{2}-\d{2})/) || String(v || '').match(/^(\d{2})\/(\d{2})\/(\d{4})/); return !m ? '' : (m.length === 2 ? shpbDmy(m[1]) : m[1] + '-' + m[2] + '-' + m[3]); };
/* ONE PASS OVER EACH REGISTER, NOT ONE PER LINE (Ravi, 20 Nov: "order console bahut hang ho rha h"). shpbSteps runs for every line
 * of the board (the late colour reads its last move), and each run filtered the whole cutting, Job Work and QC registers and every
 * challan: switching to the AMZ board took 4.7 s, 3.4 s of it here. The records are now grouped once by order + SKU. The groups live
 * for ONE draw (cleared at the next microtask, like rfdMemo): saves change these registers in place, so nothing older is trusted.
 * Same records, same order as the filters gave. */
let SHPB_IX = {}, SHPB_IX_ON = false;
function shpbIxOf(name, src, keyOf) {
  if (!SHPB_IX_ON) { SHPB_IX_ON = true; Promise.resolve().then(() => { SHPB_IX = {}; SHPB_IX_ON = false; }); }
  const c = SHPB_IX[name];
  if (c && c.src === src) return c.map;
  const map = new Map();
  (src || []).forEach(x => { if (!x) return; const ks = keyOf(x); (Array.isArray(ks) ? ks : [ks]).forEach(k => { if (k == null) return; const a = map.get(k); if (a) a.push(x); else map.set(k, [x]); }); });
  SHPB_IX[name] = { src, map };
  return map;
}
const SHPB_NOTHING = Object.freeze([]);
function shpbSteps(r) {
  const s = shpbStages([r]), qf = +r.qty || 0, q = qf - s.stk, key = shpbKey(r.orderNo, r.sku), plan = shpbPlanOf(r), fl = shpbFlowOf(r), out = [], rdy = shpbReadyOf(r), stt = shpbStatusOf(r);
  const st = (a, w, d, qq) => (!a && !d) ? 'future' : (w === 0 && d >= (qq == null ? q : qq) ? 'done' : (d > 0 ? 'part' : 'active'));
  const add = (step, state, what, when) => out.push({ step, state, what, when });
  add('Ordered', 'done', nf(qf) + ' pcs' + (stt ? ' · set as ' + stt : '') + (rdy.date ? ' · ready by ' + shpbDmy(rdy.date) : ''), shpbDmy(ptIsoDate(r.orderDate)) + (r.openIso ? ' · opened in production ' + shpbDmy(r.openIso) : ''));
  if (s.stk) add('From stock', 'done', nf(s.stk) + ' of ' + nf(qf) + ' completed from ready stock in the India store, handed to shipping', shpbDay((SHPB.ready[key] || {}).at));
  add('PPC plan', plan ? 'done' : 'na', plan ? 'route ' + (plan.route || '') + (shpbPrinterOf(r) ? ' · printer ' + shpbPrinterOf(r) : '') + (plan.dates && plan.dates.ready ? ' · ready ' + shpbDmy(plan.dates.ready) : '') : 'no plan (an older order)', plan ? shpbDay(plan.at) + (plan.by ? ' · ' + String(plan.by).split('@')[0] : '') : '');
  if (fl) {
    const chSrc = (typeof FLOW !== 'undefined' && FLOW && FLOW.ch) || null;
    const chIx = chSrc ? (SHPB_IX.ch && SHPB_IX.ch.raw === chSrc ? SHPB_IX.ch.map
      : (shpbIxOf('ch', Object.values(chSrc), c => (c.cancelled ? null : [...new Set((c.lines || []).map(l => l && l.key).filter(Boolean))])), SHPB_IX.ch.raw = chSrc, SHPB_IX.ch.map)) : null;
    const chs = (chIx && chIx.get(key)) || SHPB_NOTHING;
    add('Printer receive', st(s.prcA, s.prcW, s.prcD), nf(s.prcD) + ' of ' + nf(q) + ' back from the printer' + (chs.length ? ' · ' + chs.map(c => c.no).join(', ') : ' · no challan yet'),
      chs.map(c => { const rc = Object.values(c.receipts || {}).filter(x => x && x.items && x.items[key]); return rc.length ? shpbDay(rc[rc.length - 1].date) : ''; }).filter(Boolean).join(', '));
  }
  if (r.cutReq) {
    const cs = shpbIxOf('cut', PT.cut, c => obUC(c.orderNo) + '|' + obUC(c.sku)).get(r.orderNo + '|' + r.sku) || SHPB_NOTHING;
    add('Cut', st(s.cutA, s.cutW, s.cutD), nf(s.cutD) + ' of ' + nf(q) + ' cut' + (cs.length ? ' · ' + cs.map(c => nf(ptNum(c.pieces))).join(' + ') : ''), cs.length ? shpbDay(cs[cs.length - 1].cutDate) : '');
  }
  const bs = shpbIxOf('base', PT.base, b => obUC(b.orderNo) + '|' + obUC(b.sku)).get(r.orderNo + '|' + r.sku) || SHPB_NOTHING;
  add('Issued', st(s.issA, s.issW, s.issD), nf(s.issD) + ' of ' + nf(q) + ' issued' + (bs.length ? ' · ' + bs.map(b => b.empName + ' ' + nf(ptNum(b.issuePieces))).join(', ') : ''), bs.length ? shpbDay(bs[bs.length - 1].issueDate) : '');
  add('Received', st(s.recA, s.recW, s.recD), nf(s.recD) + ' of ' + nf(q) + ' back from karigars' + (bs.some(b => ptNum(b.receivedPieces)) ? ' · ' + bs.filter(b => ptNum(b.receivedPieces)).map(b => b.empName + ' ' + nf(ptNum(b.receivedPieces))).join(', ') : ''),
    bs.filter(b => b.receivingDate).length ? shpbDay(bs.filter(b => b.receivingDate).pop().receivingDate) : '');
  const qcs = (typeof QC !== 'undefined' && QC.checks ? shpbIxOf('qc', QC.checks, c => (ptNum(c.ok) > 0 ? obUC(c.orderNo) + '|' + qcNorm(c.sku) : null)).get(r.orderNo + '|' + r.sku) : null) || SHPB_NOTHING;
  add('QC passed', s.qcW ? (s.qcD ? 'part' : (s.qcA ? 'active' : 'future')) : (s.qcA ? 'done' : 'future'), nf(s.qcD) + ' of ' + nf(q) + ' passed' + (qcs.length ? ' · by ' + [...new Set(qcs.map(c => c.checkedBy || String(c.addedBy || '').split('@')[0]))].join(', ') : ''), qcs.length ? shpbDay(qcs[qcs.length - 1].date) : '');
  const pxSrc = SHPB.press || null;
  const pxIx = pxSrc ? (SHPB_IX.press && SHPB_IX.press.raw === pxSrc ? SHPB_IX.press.map
    : (shpbIxOf('press', Object.values(pxSrc), e => shpbKey(e.orderNo, e.sku)), SHPB_IX.press.raw = pxSrc, SHPB_IX.press.map)) : null;
  const px = (SHPB.pressBy || {})[key] || {}, pe = (pxIx && pxIx.get(key)) || SHPB_NOTHING;
  if (shpbIsQuilt(r)) { const fz = shpbFillOf(r) || {}, fi = Object.values(fz.iss || {}), fr = Object.values(fz.rec || {}), lastF = fr.concat(fi).map(x => x.date).sort().pop();
    add('Filling', st(s.prsA, s.prsW, s.prsD), nf(s.prsD) + ' of ' + nf(q) + ' back filled' + (fz.name ? ' · ' + fz.name : '') + ' · ' + nf(shpbFillSum(fz, 'iss')) + ' issued', lastF ? shpbDmy(lastF) : ''); }
  else add('Press', st(s.prsA, s.prsW, s.prsD), nf(s.prsD) + ' of ' + nf(q) + ' pressed' + (pe.length ? ' · ' + pe.map(e => e.pressman + ' ' + nf(e.pieces)).join(', ') : ''), px.last ? shpbDmy(px.last) : '');
  const sp = (typeof spOf === 'function' ? spOf(r.orderNo, r.sku) : null) || {}, ns = (SHPB.ship || {})[key];
  add('Shipping', r.handedAt ? 'done' : st(s.handA, s.handW, s.handD, qf),
    (r.handedAt ? 'handed over' : nf(s.handD) + ' accepted') + (s.handW ? ' · ' + nf(s.handW) + ' waiting to accept' : '') + (ns && ns.state === 'notrecv' ? ' · NOT RECEIVED' + (ns.note ? ' (' + ns.note + ')' : '') : ''),
    shpbDay(r.handedAt || (Array.isArray(sp.handLog) && sp.handLog.length ? sp.handLog[sp.handLog.length - 1].at : '')));
  return out.filter(x => x.state !== 'na');
}
function shpbJourneyOpen(orderNo) {
  const no = obUC(orderNo), lines = ordLines().filter(r => r.orderNo === no);
  if (!lines.length) return;
  const dot = { done: ['#dcfce7', '#166534', '✓'], part: ['#fef3c7', '#92400e', '◐'], active: ['#f59e0b', '#fff', '●'], future: ['#f1f5f9', '#94a3b8', '○'] };
  const html = lines.map(r => {
    const s = shpbStages([r]), steps = shpbSteps(r), now = steps.find(x => x.state === 'active' || x.state === 'part');
    return `<div style="border:1px solid var(--line,#e2e8f0);border-radius:10px;padding:8px 10px;margin:0 0 10px">`
      + `<div style="display:flex;justify-content:space-between;gap:10px;align-items:center"><div><b>${esc(r.articleSubtype || r.articleType || r.itemName || '')}</b> <span class="muted">${esc([r.color, r.size].filter(Boolean).join(' • '))} · ${esc(r.sku)} · ${nf(r.qty)} pcs</span></div>`
      + `<div style="font-size:12px;font-weight:700;color:${now ? '#b45309' : '#166534'}">${now ? 'Now at: ' + esc(now.step) : (r.open ? 'Everything done' : 'Complete')}</div></div>`
      + `<div style="margin:6px 0">${shpbFlowSpans(r, s)}</div>`
      + '<table style="width:100%;border-collapse:collapse;font-size:12px">' + steps.map(x => { const d = dot[x.state] || dot.future;
        return `<tr><td style="padding:2px 6px;width:22px"><span style="display:inline-block;min-width:18px;text-align:center;border-radius:9px;background:${d[0]};color:${d[1]}">${d[2]}</span></td>`
          + `<td style="padding:2px 6px;white-space:nowrap;font-weight:700">${esc(x.step)}</td><td style="padding:2px 6px;text-align:left">${esc(x.what)}</td><td style="padding:2px 6px;white-space:nowrap;color:#64748b">${esc(x.when)}</td></tr>`; }).join('') + '</table></div>';
  }).join('');
  ptOpenDialog({ title: 'Order ' + (lines[0].shopOrderNo || no) + ' — flow', subtitle: nf(lines.length) + ' line(s). ✓ done · ◐ partly done · ● waiting here now · ○ not reached yet.', html, wide: true });
}

if (SHPB_ON && $('odView') && $('odView').insertAdjacentHTML) $('odView').insertAdjacentHTML('beforeend', Object.entries(SHPB_KINDS).map(([v, k]) => `<option value="${v}">${k[1]}</option>`).join(''));
const SHPB_SHOW_STEP = 100;
if ($('odTable') && $('odTable').addEventListener) {
  $('odTable').addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('[data-shpb-more]'); if (!b) return;
    SHPB.show = Math.max(SHPB_SHOW_STEP, SHPB.show || 0) + SHPB_SHOW_STEP; renderShpBoard();
  });
  $('odTable').addEventListener('click', e => {
    if (typeof ordView !== 'function' || !shpbIsBoard(ordView())) return;
    const oj = e.target.closest && e.target.closest('[data-ordj]'); if (oj) { e.preventDefault(); e.stopPropagation(); shpbJourneyOpen(oj.getAttribute('data-ordj')); }
  }, true);
  $('odTable').addEventListener('click', e => {
    if (typeof ordView !== 'function' || !shpbIsBoard(ordView())) return;
    const a = e.target.closest && e.target.closest('[data-shpb-act]'); if (a) { e.preventDefault(); shpbDialog(a.dataset.shpbAct, a.dataset.key); }
  });
  $('odTable').addEventListener('change', async e => {
    if (typeof ordView !== 'function' || !shpbIsBoard(ordView())) return;
    const sel = e.target.closest && e.target.closest('[data-shpb-status]');
    if (sel) { const err = await shpbSetReady(sel.dataset.shpbStatus, { status: sel.value }); if (err) { $('odMsg').className = 'err'; $('odMsg').textContent = err; } else renderShpBoard(); return; }
    const i = e.target.closest && e.target.closest('[data-shpb-ready]'); if (!i) return;
    const err = await shpbSetReady(i.dataset.shpbReady, { date: i.value });
    if (err) { $('odMsg').className = 'err'; $('odMsg').textContent = err; } else renderShpBoard();
  });
}
if ($('ptDlgBody') && $('ptDlgBody').addEventListener) $('ptDlgBody').addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('[data-shpb-recv]'); if (b) { const id = b.dataset.shpbRecv; ptDlgClose(); jwRecvOpen(id); }
});
if ($('odKpis') && $('odKpis').addEventListener) $('odKpis').addEventListener('change', e => {
  const f = e.target.closest && e.target.closest('[data-shpb-xlfile]'); if (!f) return;
  const file = f.files && f.files[0]; f.value = '';
  if (file && typeof flowPpcXlIn === 'function') flowPpcXlIn(file, 'odMsg');
});
if ($('odKpis') && $('odKpis').addEventListener) $('odKpis').addEventListener('click', e => {
  if (!shpbIsBoard(ordView())) return;
  if (e.target.closest && e.target.closest('[data-shpb-report]')) { SHPB.report = !SHPB.report; renderShpBoard(); return; }
  if (e.target.closest && e.target.closest('[data-shpb-group]')) { SHPB.group = !SHPB.group; SHPB.report = false; try { localStorage.setItem('shpbGroup', SHPB.group ? '1' : '0'); } catch (x) {} renderShpBoard(); return; }
  if (e.target.closest && e.target.closest('[data-shpb-tab],[data-shpb-stage],[data-shpb-late]')) SHPB.report = false;   // any other bucket leaves the report
  const t = e.target.closest && e.target.closest('[data-shpb-tab]'); if (t) { SHPB.tab = t.dataset.shpbTab; SHPB.stage = ''; renderShpBoard(); return; }
  if (e.target.closest && e.target.closest('[data-shpb-xlout]')) {
    const keys = new Set(shpbToPlan(shpbView().pend).map(shpbPickKey));
    try { flowPpcXlOut(flowRows().filter(x => keys.has(x.s.key)), shpbKind() + '-board-plan'); } catch (x) { $('odMsg').className = 'err'; $('odMsg').textContent = 'Could not make the sheet: ' + (x.message || x); }
    return;
  }
  if (e.target.closest && e.target.closest('[data-shpb-xlin]')) { const f = document.querySelector('[data-shpb-xlfile]'); if (f) f.click(); return; }
  if (e.target.closest && e.target.closest('[data-shpb-xlnext]')) { flowXlOpenNext(); return; }
  if (e.target.closest && e.target.closest('[data-shpb-late]')) { SHPB.late = !SHPB.late; if (SHPB.late) SHPB.tab = 'pending'; renderShpBoard(); return; }
  const g = e.target.closest && e.target.closest('[data-shpb-stage]');
  if (g) { SHPB.stage = SHPB.stage === g.dataset.shpbStage ? '' : g.dataset.shpbStage; SHPB.tab = SHPB.stage === 'hand' ? 'done' : 'pending'; renderShpBoard(); }
});
