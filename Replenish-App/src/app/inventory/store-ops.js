/* THE STORE WINDOW (Store → Fabric): three tabs — Printed Fabric · Acceptance · Job Work — and a small History view behind a link.
 * (Ravi, 30 Nov, his note: "mujhe ye window kuch aise chahiye")
 *
 *   PRINTED FABRIC  All the printed fabric in the store: the shelf as inventory/store.js draws it (SKU · Picture · Item · IN Stock · Issued · Received) with an Issue
 *                   button on every row. Issuing cloth asks to whom, and for WHICH ARTICLE (worked out from the master data: the SKUs whose fabric and colour it is),
 *                   and then offers only the OPEN ORDERS of that article. It writes the store's own OUT entry (pt_storeLedger — what "+ Store entry" writes), with the
 *                   order and who it goes to in its remark, and refuses more than the shelf holds.
 *   ACCEPTANCE      What arrives: printed fabric from the printers (challan receipts) and raw cutting from the cutting master (Cutting Data entries). Each can be accepted
 *                   whole, accepted in part, RETURNED or REJECTED (with a reason). The record is pt_storeAccept/<key>: accepted / returned / rejected, cumulative, so a
 *                   delivery can be settled in steps.
 *   JOB WORK        The Job Work register moved here (its own pane, in place), and above it what is READY to issue — accepted cut pieces plus items that need no cutting —
 *                   each with an Issue button that fills the Job Work form in this same tab (no other screen), the pieces still out with karigars (Receive), and
 *                   "+ Custom order issue". Everything writes the records the Job Work register writes (pt_baseData, with its zipper and ruffle locks and its guards).
 *
 * THE GATE (inventory/store.js: stGateOn / stGateFrom, ST_ACC). On, from a cutover day: a printer's receipt waits here and only the ACCEPTED quantity is counted
 * into the store (nothing is counted twice: receipts before the cutover keep their automatic IN), and cut pieces are issuable only as far as they are accepted.
 * Off (the live default): everything counts at once, as before, and an acceptance is only a confirmation. Returned and rejected quantities never enter the stock.
 *
 * A NEW LIST: pt_storeAccept must be in the database rules and in Supabase core.sy_list before this goes live (until then a save is refused on the live ERP;
 * on the UAT preview saves stay in the browser). */

