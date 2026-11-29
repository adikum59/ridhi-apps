/* THE STORE WINDOW'S TABS (Ravi, 29 Nov: "mujhe alag se Store Operation nahi chahiye, mujhe isi window ko change karna hai" — the same Store → Fabric window,
 * with tabs: All · Printed receive · Cutting acceptance · Karigar issue · Receive from karigar · Job Work · History).
 *   All                   — the shelf (inventory/store.js renderStoreHand): SKU · Picture · Item · IN Stock · Issued · Received.
 *   Printed receive       — printed cloth / pieces a printer's challan was received for      → Receive  (the store confirms what it counted)
 *   Cutting acceptance    — a cutting entry the cutting master made                          → Review   (the store confirms the pieces)
 *   Karigar issue         — raw cutting waiting to be issued (the flow's "Raw cutting in store") → Issue (the Job Work issue form, filled in, in the Job Work tab)
 *   Receive from karigar  — pieces still out with a karigar                                  → Receive  (the existing Job Work receive dialog)
 *   Job Work              — the whole Job Work screen (its pane is moved in while the tab is open and handed back when it is left)
 *   History               — what the store has accepted
 * The window's own search and From / To dates drive the lists (no dates: the last 7 days).
 *
 * ACCEPT IS A CONFIRMATION ONLY. It writes one record to pt_storeAccept/<key> (who, when, counted, short, damaged, note) and does not move a
 * stock figure: the store's automatic IN and OUT (inventory/store.js stFlowMoves) stay exactly as they were. "Pending" is a received challan
 * line or a cutting entry that has no such record yet. A raw-cutting line is "ready to issue" once its cutting entries are accepted.
 * Whoever made the Cutting Data entry is the "cutting master" — no new login.
 *
 * (30 Nov, Ravi, second round)
 *   Printed receive      - ALL the printed fabric in the store (cloth by fabric + colour, pieces by SKU), the deliveries still to accept on top; each cloth row has a Fabric issue button.
 *   Fabric issue         - printed cloth out to cutting: the store's own OUT entry (pt_storeLedger, the same one "+ Store entry" writes), with the order and who it goes to in its remark.
 *   Karigar issue        - the flow's Raw cutting in store PLUS every order line Job Work itself lets you issue (cut pieces, and items whose master says cutting is not required),
 *                          worked out by the same rules (bdOrdersFor / bdPrintedBackErr), so the figures match Job Work. A "Custom order issue" button opens the same form with Custom Order ticked.
 *   History              - everything: accepted deliveries, every store movement (receives, fabric issues, cutting, returns, corrections), karigar issues and karigar receipts.
 *   Every issue and receive is made here, writing the same records Job Work writes (pt_baseData, with its zipper and ruffle locks); nothing depends on the Job Work menu entry.
 *
 * A NEW LIST: pt_storeAccept must be in the database rules and in Supabase core.sy_list before this goes live (until then a save is refused
 * on the live ERP; on the UAT preview saves stay in the browser). */

/* SO-PURE-BEGIN */
const SO_WINS = [['today', 'Today'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['all', 'All']];
const SO_TABS = [['all', 'All'], ['print', 'Printed receive'], ['cut', 'Cutting acceptance'], ['issue', 'Karigar issue'], ['krecv', 'Receive from karigar'], ['jobwork', 'Job Work'], ['hist', 'History']];
/** A database-safe key for an acceptance record (no / . # $ [ ] or spaces). */
const soKey = k => String(k == null ? '' : k).replace(/[\/.#$\[\]\s]/g, '_');
const soDayOf = at => { const m = String(at || '').match(/^(\d{4}-\d{2}-\d{2})/); return m ? m[1] : ''; };
const soWho = e => String(e || '').split('@')[0];
/** The first day a window shows ('' = no limit). "Last 7 days" is today and the six before. */
function soFrom(today, win) {
  if (win === 'all' || !today) return '';
  const n = win === 'today' ? 0 : Math.max(0, (parseInt(win, 10) || 7) - 1);
  const d = new Date(today + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}
/** "12 min ago", "3 hr ago", else the date. */
function soAgo(at, now) {
  const t = Date.parse(String(at || '')); if (!isFinite(t)) return soDayOf(at);
  const m = Math.max(0, Math.round(((now || Date.now()) - t) / 60000));
  return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' hr ago' : soDayOf(at);
}
/** What a row says: its status words, tone and button. Pure. */
function soView(r) {
  if (r.kind === 'stock') return r.qty < 0 ? { status: 'Below zero', tone: 'red', action: r.unit === 'm' ? 'Fabric issue' : 'Issue' } : { status: 'In store', tone: 'grn', action: r.unit === 'm' ? 'Fabric issue' : 'Issue' };
  if (r.kind === 'hist' && !r.acc) return { status: r.stat || 'Done', tone: r.tone || 'grn', action: '' };
  if (r.acc) {
    const sh = +r.acc.short || 0;
    return sh > 0 ? { status: 'Short ' + sh + ' ' + r.unit, tone: 'red', action: 'View' } : { status: 'Accepted', tone: 'grn', action: 'View' };
  }
  if (r.kind === 'print') return { status: 'Pending receive', tone: 'amb', action: 'Receive' };
  if (r.kind === 'cut') return { status: 'Accept', tone: 'amb', action: 'Review' };
  if (r.kind === 'issue') return { status: r.stat || 'Ready to issue', tone: 'blu', action: 'Issue' };
  return { status: (+r.received || 0) > 0 ? 'Part received' : 'With karigar', tone: 'blu', action: 'Receive' };
}
/** What a store movement is called in History: its words, status and tone (a movement is never a button). */
function soMoveInfo(mv) {
  const m = mv.unit === 'm';
  if (mv.src === 'printer') return { activity: m ? 'Printed fabric received' : 'Printed pieces received', from: 'Printer · ' + (mv.printer || ''), stat: 'Received', tone: 'grn' };
  if (mv.src === 'plan') return { activity: 'Fabric to PPC plan', from: 'PPC plan', stat: 'Issued', tone: 'blu' };
  if (mv.src === 'cut') return mv.qty < 0 ? { activity: 'Fabric to cutting', from: 'Cutting', stat: 'Issued', tone: 'blu' } : { activity: 'Cut pieces', from: 'Cutting master', stat: 'Cut', tone: 'grn' };
  if (mv.src === 'waste') return { activity: 'Waste back from cutting', from: 'Cutting', stat: 'Back', tone: 'amb' };
  if (mv.kind === 'RETURN') return { activity: 'Returned to printer', from: 'To · ' + (mv.printer || 'printer'), stat: 'Returned', tone: 'amb' };
  if (mv.kind === 'OUT') return { activity: m ? 'Fabric issue' : 'Pieces out', from: 'Store', stat: 'Issued', tone: 'blu' };
  if (mv.kind === 'OPENING') return { activity: 'Opening stock', from: 'Store', stat: 'Opening', tone: 'grn' };
  if (mv.kind === 'ADJUST') return { activity: 'Correction', from: 'Store', stat: 'Corrected', tone: 'amb' };
  return { activity: 'Taken in by hand', from: 'Store', stat: 'In', tone: 'grn' };
}
/**
 * The lists' data. src: { vlog (flowVlogRows), cut (Cutting Data), ready ([{ key, orderNo, sku, item, pcs, x }]), base (Job Work register),
 * stock ([{ key, unit, sku, fabric, colour, name, qty, last }]: every printed cloth / pieces balance of the store), moves (stMoves()),
 * avail ([{ orderNo, sku, item, pcs, cutReq }]: order lines Job Work lets you issue) };
 * o: { today, win, from, to, acc ({ <soKey>: record }), q, iso (a date reader), now }. A typed From / To wins over the window.
 * Returns { rows: { print, cut, issue, krecv, hist }, kpi, counts }.
 */
function soBuild(src, o) {
  const iso = o.iso || (() => ''), dayOf = at => iso(at) || soDayOf(at);
  const typed = !!(o.from || o.to), from = typed ? (o.from || '') : soFrom(o.today, o.win), to = typed ? (o.to || '') : '', acc = o.acc || {};
  const inWin = d => (!from || (!!d && d >= from)) && (!to || (!!d && d <= to));
  const accOf = k => acc[soKey(k)] || null;
  const q = String(o.q || '').toLowerCase().trim();
  const hit = r => !q || [r.order, r.ref, r.material, r.from, r.activity].join(' ').toLowerCase().indexOf(q) >= 0;
  const rows = { print: [], stock: [], cut: [], issue: [], krecv: [], hist: [] };
  const blocked = new Set(), up = s => String(s || '').trim().toUpperCase();
  (src.vlog || []).forEach(v => {
    if (!v || v.test || !(+v.qty > 0)) return;
    const day = dayOf(v.at || v.raw); if (!inWin(day)) return;
    const unit = v.unit === 'pcs' ? 'pcs' : 'm';
    const a = accOf(v.key2);
    const r = { kind: 'print', key: v.key2, at: v.at || '', day, activity: 'Printed fabric', order: v.ordNo || '', ref: v.id || '',
      material: unit === 'pcs' ? String(v.what || v.sku || '') : ([v.fabric, v.colour].filter(Boolean).join(' · ') || String(v.what || '')),
      qty: +v.qty, unit, from: 'Printer · ' + (v.vendor || ''), by: v.by || '', acc: a };
    (a ? rows.hist : rows.print).push(r);
  });
  (src.cut || []).forEach(c => {
    const pcs = parseFloat(c && c.pieces);
    if (!c || !(pcs > 0) || /^TEST-/.test(String(c.orderNo || ''))) return;
    const day = dayOf(c.addedAt || c.cutDate); if (!inWin(day)) return;
    const key = 'cut/' + (c.id || c._key), a = accOf(key);
    const r = { kind: 'cut', key, at: c.addedAt || '', day, activity: 'Raw cutting', order: c.orderNo || '', ref: up(c.sku),
      material: [c.articleSubtype, c.color, c.size].filter(Boolean).join(' · ') || up(c.sku), qty: pcs, unit: 'pcs',
      from: 'Master · ' + (soWho(c.addedBy) || 'cutting'), by: c.addedBy || '', acc: a };
    if (!a) blocked.add(up(c.orderNo) + '|' + up(c.sku));
    (a ? rows.hist : rows.cut).push(r);
  });
  (src.ready || []).forEach(z => {
    if (!z || !(+z.pcs > 0) || blocked.has(up(z.orderNo) + '|' + up(z.sku))) return;
    rows.issue.push({ kind: 'issue', key: z.key, at: '', day: '', activity: 'Karigar issue', order: z.orderNo || '', ref: up(z.sku), material: z.item || up(z.sku),
      qty: +z.pcs, unit: 'pcs', from: 'To · choose karigar', x: z.x || null });
  });
  /* every order line Job Work itself lets a karigar be issued (cut pieces, or no cutting needed), that the flow's Raw cutting in store does not already list */
  const listed = new Set(rows.issue.map(r => up(r.order) + '|' + up(r.ref)));
  (src.avail || []).forEach(z => {
    if (!z || !(+z.pcs > 0)) return;
    const k = up(z.orderNo) + '|' + up(z.sku);
    if (listed.has(k) || blocked.has(k)) return;
    listed.add(k);
    rows.issue.push({ kind: 'issue', key: 'avail/' + k, at: '', day: '', activity: 'Karigar issue', order: z.orderNo || '', ref: up(z.sku), material: z.item || up(z.sku),
      qty: +z.pcs, unit: 'pcs', from: 'To · choose karigar', stat: z.cutReq === false ? 'No cutting needed' : 'Cut pieces available', x: null, avail: true });
  });
  /* ALL the printed fabric in the store (not only deliveries still to accept): cloth by fabric + colour, pieces by SKU */
  (src.stock || []).forEach(z => {
    if (!z || !(Math.abs(+z.qty) > 0.001)) return;
    rows.stock.push({ kind: 'stock', key: z.key, at: z.last || '', day: soDayOf(z.last), activity: z.unit === 'm' ? 'Printed cloth' : 'Printed pieces', order: '', ref: up(z.sku),
      material: z.name || [z.fabric, z.colour].filter(Boolean).join(' · ') || up(z.sku), qty: +z.qty, unit: z.unit === 'm' ? 'm' : 'pcs', from: 'In store', fabric: z.fabric || '', colour: z.colour || '', sku: up(z.sku) });
  });
  /* HISTORY: what the store accepted (above) + every movement of the store + every karigar issue and receipt */
  (src.moves || []).forEach(mv => {
    if (!mv || mv.src === 'jobwork' || !(Math.abs(+mv.qty) > 0)) return;
    const day = mv.date ? (iso(mv.date) || soDayOf(mv.date)) : dayOf(mv.at); if (!inWin(day)) return;
    const w = soMoveInfo(mv), rm = String(mv.remark || '');
    rows.hist.push({ kind: 'hist', key: 'mv/' + (mv.id || mv.at), at: mv.at || '', day, activity: w.activity, order: mv.orderNo || ((rm.match(/\b[A-Z]{2,5}-\d[\w-]*/) || [''])[0]), ref: up(mv.sku || ''),
      material: mv.unit === 'm' ? [mv.fabric, mv.colour].filter(Boolean).join(' · ') : up(mv.sku), qty: Math.abs(+mv.qty), unit: mv.unit === 'm' ? 'm' : 'pcs', from: w.from, stat: w.stat, tone: w.tone, note: rm, by: mv.who || '' });
  });
  let issuedToday = 0;
  (src.base || []).forEach(b => {
    if (!b || /^TEST-/.test(String(b.orderNo || ''))) return;
    if (o.today && dayOf(b.addedAt) === o.today) issuedToday += parseFloat(b.issuePieces) || 0;
    const iss = parseFloat(b.issuePieces) || 0, rec = parseFloat(b.receivedPieces) || 0, rej = parseFloat(b.rejectionPieces) || 0;
    const label = [b.articleSubtype, b.color, b.size].filter(Boolean).join(' · ') || up(b.sku), who = b.empName || 'karigar';
    const iday = dayOf(b.issueDate || b.addedAt);
    if (iss > 0 && inWin(iday)) rows.hist.push({ kind: 'hist', key: 'ki/' + b.id, at: b.addedAt || b.issueDate || '', day: iday, activity: 'Karigar issue', order: b.orderNo || '', ref: up(b.sku), material: label,
      qty: iss, unit: 'pcs', from: 'To · ' + who, stat: 'Issued', tone: 'blu', by: b.addedBy || '' });
    const rcs = Array.isArray(b.receipts) && b.receipts.length ? b.receipts : (rec > 0 ? [{ at: b.receivingDate || b.addedAt, qty: rec }] : []);
    rcs.forEach((x, i) => { const rd = dayOf(x && x.at); if (x && +x.qty > 0 && inWin(rd)) rows.hist.push({ kind: 'hist', key: 'kr/' + b.id + '/' + i, at: String(x.at || ''), day: rd, activity: 'Karigar receive', order: b.orderNo || '',
      ref: up(b.sku), material: label, qty: +x.qty, unit: 'pcs', from: 'From · ' + who, stat: 'Received', tone: 'grn', by: b.addedBy || '' }); });
    const left = iss - rec - rej;
    if (b.frozen || !(left > 0)) return;
    rows.krecv.push({ kind: 'krecv', key: b.id, at: b.addedAt || '', day: dayOf(b.issueDate || b.addedAt), activity: 'Karigar receive', order: b.orderNo || '', ref: up(b.sku),
      material: [b.articleSubtype, b.color, b.size].filter(Boolean).join(' · ') || up(b.sku), qty: left, unit: 'pcs', received: rec, issued: iss, from: 'From · ' + (b.empName || 'karigar') });
  });
  const kpi = { printPending: new Set(rows.print.map(r => r.ref)).size, cutPending: rows.cut.length, ready: rows.issue.length, issuedToday: Math.round(issuedToday) };
  const newest = (a, b) => String(b.at).localeCompare(String(a.at));
  rows.print.sort(newest); rows.cut.sort(newest);
  rows.stock.sort((a, b) => (a.qty < 0 ? 0 : 1) - (b.qty < 0 ? 0 : 1) || a.unit.localeCompare(b.unit) || String(a.material).localeCompare(String(b.material)));
  rows.hist.sort((a, b) => String((b.acc && b.acc.at) || b.at).localeCompare(String((a.acc && a.acc.at) || a.at)));
  rows.krecv.sort((a, b) => String(a.day).localeCompare(String(b.day)));
  const counts = { print: rows.print.length, cut: rows.cut.length, issue: rows.issue.length, krecv: rows.krecv.length, hist: rows.hist.length, stock: rows.stock.length };
  Object.keys(rows).forEach(k => { rows[k] = rows[k].filter(hit); });
  return { rows, kpi, counts };
}
/** The rows of the activity lists together, in the order they read. */
function soTabRows(rows, tab) {
  if (tab === 'print') return [].concat(rows.print, rows.stock || []);   // the deliveries to accept first, then everything in the store
  return tab === 'all' ? [].concat(rows.print, rows.cut, rows.issue, rows.krecv) : (rows[tab] || []);
}
/* SO-PURE-END */

/* ---- the tabs ---- */
const SOP = { tab: 'all', acc: null, accBusy: false };
const ST_JW = { in: false, home: null, next: null };
const SO_MAX_ROWS = 400;
const stJwOk = () => (typeof flowMay === 'function' ? flowMay('pbase') : true);

function stCss() {
  if (document.getElementById('soCss')) return;
  const st = document.createElement('style'); st.id = 'soCss';
  st.textContent = `
  #stTabs{display:flex;flex-wrap:wrap;gap:10px;margin:0 0 12px}
  .st-tabs .so-tab,#soWrap .so-tab{font:inherit;font-size:15px;font-weight:500;border-radius:12px;border:1px solid #E1E6EE;background:#fff;color:#17202B;padding:10px 18px;min-height:44px;cursor:pointer;width:auto}
  .st-tabs .so-tab b{margin-left:6px}
  .st-tabs .so-tab.on{background:#2F5D8C;border-color:#2F5D8C;color:#fff}
  #soWrap{display:flex;flex-direction:column;gap:18px;padding:2px 0 20px}
  #soWrap .so-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px}
  #soWrap .so-card{background:#fff;border:1px solid #E6EBF1;border-radius:18px;padding:18px 22px}
  #soWrap .so-card .l{font-size:14px;color:#5A6472}
  #soWrap .so-card .v{font-size:40px;font-weight:800;line-height:1.15;margin:6px 0 4px}
  #soWrap .so-list{background:#fff;border:1px solid #E6EBF1;border-radius:18px;overflow:hidden}
  #soWrap table{border-collapse:collapse;width:100%}
  #soWrap th{font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:#5A6472;text-align:left;padding:14px 20px;background:#F8F9FB;border-bottom:1px solid #E6EBF1}
  #soWrap td{font-size:14px;padding:14px 20px;border-bottom:1px solid #EEF1F5;vertical-align:middle;text-align:left}
  #soWrap tr:last-child td{border-bottom:0}
  #soWrap .so-m{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:#5A6472}
  #soWrap .so-s{font-size:13px;color:#5A6472;margin-top:2px}
  #soWrap .so-pill{display:inline-block;font-size:12px;font-weight:700;border-radius:999px;padding:5px 12px;white-space:nowrap}
  #soWrap .so-pill.amb{background:#FDEFD2;color:#9A5B07}#soWrap .so-pill.blu{background:#E3ECF7;color:#2A5384}
  #soWrap .so-pill.grn{background:#E3F3EA;color:#1F6B45}#soWrap .so-pill.red{background:#FBE4E4;color:#9B2C2C}
  #soWrap .so-btn{width:auto;font-size:14px;font-weight:600;border-radius:12px;padding:9px 18px;min-height:40px;cursor:pointer}
  #soWrap .so-btn.rec{background:#E6F4EC;border:1px solid #C5E3D1;color:#1F6B45}
  #soWrap .so-btn.pri{background:#2F5D8C;border:1px solid #2F5D8C;color:#fff}
  #soWrap .so-btn.plain{background:#fff;border:1px solid #D5DCE5;color:#17202B}
  #soWrap .so-empty{padding:34px;text-align:center;color:#5A6472}
  #soWrap .so-bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between}
  #soWrap .so-bar .so-btn{min-height:44px}
  @media (max-width:760px){#soWrap .so-list{overflow-x:auto}#soWrap table{min-width:900px}}`;
  document.head.appendChild(st);
}

/** Everything the lists read, as soBuild wants it. */
/** Every order line Job Work itself lets a karigar be issued, by the same rules as its issue form (bdOrdersFor: ordered less issued, held down by cutting where cutting is required,
 *  and bdPrintedBackErr for a printed line). Kept until the registers it reads change, because it is asked for several times a draw. */
let SO_AV = { sig: null, rows: [] };
function soAvailLines() {
  if (typeof ordLines !== 'function' || typeof bdCutReq !== 'function' || typeof obIssueOfOrder !== 'function') return [];
  const lines = ordLines(), sig = [lines, PT.base, PT.cut, PTG.press, typeof QC !== 'undefined' && QC ? QC.checks : null, typeof FLOW !== 'undefined' && FLOW ? FLOW.ppc : null, (PT.base || []).length];
  if (SO_AV.sig && sig.every((x, i) => x === SO_AV.sig[i])) return SO_AV.rows;
  const out = [];
  lines.forEach(l => {
    if (!l || !l.open || l.shopDoneAt || !(l.qty > 0)) return;
    const no = l.orderNo, sku = l.sku;
    if (/^TEST-/.test(no) || (typeof obIsLegacy === 'function' && obIsLegacy(no))) return;
    const ordered = obOrderedQty(no, sku), used = obIssueOfOrder(no, sku), cutUsed = obIssueOfCut(no, sku), cutNet = obCutQty(no, sku);
    const effCut = Math.max(cutNet, obPressQty(no, sku)), cutReq = bdCutReq(no, sku), legacy = /^LEG-/.test(no) && cutNet <= 0;
    const byOrder = Math.max(0, ordered - used), byCut = (cutReq && !legacy) ? Math.max(0, effCut - cutUsed) : byOrder;
    let left = Math.min(byOrder, byCut);
    if (left > 0 && typeof bdPrintedBackErr === 'function') {
      const e = bdPrintedBackErr(no, sku, used, left), m = String(e || '').match(/at most (\d+) more/);
      if (m) left = Math.min(left, +m[1]); else if (e) left = 0;
    }
    if (left > 0) out.push({ orderNo: no, sku, item: [l.articleSubtype, l.color, l.size].filter(Boolean).join(' · ') || sku, pcs: left, cutReq });
  });
  SO_AV = { sig, rows: out };
  return out;
}
function soSource() {
  let vlog = [], ready = [], stock = [], moves = [], avail = [];
  try { vlog = typeof flowVlogRows === 'function' ? flowVlogRows() : []; } catch (e) { vlog = []; }
  try {
    ready = typeof flowRows === 'function' && typeof flowInView === 'function'
      ? flowRows().filter(x => flowInView('raw', x.s)).map(x => ({ key: x.s.key, orderNo: x.r.orderNo, sku: obUC(x.r.sku), item: flowChItem(x.r), pcs: flowIssuable(x.r, x.s), x })) : [];
  } catch (e) { ready = []; }
  try {
    if (typeof stMoves === 'function' && typeof stBalances === 'function' && STORE.rows !== null) {
      moves = stMoves().filter(Boolean);
      stock = stBalances(moves).map(b => ({ key: b.key, unit: b.unit, sku: b.sku, fabric: b.fabric, colour: b.colour, name: b.name, qty: b.qty, last: b.last }));
    }
  } catch (e) { moves = []; stock = []; }
  try { avail = soAvailLines(); } catch (e) { avail = []; }
  return { vlog, cut: PT.cut || [], base: PT.base || [], ready, stock, moves, avail };
}
const soBuildNow = q => soBuild(soSource(), { today: dToday(), win: '7', from: ($('fbD1') || {}).value || '', to: ($('fbD2') || {}).value || '', acc: SOP.acc || {}, q,
  iso: at => (typeof ptIsoDate === 'function' ? ptIsoDate(at) : '') || '' });

async function soLoadAcc() {
  if (SOP.accBusy) return;
  SOP.accBusy = true;
  try { const v = await ptGet('pt_storeAccept'); SOP.acc = v && typeof v === 'object' ? v : {}; } catch (e) { SOP.acc = SOP.acc || {}; }
  SOP.accBusy = false;
}

/** The Job Work pane, moved into the Store window while its tab is open — the same element, so its ids, handlers and renders keep working. */
function stJwEmbed() {
  const p = $('panePbase'), host = $('stJwHost'); if (!p || !host) return;
  if (!ST_JW.in) { ST_JW.home = p.parentNode; ST_JW.next = p.nextElementSibling; }
  if (p.parentNode !== host) host.appendChild(p);
  ST_JW.in = true;
  p.classList.remove('hide'); host.classList.remove('hide');
  if ($('bwToggle')) $('bwToggle').classList.remove('hide');     // "+ New Job Work", which sits in the top bar
  if (SOP.jwFresh !== false) { SOP.jwFresh = false; if (typeof ptOpenFresh === 'function' && typeof ensurePbase === 'function') ptOpenFresh('fab', ensurePbase); }
}
/** Give the pane back to where it lives, so the Job Work menu entry works as it always did. */
function stJwRelease() {
  if (!ST_JW.in) return;
  const p = $('panePbase'), host = $('stJwHost');
  if (p && ST_JW.home) { const nx = ST_JW.next && ST_JW.next.parentNode === ST_JW.home ? ST_JW.next : null; ST_JW.home.insertBefore(p, nx); }
  if (p) p.classList.add('hide');
  if (host) host.classList.add('hide');
  if ($('bwToggle') && typeof TAB_NOW !== 'undefined' && TAB_NOW !== 'pbase') $('bwToggle').classList.add('hide');
  ST_JW.in = false; SOP.jwFresh = true;
}

/** Which parts of the Fabric window each tab shows. */
function stLayout(tab) {
  const all = tab === 'all', jw = tab === 'jobwork', show = (id, on) => { const el = $(id); if (el) el.style.display = on ? '' : 'none'; };
  show('stToolCard', !jw); show('stTableCard', all); show('fbKpis', all); show('fbMsg', all);
  if ($('soWrap')) $('soWrap').classList.toggle('hide', all || jw);
  if ($('stJwHost') && !jw) $('stJwHost').classList.add('hide');
}
function stTabsHtml(counts) {
  return SO_TABS.filter(t => t[0] !== 'jobwork' || stJwOk()).map(t => `<button type="button" class="so-tab${SOP.tab === t[0] ? ' on' : ''}" data-st-tab="${t[0]}">${esc(t[1])}${counts && counts[t[0]] != null ? ` <b>${nf(counts[t[0]])}</b>` : ''}</button>`).join('');
}
/** Called by renderFab: draws the tab bar, and — for every tab but All — the tab itself. Returns true when it drew the tab (the shelf is then skipped). */
function stTabsHook() {
  const bar = $('stTabs'); if (!bar) return false;
  stCss();
  if (SOP.tab === 'jobwork' && !stJwOk()) SOP.tab = 'all';
  const tab = SOP.tab;
  if (SOP.acc === null && !SOP.accBusy) soLoadAcc().then(() => renderFab());
  if (tab !== 'all' && tab !== 'jobwork' && STORE.rows === null && !STORE.busy) ensureStore(false);
  /* Karigar issue / receive and History read the Job Work register (what is out, what came back): read it once if it is not here yet */
  if (['issue', 'krecv', 'hist'].includes(tab) && PT.base === null && !SOP.baseTried && typeof ensurePbase === 'function') {
    SOP.baseTried = true;
    Promise.resolve().then(() => ensurePbase()).then(() => renderFab(), () => { /* the lists say what they have */ });
  }
  const b = soBuildNow(($('fbQ') || {}).value || '');
  bar.innerHTML = stTabsHtml(SOP.acc === null ? null : b.counts);   // no numbers until it is known which deliveries were accepted
  stLayout(tab);
  if (tab === 'all') { stJwRelease(); return false; }
  if (tab === 'jobwork') { stJwEmbed(); return true; }
  stJwRelease();
  soRender(b);
  return true;
}

const soKpi = (l, v, color, sub) => `<div class="so-card"><div class="l">${esc(l)}</div><div class="v" style="color:${color}">${v}</div><div class="l">${esc(sub)}</div></div>`;
function soRowHtml(r) {
  const v = soView(r), can = ptCanEdit() || r.kind === 'issue' || r.kind === 'krecv';
  const cls = v.action === 'Receive' ? 'rec' : v.action === 'View' ? 'plain' : v.action === 'Fabric issue' ? 'plain' : 'pri';
  const sub = r.acc ? 'Accepted ' + soAgo(r.acc.at) + (r.acc.by ? ' · ' + soWho(r.acc.by) : '')
    : r.kind === 'print' ? 'Received ' + soAgo(r.at) : r.kind === 'cut' ? 'Added ' + soAgo(r.at)
    : r.kind === 'krecv' ? 'Issued ' + (r.day || '') : r.kind === 'stock' ? (r.at ? 'Last entry ' + soDayOf(r.at) : 'On the shelf')
    : r.kind === 'hist' ? (soAgo(r.at) || r.day || '') + (r.by ? ' · ' + soWho(r.by) : '') : r.avail ? (r.stat || 'Pieces available') : 'Ready to issue';
  return `<tr><td><b>${esc(r.activity)}</b><div class="so-s">${esc(sub)}</div></td>`
    + `<td><b>${esc(r.order || '—')}</b><div class="so-m">${esc(r.ref)}</div></td>`
    + `<td>${esc(r.material)}${r.kind === 'hist' && r.note ? `<div class="so-s">${esc(r.note)}</div>` : ''}</td><td><b${r.qty < 0 ? ' style="color:#9B2C2C"' : ''}>${esc(nf(r.qty))} ${esc(r.unit)}</b>${r.kind === 'krecv' && r.received ? `<div class="so-s">${esc(nf(r.received))} back</div>` : ''}</td>`
    + `<td>${esc(r.from)}</td><td><span class="so-pill ${v.tone}">${esc(v.status)}</span></td>`
    + `<td>${v.action ? `<button type="button" class="so-btn ${cls}" data-so-act="${esc(v.action)}" data-so-kind="${esc(r.kind)}" data-so-key="${esc(r.key)}"${can ? '' : ' disabled title="Only store users can do this"'}>${esc(v.action)}</button>` : ''}</td></tr>`;
}
function soListHtml(b) {
  const list = soTabRows(b.rows, SOP.tab);
  if (!list.length) return `<div class="so-empty">${SOP.acc === null || STORE.rows === null ? 'Reading the store…' : 'Nothing here for this filter.'}</div>`;
  const shown = list.slice(0, SO_MAX_ROWS);
  return `<table><thead><tr><th>Activity</th><th>Order / Challan</th><th>Material</th><th>Qty</th><th>From</th><th>Status</th><th>Action</th></tr></thead><tbody>${shown.map(soRowHtml).join('')}</tbody></table>`
    + (list.length > shown.length ? `<div class="so-empty">${nf(shown.length)} of ${nf(list.length)} shown — narrow the dates or search.</div>` : '');
}
/** The buttons above a list: Fabric issue on Printed receive, Custom order issue / Issue on Karigar issue. */
function soBarHtml(b) {
  const can = ptCanEdit() || stJwOk();
  if (SOP.tab === 'print') return `<div class="so-bar"><span class="so-s">${nf(b.counts.print)} delivery line(s) to accept · ${nf(b.counts.stock || 0)} item(s) in the store</span>`
    + `<button type="button" class="so-btn pri" data-so-go="fabissue"${ptCanEdit() ? '' : ' disabled title="Only store users can issue fabric"'}>+ Fabric issue</button></div>`;
  if (SOP.tab === 'issue') return `<div class="so-bar"><span class="so-s">${nf(b.counts.issue)} line(s): cut pieces, and items that need no cutting (the same lines the Job Work form lets you issue)</span>`
    + `<span style="display:flex;gap:10px;flex-wrap:wrap"><button type="button" class="so-btn plain" data-so-go="issue"${can ? '' : ' disabled'}>+ Issue to karigar</button>`
    + `<button type="button" class="so-btn pri" data-so-go="custom"${can ? '' : ' disabled'}>+ Custom order issue</button></span></div>`;
  return '';
}
/** The four cards and the list of the open tab, drawn in #soWrap. */
function soRender(b) {
  const w = $('soWrap'); if (!w) return;
  if (SOP.acc === null) { w.innerHTML = '<div class="so-empty">Reading the store…</div>'; return; }
  b = b || soBuildNow(($('fbQ') || {}).value || '');
  const dated = !!(($('fbD1') || {}).value || ($('fbD2') || {}).value);
  w.innerHTML = `<div class="so-kpis">${soKpi('Printed fabric pending', nf(b.kpi.printPending), '#C2405A', 'Challans waiting for receive')}${soKpi('Raw cutting to accept', nf(b.kpi.cutPending), '#B7791F', 'Cutting master entries pending')}`
    + `${soKpi('Ready for karigar issue', nf(b.kpi.ready), '#2F5D8C', 'Cutting lines to issue')}${soKpi('Issued today', nf(b.kpi.issuedToday), '#2E7D5B', 'Pieces issued')}</div>`
    + soBarHtml(b)
    + `<div class="so-list" id="soList">${soListHtml(b)}</div>`
    + `<div class="so-s">Accepting records that the store checked the goods; it does not change any stock figure. ${dated ? 'Showing the dates chosen above.' : 'Showing the last 7 days: pick From / To above for other dates.'}`
    + ` Karigar issue and receive show what is open now.${STORE.at ? ' Read live · ' + esc(STORE.at) : ''}</div>`;
}
function soFind(kind, key) {
  const b = soBuildNow('');
  return [].concat(b.rows.print, b.rows.stock, b.rows.cut, b.rows.issue, b.rows.krecv, b.rows.hist).find(r => r.kind === kind && String(r.key) === String(key)) || null;
}
function soSay(msg) { try { alert(msg); } catch (e) { /* no dialog */ } }

/** Receive (printed cloth / pieces) or Review (raw cutting): the store says what it counted. Nothing moves in the stock. */
function soAcceptOpen(r) {
  if (!ptCanEdit()) return soSay('Only store users can accept.');
  const cut = r.kind === 'cut', u = r.unit;
  ptOpenDialog({
    title: cut ? 'Review raw cutting' : 'Receive printed ' + (u === 'm' ? 'cloth' : 'pieces'),
    subtitle: [r.material, r.order].filter(Boolean).join(' · '),
    note: `${r.from} · ${cut ? 'cutting master says' : 'recorded as received'} ${nf(r.qty)} ${u}. Accepting records that the store checked it; no stock figure changes.`,
    fields: [
      { key: 'counted', label: 'You counted (' + u + ')', type: 'number', step: 'any', min: 0, value: r.qty },
      { key: 'damaged', label: cut ? 'Waste or spoilt (pcs)' : 'Damaged or wrong print (' + u + ')', type: 'number', step: 'any', min: 0, value: '' },
      { key: 'note', label: 'Note (needed if short or damaged)', span: true, value: '' },
    ],
    saveLabel: 'Accept',
    onSave: async v => {
      const counted = parseFloat(v.counted), damaged = parseFloat(v.damaged) || 0, note = String(v.note || '').trim();
      if (!isFinite(counted) || counted < 0) return 'Type how many you counted.';
      const short = Math.max(0, Math.round((r.qty - counted) * 100) / 100);
      if ((short > 0 || damaged > 0) && !note) return 'Short or damaged: write a note, so the printer or the cutting master can be asked.';
      const rec = { key: r.key, kind: r.kind, orderNo: r.order, ref: r.ref, item: r.material, unit: u, recorded: r.qty, counted, damaged, short, note,
        by: ME.email || '', at: new Date().toISOString() };
      try { await ptPut('pt_storeAccept/' + soKey(r.key), rec); } catch (e) { return 'Not saved: ' + (e.message || e); }
      SOP.acc = Object.assign({}, SOP.acc || {}, { [soKey(r.key)]: rec });
      renderFab();
      return '';
    },
  });
}
function soViewOpen(r) {
  const a = r.acc || {};
  ptOpenDialog({ title: 'Accepted', subtitle: [r.material, r.order].filter(Boolean).join(' · '),
    note: `Recorded ${nf(a.recorded)} ${r.unit} · counted ${nf(a.counted)}${a.short ? ' · short ' + nf(a.short) : ''}${a.damaged ? ' · damaged ' + nf(a.damaged) : ''}${a.note ? ' · ' + a.note : ''} · ${soWho(a.by)} · ${soAgo(a.at)}`,
    fields: [], saveLabel: 'Close', onSave: async () => '' });
}
/** Issue: the Job Work tab of this window, with the issue form open (and filled in for a line, or with Custom Order ticked). o: { orderNo, sku, pcs, custom }. */
async function soIssueTo(o) {
  if (!stJwOk()) return soSay('The Job Work Register is not open to this account.');
  o = o || {};
  try {
    SOP.tab = 'jobwork'; SOP.jwFresh = true; renderFab();
    if (typeof flowEmbedOff === 'function') flowEmbedOff('pbase');
    if (typeof flowOpenBox === 'function') await flowOpenBox('bwBox', 'bwToggle');
    if (typeof ensureBdForm === 'function') await ensureBdForm();
    if (o.custom) {
      $('bwCustom').checked = true;
      $('bwCustom').dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      if (o.sku) { $('bwSku').value = obUC(o.sku); bdSkuTyped(); renderBdForm(); }
      if (o.orderNo) { $('bwOrd').value = o.orderNo; renderBdForm(); }
      if (o.pcs != null) $('bwPcs').value = Math.max(0, o.pcs);
    }
    if (typeof bdMatFill === 'function') bdMatFill();
    if ($('bwBox') && $('bwBox').scrollIntoView) $('bwBox').scrollIntoView({ block: 'start', behavior: 'smooth' });
  } catch (e) { soSay('The Job Work issue form is open, but it could not be filled in by itself (' + (e.message || e) + ') - type it in.'); }
}
const soIssue = (r, s) => soIssueTo({ orderNo: r.orderNo, sku: r.sku, pcs: flowIssuable(r, s) });

/** FABRIC ISSUE (Ravi, 30 Nov): printed cloth out of the store to cutting. It is the store's own OUT entry (pt_storeLedger, what "+ Store entry" writes), so the shelf
 *  figure, the Issued column and History all follow; the order and who it goes to are in its remark. Refused when the shelf holds less than is asked. */
function soFabricIssue(pre) {
  if (!ptCanEdit()) return soSay('Only store users can issue fabric.');
  pre = pre || {};
  const cloth = (soSource().stock || []).filter(z => z.unit === 'm' && z.qty > 0);
  const fabrics = [...new Set(cloth.map(z => z.fabric).filter(Boolean))].sort();
  const orders = [...new Set((typeof ordLines === 'function' ? ordLines() : []).filter(l => l && l.open && !/^TEST-/.test(l.orderNo)).map(l => l.orderNo))].slice(0, 500);
  ptOpenDialog({
    title: 'Fabric issue', subtitle: 'Printed cloth out of the store, to cutting',
    note: 'This is the store\'s own OUT entry (the same as "+ Store entry" > Taken out by hand); the order and who it goes to are written in its remark. The pieces that are cut from it come back through Cutting acceptance.',
    fields: [
      { key: 'fabric', label: 'Fabric', value: pre.fabric || '', list: fabrics },
      { key: 'colour', label: 'Colour', value: pre.colour || '' },
      { key: 'qty', label: 'Metres to issue' + (pre.have != null ? ' (on the shelf: ' + nf(pre.have) + ' m)' : ''), type: 'number', step: '0.01', min: 0, value: '' },
      { key: 'order', label: 'For order', value: '', list: orders },
      { key: 'to', label: 'Goes to (cutting master)', value: '' },
      { key: 'note', label: 'Note', span: true, value: '' },
    ],
    saveLabel: 'Issue',
    onSave: async v => {
      const fab = String(v.fabric || '').trim(), col = String(v.colour || '').trim(), qty = parseFloat(v.qty);
      if (!fab) return 'Which fabric?';
      if (!isFinite(qty) || qty <= 0) return 'How many metres?';
      const bal = stBalances(stMoves()).find(b => b.key === stKey({ unit: 'm', fabric: fab, colour: col })), have = bal ? bal.qty : 0;
      if (qty > have + 0.001) return 'Only ' + nf(have) + ' m of ' + stName({ unit: 'm', fabric: fab, colour: col }) + ' is on the shelf.';
      const remark = ['Fabric issue to cutting', String(v.order || '').trim(), String(v.to || '').trim() ? 'to ' + String(v.to).trim() : '', String(v.note || '').trim()].filter(Boolean).join(' · ');
      const err = await stSave({ kind: 'OUT', unit: 'm', fabric: fab, colour: col, qty, date: attToday(), remark });
      if (err) return err;
      renderFab();
      return '';
    },
  });
}
async function soAct(kind, key, act) {
  const r = soFind(kind, key); if (!r) return soSay('That row is not on the list any more - press Refresh.');
  if (act === 'View') return soViewOpen(r);
  if (kind === 'print' || kind === 'cut') return soAcceptOpen(r);
  if (kind === 'stock') {
    if (r.unit === 'm') return soFabricIssue({ fabric: r.fabric, colour: r.colour, have: r.qty });
    return soIssueTo({ sku: r.sku });
  }
  if (kind === 'issue') {
    if (r.x) return soIssue(r.x.r, r.x.s);
    return soIssueTo({ orderNo: r.order, sku: r.ref, pcs: r.qty });
  }
  if (kind === 'krecv') {
    try { if (PT.base === null && typeof ensurePbase === 'function') await ensurePbase(); } catch (e) { /* jwRecvOpen says if the row is not there */ }
    if (typeof jwRecvOpen === 'function') { jwRecvOpen(key); return; }
  }
}
/* clicks on the tab bar and in the lists */
if ($('stTabs')) $('stTabs').addEventListener('click', e => {
  const t = e.target.closest ? e.target.closest('[data-st-tab]') : null; if (!t) return;
  SOP.tab = t.getAttribute('data-st-tab');
  if (SOP.tab === 'jobwork') SOP.jwFresh = true;
  renderFab();
});
if ($('soWrap')) $('soWrap').addEventListener('click', e => {
  const g = e.target.closest ? e.target.closest('[data-so-go]') : null;
  if (g) { const w = g.getAttribute('data-so-go'); if (w === 'fabissue') soFabricIssue({}); else if (w === 'custom') soIssueTo({ custom: true }); else if (w === 'issue') soIssueTo({}); return; }
  const t = e.target.closest ? e.target.closest('[data-so-act]') : null; if (!t) return;
  soAct(t.getAttribute('data-so-kind'), t.getAttribute('data-so-key'), t.getAttribute('data-so-act'));
});
/* Refresh also asks again which deliveries have been accepted. */
if ($('fbGo')) $('fbGo').addEventListener('click', () => { SOP.acc = null; });