/* SO-PURE-BEGIN */
const SO_WINS = [['today', 'Today'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['all', 'All']];
const SO_TABS = [['fabric', 'Printed Fabric'], ['accept', 'Acceptance'], ['jobwork', 'Job Work']];
/** A database-safe key for an acceptance record (no / . # $ [ ] or spaces). */
const soKey = k => String(k == null ? '' : k).replace(/[\/.#$\[\]\s]/g, '_');
const soDayOf = at => { const m = String(at || '').match(/^(\d{4}-\d{2}-\d{2})/); return m ? m[1] : ''; };
const soWho = e => String(e || '').split('@')[0];
const soNum = v => +v || 0;
const soRound = v => Math.round(v * 100) / 100;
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
/* ---- the acceptance record: accepted + returned + rejected (cumulative) against what was recorded as received ---- */
const soAccepted = r => (!r ? 0 : (r.accepted != null ? soNum(r.accepted) : soNum(r.counted)));   // an old record has counted
const soReturned = r => (r ? soNum(r.returned) : 0);
const soRejected = r => (r ? soNum(r.rejected) : 0);
/** What is still to be settled of a delivery of `recorded`. An old record (counted / short, a confirmation only) counts as settled. */
function soPending(recorded, rec) {
  if (!rec) return soRound(recorded);
  if (rec.accepted == null) return 0;
  return Math.max(0, soRound(recorded - soAccepted(rec) - soReturned(rec) - soRejected(rec)));
}
/** pending · partial · accepted · returned · rejected */
function soAccStatus(rec, recorded) {
  if (!rec) return 'pending';
  if (rec.accepted == null) return soNum(rec.short) > 0 ? 'partial' : 'accepted';
  const a = soAccepted(rec), rt = soReturned(rec), rj = soRejected(rec), p = soPending(recorded, rec);
  if (p > 0.001) return a + rt + rj > 0 ? 'partial' : 'pending';
  if (a >= recorded - 0.001) return 'accepted';
  if (a > 0) return 'partial';
  return rt >= rj ? 'returned' : 'rejected';
}
/** "Accepted 100 m · returned 20 m · rejected 5 m" */
function soAccWords(rec, unit) {
  const u = unit || rec.unit || '', bits = [];
  const a = soAccepted(rec), rt = soReturned(rec), rj = soRejected(rec);
  if (a > 0) bits.push('accepted ' + soRound(a) + ' ' + u);
  if (rt > 0) bits.push('returned ' + soRound(rt) + ' ' + u);
  if (rj > 0) bits.push('rejected ' + soRound(rj) + ' ' + u);
  const aq = soNum(rec.afterQc); if (aq > 0) bits.push('returned after QC ' + soRound(aq) + ' ' + u);
  return bits.join(' · ');
}
/** What a row says: its status words, tone and button. Pure. */
function soView(r) {
  if (r.kind === 'stock') return r.qty < 0 ? { status: 'Below zero', tone: 'red', action: r.unit === 'm' ? 'Issue' : 'Issue' } : { status: 'In store', tone: 'grn', action: 'Issue' };
  if (r.kind === 'hist') return { status: r.stat || 'Done', tone: r.tone || 'grn', action: r.acc ? 'View' : '' };
  if (r.kind === 'print' || r.kind === 'cut') {
    const part = r.acc && soAccepted(r.acc) + soReturned(r.acc) + soRejected(r.acc) > 0;
    return { status: part ? 'Partly settled · ' + soRound(r.qty) + ' ' + r.unit + ' left' : 'To accept', tone: 'amb', action: 'Accept' };
  }
  if (r.kind === 'retq') return { status: 'In store: ' + soRound(r.qty) + ' ' + r.unit + ' can go back', tone: 'grn', action: 'Return' };
  if (r.kind === 'issue') return { status: r.stat || 'Ready to issue', tone: 'blu', action: 'Issue' };
  return { status: soNum(r.received) > 0 ? 'Part received' : 'With karigar', tone: 'blu', action: 'Receive' };
}
/** What a store movement is called in History: its words, status and tone (a movement is never a button). */
function soMoveInfo(mv) {
  const m = mv.unit === 'm';
  if (mv.src === 'printer') return { activity: m ? 'Printed fabric in' : 'Printed pieces in', from: 'Printer · ' + (mv.printer || ''), stat: 'In store', tone: 'grn' };
  if (mv.src === 'plan') return { activity: 'Fabric to PPC plan', from: 'PPC plan', stat: 'Issued', tone: 'blu' };
  if (mv.src === 'cut') return mv.qty < 0 ? { activity: 'Fabric to cutting', from: 'Cutting', stat: 'Issued', tone: 'blu' } : { activity: 'Cut pieces', from: 'Cutting master', stat: 'Cut', tone: 'grn' };
  if (mv.src === 'waste') return { activity: 'Waste back from cutting', from: 'Cutting', stat: 'Back', tone: 'amb' };
  if (mv.kind === 'RETURN') return { activity: /after qc/i.test(String(mv.remark || '')) ? 'Returned to printer after QC' : 'Returned to printer', from: 'To · ' + (mv.printer || 'printer'), stat: 'Returned', tone: 'amb' };
  if (mv.kind === 'OUT') return { activity: m ? 'Fabric issue' : 'Pieces out', from: 'Store', stat: 'Issued', tone: 'blu' };
  if (mv.kind === 'OPENING') return { activity: 'Opening stock', from: 'Store', stat: 'Opening', tone: 'grn' };
  if (mv.kind === 'ADJUST') return { activity: 'Correction', from: 'Store', stat: 'Corrected', tone: 'amb' };
  return { activity: 'Taken in by hand', from: 'Store', stat: 'In', tone: 'grn' };
}
/**
 * The lists' data. src: { vlog (flowVlogRows), cut (Cutting Data), ready ([{ key, orderNo, sku, item, pcs, x }]), base (Job Work register),
 * stock ([{ key, unit, sku, fabric, colour, name, qty, last }]: every printed cloth / pieces balance of the store), moves (stMoves()),
 * avail ([{ orderNo, sku, item, pcs, cutReq }]: order lines Job Work lets you issue), held ({ 'ORDER|SKU': pieces cut but not accepted yet }) };
 * o: { today, win, from, to, acc ({ <soKey>: record }), gate ({ on, from }), q, iso (a date reader), now }. A typed From / To wins over the window.
 * Returns { rows: { print, cut, issue, krecv, hist, stock }, kpi, counts }.
 */
function soBuild(src, o) {
  const iso = o.iso || (() => ''), dayOf = at => iso(at) || soDayOf(at);
  const typed = !!(o.from || o.to), from = typed ? (o.from || '') : soFrom(o.today, o.win), to = typed ? (o.to || '') : '', acc = o.acc || {};
  const gate = o.gate && o.gate.on ? o.gate : null;
  const inWin = d => (!from || (!!d && d >= from)) && (!to || (!!d && d <= to));
  const accOf = k => acc[soKey(k)] || null;
  const q = String(o.q || '').toLowerCase().trim();
  const hit = r => !q || [r.order, r.ref, r.material, r.from, r.activity].join(' ').toLowerCase().indexOf(q) >= 0;
  const rows = { print: [], stock: [], cut: [], issue: [], krecv: [], hist: [] };
  const up = s => String(s || '').trim().toUpperCase(), held = src.held || {};
  /* a delivery still to settle: from the cutover day on (gate on) every unsettled one; with the gate off, the unconfirmed ones of the window */
  const pend = (day, rec, recorded) => {
    if (gate && day && day < gate.from) return 0;                    // before the cutover: counted at once, nothing to accept
    if (!gate && !inWin(day)) return 0;
    return soPending(recorded, rec);
  };
  (src.vlog || []).forEach(v => {
    if (!v || v.test || !(+v.qty > 0)) return;
    const day = dayOf(v.at || v.raw), unit = v.unit === 'pcs' ? 'pcs' : 'm', rec = accOf(v.key2);
    const left = pend(day, rec, +v.qty); if (!(left > 0.001)) return;
    rows.print.push({ kind: 'print', key: v.key2, at: v.at || '', day, activity: 'Printed fabric', order: v.ordNo || '', ref: v.id || '',
      material: unit === 'pcs' ? String(v.what || v.sku || '') : ([v.fabric, v.colour].filter(Boolean).join(' · ') || String(v.what || '')),
      qty: left, recorded: +v.qty, unit, from: 'Printer · ' + (v.vendor || ''), by: v.by || '', acc: rec });
  });
  (src.cut || []).forEach(c => {
    const pcs = parseFloat(c && c.pieces);
    if (!c || !(pcs > 0) || /^TEST-/.test(String(c.orderNo || ''))) return;
    const day = dayOf(c.addedAt || c.cutDate), key = 'cut/' + (c.id || c._key), rec = accOf(key);
    const left = pend(day, rec, pcs); if (!(left > 0.001)) return;
    rows.cut.push({ kind: 'cut', key, at: c.addedAt || '', day, activity: 'Raw cutting', order: c.orderNo || '', ref: up(c.sku),
      material: [c.articleSubtype, c.color, c.size].filter(Boolean).join(' · ') || up(c.sku), qty: left, recorded: pcs, unit: 'pcs',
      from: 'Master · ' + (soWho(c.addedBy) || 'cutting'), by: c.addedBy || '', acc: rec });
  });
  /* READY TO ISSUE: the flow's Raw cutting in store, less what the cutting master cut that the store has not accepted */
  (src.ready || []).forEach(z => {
    if (!z) return;
    const pcs = (+z.pcs || 0) - (held[up(z.orderNo) + '|' + up(z.sku)] || 0);
    if (!(pcs > 0)) return;
    rows.issue.push({ kind: 'issue', key: z.key, at: '', day: '', activity: 'Job Work', order: z.orderNo || '', ref: up(z.sku), material: z.item || up(z.sku),
      qty: pcs, unit: 'pcs', from: 'To · choose karigar', x: z.x || null });
  });
  /* every order line Job Work itself lets a karigar be issued (cut pieces, or no cutting needed), that the flow's Raw cutting in store does not already list */
  const listed = new Set(rows.issue.map(r => up(r.order) + '|' + up(r.ref)));
  (src.avail || []).forEach(z => {
    if (!z || !(+z.pcs > 0)) return;
    const k = up(z.orderNo) + '|' + up(z.sku);
    if (listed.has(k)) return;
    listed.add(k);
    rows.issue.push({ kind: 'issue', key: 'avail/' + k, at: '', day: '', activity: 'Job Work', order: z.orderNo || '', ref: up(z.sku), material: z.item || up(z.sku),
      qty: +z.pcs, unit: 'pcs', from: 'To · choose karigar', stat: z.cutReq === false ? 'No cutting needed' : 'Cut pieces available', x: null, avail: true });
  });
  /* ALL the printed fabric in the store: cloth by fabric + colour, pieces by SKU */
  (src.stock || []).forEach(z => {
    if (!z || !(Math.abs(+z.qty) > 0.001)) return;
    rows.stock.push({ kind: 'stock', key: z.key, at: z.last || '', day: soDayOf(z.last), activity: z.unit === 'm' ? 'Printed cloth' : 'Printed pieces', order: '', ref: up(z.sku),
      material: z.name || [z.fabric, z.colour].filter(Boolean).join(' · ') || up(z.sku), qty: +z.qty, unit: z.unit === 'm' ? 'm' : 'pcs', from: 'In store', fabric: z.fabric || '', colour: z.colour || '', sku: up(z.sku) });
  });
  /* ACCEPTED DELIVERIES THE STORE CAN STILL SEND BACK (Ravi, 30 Nov: "QC check karne ke baad pata chalta hai ki fabric reject hai, to baad me bhi return kar sakte hain"): every printer
   * receipt of the last 30 days that still has some of it in the store: what the receipt counted into the store (the accepted quantity when the gate is on), less what was already returned against it. */
  rows.retq = [];
  {
    const back = {}; (src.moves || []).forEach(mv => { if (mv && mv.kind === 'RETURN' && mv.ref) back[mv.ref] = (back[mv.ref] || 0) + Math.abs(+mv.qty || 0); });
    const since = soFrom(o.today, '30');
    (src.moves || []).forEach(mv => {
      if (!mv || mv.src !== 'printer' || !(+mv.qty > 0)) return;
      const day = mv.date ? (iso(mv.date) || soDayOf(mv.date)) : dayOf(mv.at);
      if (since && (!day || day < since)) return;
      const done = back[mv.id] || 0, left = soRound(+mv.qty - done); if (!(left > 0.001)) return;
      const unit = mv.unit === 'pcs' ? 'pcs' : 'm';
      rows.retq.push({ kind: 'retq', key: mv.id, at: mv.at || '', day, activity: unit === 'm' ? 'Printed fabric in store' : 'Printed pieces in store', order: mv.orderNo || mv.remark || '', ref: mv.challan || '',
        material: unit === 'pcs' ? up(mv.sku) : [mv.fabric, mv.colour].filter(Boolean).join(' · '), qty: left, counted: +mv.qty, returned: soRound(done), unit,
        from: 'Printer · ' + (mv.printer || ''), acc: accOf(mv.id), fabric: mv.fabric || '', colour: mv.colour || '', sku: up(mv.sku) });
    });
    rows.retq.sort((x, y) => String(y.at).localeCompare(String(x.at)));
    rows.retq = rows.retq.slice(0, 60);
  }
  /* HISTORY: what the store settled (accepted, returned, rejected) + every movement of the store + every karigar issue and receipt */
  Object.keys(acc).forEach(k => {
    const a = acc[k]; if (!a || typeof a !== 'object') return;
    const day = dayOf(a.at); if (!inWin(day)) return;
    const st = soAccStatus(a, soNum(a.recorded)), cut = a.kind === 'cut';
    rows.hist.push({ kind: 'hist', key: 'ac/' + k, at: a.at || '', day, activity: cut ? 'Raw cutting settled' : 'Printed ' + (a.unit === 'pcs' ? 'pieces' : 'fabric') + ' settled', order: a.orderNo || '', ref: a.ref || '',
      material: a.item || '', qty: soAccepted(a) || soReturned(a) || soRejected(a), unit: a.unit === 'pcs' ? 'pcs' : 'm', from: cut ? 'Cutting master' : 'Printer',
      stat: st === 'accepted' ? 'Accepted' : st === 'partial' ? 'Partly accepted' : st === 'returned' ? 'Returned' : st === 'rejected' ? 'Rejected' : 'Pending',
      tone: st === 'accepted' ? 'grn' : st === 'pending' ? 'amb' : st === 'partial' ? 'amb' : 'red', note: soAccWords(a) + (a.note ? ' · ' + a.note : ''), by: a.by || '', acc: a, accKey: k });
  });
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
  const challans = new Set(rows.print.map(r => r.ref));
  const kpi = { printPending: challans.size, printM: soRound(rows.print.filter(r => r.unit === 'm').reduce((a, r) => a + r.qty, 0)), cutPending: rows.cut.length, ready: rows.issue.length,
    toReceive: rows.krecv.length, issuedToday: Math.round(issuedToday),
    acceptedToday: Object.keys(acc).filter(k => acc[k] && dayOf(acc[k].at) === o.today).length };
  const newest = (a, b) => String(b.at).localeCompare(String(a.at));
  rows.print.sort(newest); rows.cut.sort(newest);
  rows.stock.sort((a, b) => (a.qty < 0 ? 0 : 1) - (b.qty < 0 ? 0 : 1) || a.unit.localeCompare(b.unit) || String(a.material).localeCompare(String(b.material)));
  rows.hist.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  rows.krecv.sort((a, b) => String(a.day).localeCompare(String(b.day)));
  const counts = { print: rows.print.length, cut: rows.cut.length, accept: rows.print.length + rows.cut.length, issue: rows.issue.length, krecv: rows.krecv.length, jobwork: rows.issue.length, hist: rows.hist.length, stock: rows.stock.length, retq: rows.retq.length };
  Object.keys(rows).forEach(k => { rows[k] = rows[k].filter(hit); });
  return { rows, kpi, counts };
}
/** The rows each tab lists, in the order they read. */
function soTabRows(rows, tab) {
  if (tab === 'accept') return [].concat(rows.print, rows.cut);
  if (tab === 'jobwork') return [].concat(rows.issue, rows.krecv);
  if (tab === 'fabric') return rows.stock || [];
  return rows[tab] || [];
}
/* SO-PURE-END */

/* ---- the window ---- */
const SOP = { tab: 'fabric', accBusy: false };
const ST_JW = { in: false, home: null, next: null };
const SO_MAX_ROWS = 300;
const stJwOk = () => (typeof flowMay === 'function' ? flowMay('pbase') : true);

function stCss() {
  if (document.getElementById('soCss')) return;
  const st = document.createElement('style'); st.id = 'soCss';
  st.textContent = `
  #stTabs{display:flex;flex-wrap:wrap;gap:10px;margin:0 0 12px;align-items:center}
  .st-tabs .so-tab{font:inherit;font-size:15px;font-weight:500;border-radius:12px;border:1px solid #E1E6EE;background:#fff;color:#17202B;padding:10px 20px;min-height:44px;cursor:pointer;width:auto}
  .st-tabs .so-tab b{margin-left:6px}
  .st-tabs .so-tab.on{background:#2F5D8C;border-color:#2F5D8C;color:#fff}
  .st-tabs .so-hist{background:transparent;border:0;color:#2F5D8C;font-weight:600;min-height:36px;padding:6px 8px;text-decoration:underline}
  .st-tabs .so-hist.on{color:#17202B}
  .st-tabs .so-sp{flex:1 1 20px}
  .st-tabs .so-go{font:inherit;font-size:14px;font-weight:600;border-radius:12px;background:#2F5D8C;border:1px solid #2F5D8C;color:#fff;padding:9px 18px;min-height:44px;cursor:pointer;width:auto}
  #soWrap{display:flex;flex-direction:column;gap:18px;padding:2px 0 20px}
  #soWrap .so-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px}
  #soWrap .so-card{background:#fff;border:1px solid #E6EBF1;border-radius:18px;padding:18px 22px}
  #soWrap .so-card .l{font-size:14px;color:#5A6472}
  #soWrap .so-card .v{font-size:38px;font-weight:800;line-height:1.15;margin:6px 0 4px}
  #soWrap .so-list{background:#fff;border:1px solid #E6EBF1;border-radius:18px;overflow:hidden}
  #soWrap .so-scroll{max-height:440px;overflow:auto}
  #soWrap h3{margin:0;font-size:17px;font-weight:700}
  #soWrap table{border-collapse:collapse;width:100%}
  #soWrap th{font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:#5A6472;text-align:left;padding:12px 18px;background:#F8F9FB;border-bottom:1px solid #E6EBF1;position:sticky;top:0}
  #soWrap td{font-size:14px;padding:12px 18px;border-bottom:1px solid #EEF1F5;vertical-align:middle;text-align:left}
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
  #soWrap .so-btn.warn{background:#FFF4E5;border:1px solid #F2D4A6;color:#8A4B08}
  #soWrap .so-btn.mini{font-size:13px;padding:6px 12px;min-height:34px;border-radius:10px}
  #soWrap .so-empty{padding:26px;text-align:center;color:#5A6472}
  #soWrap .so-bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between}
  #soWrap .so-gate{background:#fff;border:1px solid #E6EBF1;border-radius:14px;padding:12px 18px;display:flex;flex-wrap:wrap;gap:12px;align-items:center;font-size:14px}
  #soWrap .so-gate input{width:auto;min-height:36px}
  @media (max-width:760px){#soWrap .so-list{overflow-x:auto}#soWrap table{min-width:900px}}`;
  document.head.appendChild(st);
}

/** Every order line Job Work itself lets a karigar be issued, by the same rules as its issue form (bdOrdersFor: ordered less issued, held down by cutting where cutting is required —
 *  and, with the gate on, by what the store has accepted — and bdPrintedBackErr for a printed line). Kept until the registers it reads change. */
let SO_AV = { sig: null, rows: [] };
function soAvailLines() {
  if (typeof ordLines !== 'function' || typeof bdCutReq !== 'function' || typeof obIssueOfOrder !== 'function') return [];
  const lines = ordLines(), sig = [lines, PT.base, PT.cut, PTG.press, typeof QC !== 'undefined' && QC ? QC.checks : null, typeof FLOW !== 'undefined' && FLOW ? FLOW.ppc : null, (PT.base || []).length, ST_ACC, stGateOn()];
  if (SO_AV.sig && sig.every((x, i) => x === SO_AV.sig[i])) return SO_AV.rows;
  const out = [];
  lines.forEach(l => {
    if (!l || !l.open || l.shopDoneAt || !(l.qty > 0)) return;
    const no = l.orderNo, sku = l.sku;
    if (/^TEST-/.test(no) || (typeof obIsLegacy === 'function' && obIsLegacy(no))) return;
    const ordered = obOrderedQty(no, sku), used = obIssueOfOrder(no, sku), cutUsed = obIssueOfCut(no, sku), cutNet = obCutQty(no, sku);
    const effCut = Math.max(cutNet - stCutHeld(no, sku), obPressQty(no, sku)), cutReq = bdCutReq(no, sku), legacy = /^LEG-/.test(no) && cutNet <= 0;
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
  return { vlog, cut: PT.cut || [], base: PT.base || [], ready, stock, moves, avail, held: stCutHeldMap() };
}
const soBuildNow = q => soBuild(soSource(), { today: dToday(), win: '7', from: SOP.tab === 'accept' ? '' : ($('fbD1') || {}).value || '', to: SOP.tab === 'accept' ? '' : ($('fbD2') || {}).value || '', acc: ST_ACC || {}, gate: { on: stGateOn(), from: stGateFrom() }, q: SOP.tab === 'accept' ? '' : q,
  iso: at => (typeof ptIsoDate === 'function' ? ptIsoDate(at) : '') || '' });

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
  const fab = tab === 'fabric', jw = tab === 'jobwork', show = (id, on) => { const el = $(id); if (el) el.style.display = on ? '' : 'none'; };
  show('stToolCard', tab !== 'accept'); show('stTableCard', fab); show('fbKpis', fab); show('fbMsg', fab);
  if ($('soWrap')) $('soWrap').classList.toggle('hide', fab);
  if ($('stJwHost') && !jw) $('stJwHost').classList.add('hide');
}
function stTabsHtml(counts) {
  const tabs = SO_TABS.filter(t => t[0] !== 'jobwork' || stJwOk()).map(t => {
    const n = counts && (t[0] === 'accept' || t[0] === 'jobwork') && counts[t[0]] != null ? ` <b>${nf(counts[t[0]])}</b>` : '';
    return `<button type="button" class="so-tab${SOP.tab === t[0] ? ' on' : ''}" data-st-tab="${t[0]}">${esc(t[1])}${n}</button>`;
  }).join('');
  const go = SOP.tab === 'fabric' ? '<button type="button" class="so-go" data-so-go="fabissue"' + (ptCanEdit() ? '' : ' disabled title="Only store users can issue fabric"') + '>+ Fabric issue</button>' : '';
  return tabs + '<span class="so-sp"></span>' + go + `<button type="button" class="so-tab so-hist${SOP.tab === 'hist' ? ' on' : ''}" data-st-tab="hist" title="Everything the store did: accepted, issued, received">History</button>`;
}
/** Called by renderFab: draws the tab bar, and — for every tab but Printed Fabric — the tab itself. Returns true when it drew the tab (the shelf is then skipped). */
function stTabsHook() {
  const bar = $('stTabs'); if (!bar) return false;
  stCss();
  if (['fabric', 'accept', 'jobwork', 'hist'].indexOf(SOP.tab) < 0) SOP.tab = 'fabric';
  if (SOP.tab === 'jobwork' && !stJwOk()) SOP.tab = 'fabric';
  if (ST_ACC === null && !ST_ACC_BUSY) stAccLoad();
  const tab = SOP.tab;
  if (tab !== 'fabric' && tab !== 'jobwork' && STORE.rows === null && !STORE.busy) ensureStore(false);
  /* Job Work (issue / receive) and History read the Job Work register (what is out, what came back): read it once if it is not here yet */
  if (['jobwork', 'hist'].includes(tab) && PT.base === null && !SOP.baseTried && typeof ensurePbase === 'function') {
    SOP.baseTried = true;
    Promise.resolve().then(() => ensurePbase()).then(() => renderFab(), () => { /* the lists say what they have */ });
  }
  const b = soBuildNow(($('fbQ') || {}).value || '');
  bar.innerHTML = stTabsHtml(ST_ACC === null ? null : b.counts);   // no numbers until it is known which deliveries were accepted
  stLayout(tab);
  if (tab === 'fabric') { stJwRelease(); return false; }
  if (tab === 'jobwork') { soRender(b); stJwEmbed(); return true; }
  stJwRelease();
  soRender(b);
  return true;
}

const soKpi = (l, v, color, sub) => `<div class="so-card"><div class="l">${esc(l)}</div><div class="v" style="color:${color}">${v}</div><div class="l">${esc(sub)}</div></div>`;
function soRowHtml(r) {
  const v = soView(r), can = ptCanEdit() || r.kind === 'issue' || r.kind === 'krecv';
  const cls = v.action === 'Receive' ? 'rec' : v.action === 'View' ? 'plain' : 'pri';
  const sub = r.kind === 'hist' ? (soAgo(r.at) || r.day || '') + (r.by ? ' · ' + soWho(r.by) : '')
    : r.kind === 'print' ? 'Received ' + soAgo(r.at) + (r.acc ? ' · ' + soAccWords(r.acc, r.unit) : '') : r.kind === 'cut' ? 'Added ' + soAgo(r.at) + (r.acc ? ' · ' + soAccWords(r.acc, r.unit) : '')
    : r.kind === 'retq' ? 'Came ' + (r.day || '') + (r.acc ? ' · ' + soAccWords(r.acc, r.unit) : '') : r.kind === 'krecv' ? 'Issued ' + (r.day || '') : r.avail ? (r.stat || 'Pieces available') : 'Ready to issue';
  const settle = r.kind === 'print' || r.kind === 'cut';
  const qtyNote = r.kind === 'retq' ? `<div class="so-s">${esc(nf(r.counted))} counted${r.returned ? ' · ' + esc(nf(r.returned)) + ' back' : ''}</div>` : (r.kind === 'print' || r.kind === 'cut') && r.recorded != null && r.recorded !== r.qty ? `<div class="so-s">of ${esc(nf(r.recorded))} ${esc(r.unit)}</div>` : '';
  return `<tr><td><b>${esc(r.activity)}</b><div class="so-s">${esc(sub)}</div></td>`
    + `<td><b>${esc(r.order || '—')}</b><div class="so-m">${esc(r.ref)}</div></td>`
    + `<td>${esc(r.material)}${r.kind === 'hist' && r.note ? `<div class="so-s">${esc(r.note)}</div>` : ''}</td><td><b${r.qty < 0 ? ' style="color:#9B2C2C"' : ''}>${esc(nf(r.qty))} ${esc(r.unit)}</b>${qtyNote}${r.kind === 'krecv' && r.received ? `<div class="so-s">${esc(nf(r.received))} back of ${esc(nf(r.issued))}</div>` : ''}</td>`
    + `<td>${esc(r.from)}</td><td><span class="so-pill ${v.tone}">${esc(v.status)}</span></td>`
    + `<td>${settle ? ['Accept', 'Part', 'Return', 'Reject'].map(a => `<button type="button" class="so-btn mini ${a === 'Accept' ? 'pri' : a === 'Reject' ? 'warn' : 'plain'}" data-so-act="${a}" data-so-kind="${esc(r.kind)}" data-so-key="${esc(r.key)}"${can ? '' : ' disabled title="Only store users can do this"'}>${a}</button>`).join(' ') : v.action ? `<button type="button" class="so-btn ${cls}" data-so-act="${esc(v.action)}" data-so-kind="${esc(r.kind)}" data-so-key="${esc(r.kind === 'hist' && r.accKey ? r.accKey : r.key)}"${can ? '' : ' disabled title="Only store users can do this"'}>${esc(v.action)}</button>` : ''}</td></tr>`;
}
function soTableHtml(list, empty) {
  if (!list.length) return `<div class="so-empty">${ST_ACC === null || STORE.rows === null ? 'Reading the store…' : esc(empty)}</div>`;
  const shown = list.slice(0, SO_MAX_ROWS);
  return `<div class="so-scroll"><table><thead><tr><th>Activity</th><th>Order / Challan</th><th>Material</th><th>Qty</th><th>From</th><th>Status</th><th>Action</th></tr></thead><tbody>${shown.map(soRowHtml).join('')}</tbody></table></div>`
    + (list.length > shown.length ? `<div class="so-empty">${nf(shown.length)} of ${nf(list.length)} shown — narrow the dates or search.</div>` : '');
}
const soSection = (title, sub, body) => `<div><div class="so-bar" style="margin:0 0 8px"><h3>${esc(title)}</h3><span class="so-s">${esc(sub)}</span></div><div class="so-list">${body}</div></div>`;
/** The gate line on the Acceptance tab: what it is set to, and the two switches for trying it. */
function soGateHtml() {
  const on = stGateOn();
  return `<div class="so-gate">${on
    ? `<span><b>Acceptance gate is ON.</b> From <input type="date" id="soGateFrom" value="${esc(stGateFrom())}" aria-label="Cutover day"> a printer's receipt counts into the store only when it is accepted here, and cut pieces are issuable only when accepted. Before that day nothing changes.</span>`
    : `<span><b>Acceptance gate is OFF</b> in this build: printed cloth counts into the store the moment it is received, and accepting here only records what the store checked.</span>`}
    <button type="button" class="so-btn plain" data-so-gate="${on ? '0' : '1'}">Turn it ${on ? 'off' : 'on'} in this browser</button></div>`;
}
/** The cards and lists of the open tab (Acceptance, Job Work, History), drawn in #soWrap. */
function soRender(b) {
  const w = $('soWrap'); if (!w) return;
  if (ST_ACC === null) { w.innerHTML = '<div class="so-empty">Reading the store…</div>'; return; }
  b = b || soBuildNow(($('fbQ') || {}).value || '');
  const dated = !!(($('fbD1') || {}).value || ($('fbD2') || {}).value);
  const tail = `<div class="so-s">${dated ? 'Showing the dates chosen above.' : 'History shows the last 7 days: pick From / To above for other dates.'}${STORE.at ? ' Read live · ' + esc(STORE.at) : ''}</div>`;
  if (SOP.tab === 'accept') {
    w.innerHTML = `<div class="so-kpis">${soKpi('Printed fabric to accept', nf(b.kpi.printPending), '#C2405A', 'Challans waiting' + (b.kpi.printM ? ' · ' + nf(b.kpi.printM) + ' m' : ''))}${soKpi('Raw cutting to accept', nf(b.kpi.cutPending), '#B7791F', 'Cutting master entries')}`
      + `${soKpi('Accepted today', nf(b.kpi.acceptedToday), '#2E7D5B', 'Deliveries settled')}</div>`
      + soGateHtml()
      + soSection('Printed fabric from the printers', 'Accept all, part, return or reject', `<div id="soListPrint">${soTableHtml(b.rows.print, 'Nothing is waiting from the printers.')}</div>`)
      + soSection('Raw cutting from the cutting master', 'Accepted pieces move to Job Work', `<div id="soListCut">${soTableHtml(b.rows.cut, 'No cutting is waiting for acceptance.')}</div>`)
      + soSection('Accepted deliveries: return after QC', 'cloth or pieces already in the store that QC found bad: send them back to the printer', `<div id="soListRetq">${soTableHtml(b.rows.retq, 'Nothing from the last 30 days is left to return.')}</div>`) + tail;
    return;
  }
  if (SOP.tab === 'hist') {
    w.innerHTML = soSection('History', nf(b.counts.hist) + ' line(s): accepted, returned, rejected, every store movement, karigar issues and receipts', `<div id="soListHist">${soTableHtml(b.rows.hist, 'Nothing for this filter.')}</div>`) + tail;
    return;
  }
  const can = ptCanEdit() || stJwOk();
  w.innerHTML = `<div class="so-kpis">${soKpi('Ready to issue', nf(b.kpi.ready), '#2F5D8C', 'Cut pieces and no-cut items')}${soKpi('Out with karigars', nf(b.kpi.toReceive), '#B7791F', 'Issues still to receive')}${soKpi('Issued today', nf(b.kpi.issuedToday), '#2E7D5B', 'Pieces')}</div>`
    + `<div class="so-bar"><span class="so-s">Press Issue on a line: the Job Work form below fills in. Everything saved here is saved in the Job Work register.</span>`
    + `<span style="display:flex;gap:10px;flex-wrap:wrap"><button type="button" class="so-btn plain" data-so-go="issue"${can ? '' : ' disabled'}>+ Issue to karigar</button><button type="button" class="so-btn pri" data-so-go="custom"${can ? '' : ' disabled'}>+ Custom order issue</button></span></div>`
    + soSection('Ready to issue', 'accepted cut pieces, and items that need no cutting', `<div id="soListIssue">${soTableHtml(b.rows.issue, 'Nothing is ready to issue.')}</div>`)
    + soSection('Out with karigars', 'press Receive when pieces come back', `<div id="soListKrecv">${soTableHtml(b.rows.krecv, 'No karigar holds pieces.')}</div>`);
}
function soFind(kind, key) {
  const b = soBuildNow('');
  return [].concat(b.rows.print, b.rows.stock, b.rows.cut, b.rows.issue, b.rows.krecv, b.rows.retq, b.rows.hist).find(r => r.kind === kind && (String(r.key) === String(key) || String(r.accKey) === String(key))) || null;
}
function soSay(msg) { try { alert(msg); } catch (e) { /* no dialog */ } }

/** ACCEPT: what the store settles of a delivery — accept all, accept part, return, reject (quantities add up over visits). Nothing is counted into the stock except what is accepted. */
function soAcceptOpen(r, mode) {
  if (!ptCanEdit()) return soSay('Only store users can accept.');
  const cut = r.kind === 'cut', u = r.unit, left = r.qty, recorded = r.recorded != null ? r.recorded : r.qty, back = cut ? 'the cutting master' : 'the printer', rec0 = ST_ACC && ST_ACC[soKey(r.key)] || null;
  const gate = stGateOn() && r.day >= stGateFrom();
  ptOpenDialog({
    title: cut ? 'Accept raw cutting' : 'Accept printed ' + (u === 'm' ? 'cloth' : 'pieces'),
    subtitle: [r.material, r.order].filter(Boolean).join(' · '),
    note: `${r.from} · ${nf(left)} ${u} to settle${left < recorded ? ' (of ' + nf(recorded) + ')' : ''}. ` + (gate
      ? (cut ? 'Only the accepted pieces can be issued to a karigar.' : 'Only the accepted quantity goes into the store. Returned and rejected quantities never enter it.')
      : 'The gate is off: this was counted when it was received, so this only records what the store checked.'),
    fields: [
      { key: 'action', label: 'What happened', type: 'select', value: ({ Part: 'part', Return: 'return', Reject: 'reject' })[mode] || 'all', options: [['all', 'Accept all'], ['part', 'Accept part'], ['return', 'Return to ' + back], ['reject', 'Reject']] },
      { key: 'accepted', label: 'Accepted (' + u + ')', type: 'number', step: 'any', min: 0, value: (!mode || mode === 'Accept') ? left : '' },
      { key: 'returned', label: 'Returned to ' + back + ' (' + u + ')', type: 'number', step: 'any', min: 0, value: mode === 'Return' ? left : '' },
      { key: 'rejected', label: 'Rejected (' + u + ')', type: 'number', step: 'any', min: 0, value: mode === 'Reject' ? left : '' },
      { key: 'note', label: 'Note (needed to return or reject)', span: true, value: '' },
    ],
    saveLabel: 'Save',
    onSave: async v => {
      const a = parseFloat(v.accepted) || 0, rt = parseFloat(v.returned) || 0, rj = parseFloat(v.rejected) || 0, note = String(v.note || '').trim();
      if (a < 0 || rt < 0 || rj < 0) return 'A quantity cannot be negative.';
      if (!(a + rt + rj > 0)) return 'Type what was accepted, returned or rejected.';
      if (a + rt + rj > left + 0.001) return 'That is more than the ' + nf(left) + ' ' + u + ' still to settle.';
      if ((rt > 0 || rj > 0) && !note) return 'Write why it is returned or rejected, so ' + back + ' can be told.';
      const at = new Date().toISOString();
      const rec = Object.assign({}, rec0 || {}, { key: r.key, kind: r.kind, orderNo: r.order, ref: r.ref, item: r.material, unit: u, recorded, from: r.from,
        accepted: soRound(soAccepted(rec0) + a), returned: soRound(soReturned(rec0) + rt), rejected: soRound(soRejected(rec0) + rj), note: note || (rec0 && rec0.note) || '', by: ME.email || '', at,
        log: ((rec0 && rec0.log) || []).concat([{ at, by: ME.email || '', accepted: a, returned: rt, rejected: rj, note }]) });
      delete rec.counted; delete rec.short; delete rec.damaged;
      rec.status = soAccStatus(rec, recorded);
      try { await ptPut('pt_storeAccept/' + soKey(r.key), rec); } catch (e) { return 'Not saved: ' + (e.message || e); }
      ST_ACC = Object.assign({}, ST_ACC || {}, { [soKey(r.key)]: rec });
      renderFab();
      return '';
    },
  });
  const sel = $('ptf_action');
  if (sel) sel.addEventListener('change', () => {
    const set = (a, rt, rj) => { $('ptf_accepted').value = a; $('ptf_returned').value = rt; $('ptf_rejected').value = rj; };
    const x = sel.value; if (x === 'all') set(left, '', ''); else if (x === 'part') set('', '', ''); else if (x === 'return') set('', left, ''); else set('', '', left);
  });
}
/** RETURN AFTER ACCEPT (QC found the cloth bad later). list: [{ key (the receipt), qty (left in store), unit, material, ref (challan), order, from }]. Writes the store's own RETURN entry
 *  (stReturnSave: out of the shelf, against this receipt, never more than is left of it) and notes who / when / why on the acceptance record, so History shows it. */
function soReturnOpen(list) {
  if (!ptCanEdit()) return soSay('Only store users can return goods.');
  list = (list || []).filter(x => x && x.qty > 0.001); if (!list.length) return soSay('Nothing from a printer is left in the store to return.');
  const byKey = k => list.find(x => String(x.key) === String(k)) || list[0], one = list.length === 1, f = list[0];
  const lbl = x => [x.material, x.ref, x.order].filter(Boolean).join(' · ') + ' (' + nf(x.qty) + ' ' + x.unit + ' can go back)';
  ptOpenDialog({
    title: 'Return to printer after QC', subtitle: one ? lbl(f) : 'Pick the delivery',
    note: 'It goes out of the store and is recorded against this printer, challan and order, and on the acceptance record, so History shows it as returned after QC. Never more than is left of that delivery.',
    fields: [
      one ? { key: 'dl', label: 'Delivery', value: lbl(f) + ' · ' + f.from, readonly: true, span: true }
        : { key: 'dl', label: 'Delivery', type: 'select', value: f.key, options: list.map(x => [x.key, lbl(x) + ' · ' + x.from]), span: true },
      { key: 'qty', label: 'How many go back', type: 'number', step: 'any', min: 0, value: f.qty },
      { key: 'date', label: 'Date', type: 'date', value: attToday() },
      { key: 'reason', label: 'Why (what QC found)', value: '', span: true },
    ],
    saveLabel: 'Return to printer',
    onSave: async v => {
      const x = one ? f : byKey(v.dl), mv = stMoves().find(m => m.src === 'printer' && String(m.id) === String(x.key));
      if (!mv) return 'That delivery is not on the list any more - press Refresh.';
      const reason = String(v.reason || '').trim(), qty = parseFloat(v.qty);
      if (!reason) return 'Write what QC found, so the printer can be told.';
      const err = await stReturnSave(mv, { qty, reason: 'After QC · ' + reason, date: v.date });
      if (err) return err;
      const rec0 = ST_ACC && ST_ACC[soKey(x.key)];
      if (rec0) {
        const at = new Date().toISOString(), rec = Object.assign({}, rec0, { afterQc: soRound(soNum(rec0.afterQc) + qty), log: (rec0.log || []).concat([{ at, by: ME.email || '', afterQc: qty, note: reason }]) });
        try { await ptPut('pt_storeAccept/' + soKey(x.key), rec); ST_ACC = Object.assign({}, ST_ACC || {}, { [soKey(x.key)]: rec }); } catch (e) { /* the return itself is saved; the note on the record is not essential */ }
      }
      renderFab();
      return '';
    },
  });
  const sel = $('ptf_dl');
  if (sel) sel.addEventListener('change', () => { const x = byKey(sel.value); if ($('ptf_qty')) $('ptf_qty').value = x.qty; });
}
/** From a Printed Fabric row: the deliveries of that cloth (or pieces) that can still go back. */
function soReturnFromRow(key) {
  const b = soBuildNow('');
  const list = (b.rows.retq || []).filter(x => stKey(x) === key);
  if (!list.length) return soSay('No delivery from a printer in the last 30 days has any of this left to return.');
  soReturnOpen(list);
}
function soViewOpen(r) {
  const a = r.acc || {};
  ptOpenDialog({ title: 'Settled', subtitle: [r.material, r.order].filter(Boolean).join(' · '),
    note: `Recorded ${nf(soNum(a.recorded))} ${r.unit} · ${soAccWords(a, r.unit) || 'nothing settled yet'}${a.note ? ' · ' + a.note : ''} · ${soWho(a.by)} · ${soAgo(a.at)}`,
    fields: [], saveLabel: 'Close', onSave: async () => '' });
}
/** Issue (a piece line): fills the Job Work form of the Job Work tab — in that same tab, no other screen. o: { orderNo, sku, pcs, custom }. */
async function soIssueTo(o) {
  if (!stJwOk()) return soSay('The Job Work Register is not open to this account.');
  o = o || {};
  try {
    if (SOP.tab !== 'jobwork') { SOP.tab = 'jobwork'; SOP.jwFresh = true; renderFab(); }      // printed pieces of the shelf: the form lives in the Job Work tab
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

/* ---- TOLERANT FABRIC NAMES (Ravi, 30 Nov: '92 · Queen Blue' said "No article in the master uses this cloth", yet the quilts RQL510-T / -Q are made of it) ----
 * The shelf and the printers' challans say '92'; the SKU master and the Fabric Type master say 'Voil 92'. Names are compared without case, quotes and
 * double spaces; a bare number (92) is the same cloth as any master fabric ending in that number (Voil 92, Sheeting 92 - the article list then offers
 * both, and the person picks); the master's own typos Wuffle / Chamray are read as Waffle / Chambray. */
const SO_FAB_ALIAS = { wuffle: 'waffle', chamray: 'chambray' };
function soFabNorm(n) {
  return String(n || '').toLowerCase().replace(/["'`]/g, '').replace(/\s+/g, ' ').trim().replace(/\b(wuffle|chamray)\b/g, m => SO_FAB_ALIAS[m]);
}
function soFabSame(a, b) {
  const x = soFabNorm(a), y = soFabNorm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const bare = t => (/^\d+$/.test(t) ? t : '');
  const nx = bare(x), ny = bare(y);
  if (nx) return new RegExp('(^| )' + nx + '$').test(y);
  if (ny) return new RegExp('(^| )' + ny + '$').test(x);
  return false;
}
const soColKey = c => String(c || '').toLowerCase().replace(/\s+/g, ' ').trim();
/* THE FABRIC SKUs OF A CLOTH (Ravi, 30 Nov: "fabric ke sku available hain, unko add karo"): the catalogue of fabric SKUs (printing/fabric-catalogue.js fsRows — the ones
 * built from the master and the ones added by hand) matched on colour, then on fabric by the tolerant rule above. A fabric and colour often has several (brand
 * RBP/CPC, vertical/horizontal, voil front/back): all are returned, none is guessed. Indexed by colour once per master load. */
let SO_FSK = { mdb: null, fs: null, by: null, memo: null };
function soFabSkuIndex() {
  const mdb = PTG.mdb, fsk = (PTG.masters || {}).fabricSku;
  if (SO_FSK.by && SO_FSK.mdb === mdb && SO_FSK.fs === fsk) return SO_FSK.by;
  SO_FSK = { mdb, fs: fsk, by: null, memo: new Map() };
  const by = new Map();
  try {
    (typeof fsRows === 'function' ? fsRows() : []).forEach(r => {
      if (!r || !r.sku) return;
      const k = soColKey(r.colour); if (!k) return;
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(r);
    });
  } catch (e) { /* no catalogue: the column stays blank */ }
  SO_FSK.by = by;
  return by;
}
function soFabSkus(fabric, colour) {
  const idx = soFabSkuIndex(), mk = soFabNorm(fabric) + '|' + soColKey(colour);
  if (SO_FSK.memo && SO_FSK.memo.has(mk)) return SO_FSK.memo.get(mk);        // once per fabric + colour per catalogue load, however many rows or redraws ask
  const seen = new Set();
  const out = (idx.get(soColKey(colour)) || []).filter(r => {
    const k = String(r.sku).toUpperCase();
    if (seen.has(k) || !soFabSame(fabric, r.fabric)) return false;
    seen.add(k); return true;
  });
  if (SO_FSK.memo) SO_FSK.memo.set(mk, out);
  return out;
}
const soFabSkuTip = r => [r.sku, r.brandName || r.brand, r.fabric, r.dir, r.side].filter(Boolean).join(' · ');
/** The SKU cell of a cloth row: its fabric SKUs as small chips (three shown, the rest in the tooltip); blank when the catalogue has none. */
function soFabSkuCell(b) {
  const list = soFabSkus(b && b.fabric, b && b.colour);
  if (!list.length) return '<span class="muted">—</span>';
  const chip = r => `<span title="${esc(soFabSkuTip(r))}" style="display:inline-block;margin:1px 4px 1px 0;padding:1px 7px;border-radius:999px;background:#EEF2F7;white-space:nowrap">${esc(r.sku)}</span>`;
  const more = list.length > 3 ? `<span class="muted" style="font-size:11px" title="${esc(list.map(soFabSkuTip).join('\n'))}">+${list.length - 3} more</span>` : '';
  return list.slice(0, 3).map(chip).join('') + more;
}
/** The Picture cell of a cloth row: the picture the fabric SKU catalogue holds for its colour (blank when none). */
function soFabPicCell(b) {
  const r = soFabSkus(b && b.fabric, b && b.colour).find(x => /^https?:/i.test(String(x.imageUrl || '')));
  return r ? `<img src="${esc(r.imageUrl)}" alt="" loading="lazy" style="width:44px;height:44px;object-fit:cover;border-radius:8px;border:1px solid #E6EBF1">` : '';
}

/* ---- FABRIC ISSUE: printed cloth out of the store, for an article and an order ---- */
/** The articles a printed cloth is used for, from the master data: the SKUs whose fabric (or ruffle / piping fabric) is this fabric, in this colour.
 *  Returns { '<article>': [sku, …] }. */
function soArticlesFor(fabric, colour) {
  const c = soColKey(colour), out = {};
  const rows = [].concat(Array.isArray(PTG.mdb) ? PTG.mdb : [], (typeof MDBX !== 'undefined' && MDBX && Array.isArray(MDBX.custom)) ? MDBX.custom : []);
  rows.forEach(m => {
    if (!m || !m.sku) return;
    if (c && soColKey(m.color) !== c) return;
    if (![m.fabric, m.ruffleFabric, m.pipingFabric].some(x => x && soFabSame(fabric, x))) return;
    const a = String(m.subtype || m.articleSubtype || m.articleType || '').trim() || 'Other';
    (out[a] = out[a] || []).push(obUC(m.sku));
  });
  return out;
}
/** The OPEN order lines of those SKUs — never the whole order book. [{ orderNo, sku, item, pcs }] oldest first. */
function soOrdersFor(skus) {
  const set = new Set((skus || []).map(obUC));
  return (typeof ordLines === 'function' ? ordLines() : []).filter(l => l && l.open && !l.shopDoneAt && l.qty > 0 && !/^TEST-/.test(l.orderNo) && set.has(obUC(l.sku)))
    .map(l => ({ orderNo: l.orderNo, sku: obUC(l.sku), item: [l.articleSubtype, l.color, l.size].filter(Boolean).join(' · ') || l.sku, pcs: Math.max(0, (l.qty || 0) - (l.made || 0)), date: l.orderDate || '' }))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.orderNo).localeCompare(String(b.orderNo)));
}
/** FABRIC ISSUE (Ravi, 30 Nov): "kisko issued kiya, kya article banane ke liye (master data se), jo jo related orders honge wo hi open honge". The store's own OUT entry
 *  (pt_storeLedger, what "+ Store entry" writes) — so the shelf, the Issued column and History follow — with the article, the order and who it goes to in its remark.
 *  Refused when the shelf holds less than is asked. */
function soFabricIssue(pre) {
  if (!ptCanEdit()) return soSay('Only store users can issue fabric.');
  pre = pre || {};
  const cloth = (soSource().stock || []).filter(z => z.unit === 'm' && z.qty > 0.001).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  if (!cloth.length) return soSay('There is no printed cloth on the shelf to issue.');
  /* OPENED FROM A ROW (Ravi, 30 Nov: "jis row ke liye issue karu only wahi row show ho"): the cloth is that row and nothing else - no list of every cloth.
   * Only the "+ Fabric issue" button, which is not tied to a row, keeps the list. */
  const rowMode = !!pre.fabric;
  let sel;
  if (rowMode) {
    sel = (soSource().stock || []).find(z => z.unit === 'm' && z.fabric === pre.fabric && String(z.colour || '') === String(pre.colour || ''));
    if (!sel) return soSay('That cloth is not on the shelf list any more - press Refresh.');
    if (!(sel.qty > 0.001)) return soSay('There is no ' + sel.name + ' on the shelf to issue.');
  } else sel = cloth[0];
  const cutters = [...new Set((PT.cut || []).map(c => soWho(c && c.addedBy)).filter(Boolean))];
  ptOpenDialog({
    title: 'Fabric issue', subtitle: 'Printed cloth out of the store',
    note: 'This is the store\'s own OUT entry (the same as "+ Store entry" > Taken out by hand). The article is worked out from the master data, and only the open orders of that article are offered.',
    fields: [
      rowMode ? { key: 'cloth', label: 'Printed cloth', value: sel.name + ' · ' + nf(sel.qty) + ' m on the shelf', readonly: true, span: true }
        : { key: 'cloth', label: 'Printed cloth', type: 'select', value: sel.key, options: cloth.map(z => [z.key, z.name + ' · ' + nf(z.qty) + ' m on the shelf']) },
      { key: 'article', label: 'Made into (article)', type: 'select', value: '', options: [['', '…']] },
      { key: 'order', label: 'For order', type: 'select', value: '', options: [['', '…']], span: true },
      { key: 'qty', label: 'Metres to issue', type: 'number', step: '0.01', min: 0, value: '' },
      { key: 'to', label: 'Issued to', value: '', list: cutters },
      { key: 'note', label: 'Note', span: true, value: '' },
    ],
    saveLabel: 'Issue',
    onSave: async v => {
      const z = rowMode ? sel : cloth.find(x => x.key === v.cloth); if (!z) return 'Pick the printed cloth.';
      const qty = parseFloat(v.qty), to = String(v.to || '').trim(), art = String(v.article || '').trim(), ordSku = String(v.order || '');
      if (!isFinite(qty) || qty <= 0) return 'How many metres?';
      if (!to) return 'Who is it issued to?';
      const arts = soArticlesFor(z.fabric, z.colour);
      if (Object.keys(arts).length && !art) return 'Pick the article it is made into.';
      if (art && soOrdersFor(arts[art] || []).length && !ordSku) return 'Pick the order it is for (only the open orders of ' + art + ' are listed).';
      const bal = stBalances(stMoves()).find(b => b.key === z.key), have = bal ? bal.qty : 0;
      if (qty > have + 0.001) return 'Only ' + nf(have) + ' m of ' + z.name + ' is on the shelf.';
      const ord = ordSku.split('|')[0], remark = ['Fabric issue', art ? 'for ' + art : '', ord, 'to ' + to, String(v.note || '').trim()].filter(Boolean).join(' · ');
      const err = await stSave({ kind: 'OUT', unit: 'm', fabric: z.fabric, colour: z.colour || '', qty, date: attToday(), remark, orderNo: ord });
      if (err) return err;
      renderFab();
      return '';
    },
  });
  /* the article and the order depend on the cloth, then on the article: filled in here, since a dialog field has no change hook of its own */
  const body = $('ptDlgBody'), fill = (id, list, keep) => {
    const el = $('ptf_' + id); if (!el) return;
    el.innerHTML = list.map(o => `<option value="${esc(o[0])}">${esc(o[1])}</option>`).join('');
    if (keep && list.some(o => o[0] === keep)) el.value = keep;
  };
  const arts = () => { const z = rowMode ? sel : (cloth.find(x => x.key === ($('ptf_cloth') || {}).value) || sel); return soArticlesFor(z.fabric, z.colour); };
  const orders = () => {
    const a = arts()[($('ptf_article') || {}).value] || [], list = soOrdersFor(a);
    fill('order', list.length ? list.map(l => [l.orderNo + '|' + l.sku, l.orderNo + ' · ' + l.item + ' · ' + nf(l.pcs) + ' pcs to make']) : [['', a.length ? 'No open order for this article' : 'Pick the article first']]);
  };
  const articles = () => {
    const a = Object.keys(arts()).sort();
    fill('article', a.length ? a.map(x => [x, x]) : [['', 'No article in the master uses this cloth']]);
    orders();
  };
  articles();
  if (body) body.addEventListener('change', e => { if (e.target && e.target.id === 'ptf_cloth') articles(); else if (e.target && e.target.id === 'ptf_article') orders(); });
}
async function soAct(kind, key, act) {
  const r = soFind(kind, key); if (!r) return soSay('That row is not on the list any more - press Refresh.');
  if (act === 'View') return soViewOpen(r);
  if (kind === 'print' || kind === 'cut') return soAcceptOpen(r, act);
  if (kind === 'retq') return soReturnOpen([r]);
  if (kind === 'stock') {
    if (r.unit === 'm') return soFabricIssue({ fabric: r.fabric, colour: r.colour });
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
/* clicks on the tab bar, in the lists and on the shelf */
if ($('stTabs')) $('stTabs').addEventListener('click', e => {
  const g = e.target.closest ? e.target.closest('[data-so-go]') : null;
  if (g) { if (g.getAttribute('data-so-go') === 'fabissue') soFabricIssue({}); return; }
  const t = e.target.closest ? e.target.closest('[data-st-tab]') : null; if (!t) return;
  SOP.tab = t.getAttribute('data-st-tab');
  if (SOP.tab === 'jobwork') SOP.jwFresh = true;
  renderFab();
});
if ($('fbTable')) $('fbTable').addEventListener('click', e => {
  const f = e.target.closest ? e.target.closest('[data-so-fab]') : null;
  if (f) { const z = (soSource().stock || []).find(x => x.key === f.getAttribute('data-so-fab')); if (z) soFabricIssue({ fabric: z.fabric, colour: z.colour }); return; }
  const rt = e.target.closest ? e.target.closest('[data-so-ret]') : null;
  if (rt) { soReturnFromRow(rt.getAttribute('data-so-ret')); return; }
  const p = e.target.closest ? e.target.closest('[data-so-pcs]') : null;
  if (p) soIssueTo({ sku: p.getAttribute('data-so-pcs') });
});
if ($('soWrap')) {
  $('soWrap').addEventListener('click', e => {
    const g = e.target.closest ? e.target.closest('[data-so-go]') : null;
    if (g) { const w = g.getAttribute('data-so-go'); if (w === 'fabissue') soFabricIssue({}); else if (w === 'custom') soIssueTo({ custom: true }); else if (w === 'issue') soIssueTo({}); return; }
    const sw = e.target.closest ? e.target.closest('[data-so-gate]') : null;
    if (sw) { try { localStorage.setItem('storeAcceptGate', sw.getAttribute('data-so-gate')); } catch (x) { /* no storage */ } renderFab(); return; }
    const t = e.target.closest ? e.target.closest('[data-so-act]') : null; if (!t) return;
    soAct(t.getAttribute('data-so-kind'), t.getAttribute('data-so-key'), t.getAttribute('data-so-act'));
  });
  $('soWrap').addEventListener('change', e => {
    if (e.target && e.target.id === 'soGateFrom' && /^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) { try { localStorage.setItem('storeAcceptFrom', e.target.value); } catch (x) { /* no storage */ } renderFab(); }
  });
}
/* Refresh also asks again which deliveries have been settled. */
if ($('fbGo')) $('fbGo').addEventListener('click', () => { ST_ACC = null; });
