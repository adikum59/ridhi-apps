/* THE STORE WINDOW (Store → Fabric): three tabs — Printed Fabric · Acceptance · Job Work — and a small History view behind a link.
 * (Ravi, 30 Nov, his note: "mujhe ye window kuch aise chahiye")
 *
 *   PRINTED FABRIC  All the printed fabric in the store: the shelf as inventory/store.js draws it (SKU · Picture · Item · IN Stock · Issued · Received) with an Issue
 *                   button on every row. Issuing cloth asks to whom, and offers every OPEN ORDER of every article this cloth is used for (worked out from the master
 *                   data) as a checklist — one order or several at once, ticked together. One total metres is typed and split across the orders ticked by how much
 *                   each still needs, up to 10% over the calculated figure (Ravi, 2 Dec). It writes the store's own OUT entry per order (pt_storeLedger — what
 *                   "+ Store entry" writes), with the order and who it goes to in its remark, and refuses more than the shelf holds.
 *   ACCEPTANCE      What arrives: printed fabric from the printers (challan receipts) and raw cutting from the cutting master (Cutting Data entries). Each can be accepted
 *                   whole, accepted in part, RETURNED or REJECTED (with a reason). The record is pt_storeAccept/<key>: accepted / returned / rejected, cumulative, so a
 *                   delivery can be settled in steps.
 *   JOB WORK        The Job Work register moved here (its own pane, in place), and above it what is READY to issue — accepted cut pieces plus items that need no cutting —
 *                   each with an Issue button that fills the Job Work form in this same tab (no other screen), the pieces still out with karigars (Receive), and
 *                   "+ Custom order issue". Everything writes the records the Job Work register writes (pt_baseData, with its zipper and ruffle locks and its guards).
 *
 * THE RULE (inventory/store.js: ST_CUTOVER_DAY, ST_ACC; the only method). From the cutover day: a printer's receipt waits here and only the ACCEPTED quantity is counted
 * into the store (nothing is counted twice: receipts before the cutover keep their automatic IN), and cut pieces are issuable only as far as they are accepted.
 * A returned quantity never enters the stock.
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
  if (r.kind === 'issue') return { status: r.stat || 'Ready to issue', tone: 'blu', action: 'Issue' };
  return { status: soNum(r.received) > 0 ? 'Part received' : 'With karigar', tone: 'blu', action: 'Receive' };
}
/** What a store movement is called in History: its words, status and tone (a movement is never a button). */
function soMoveInfo(mv) {
  const m = mv.unit === 'm';
  if (mv.src === 'printer') return { activity: m ? 'Printed fabric in' : 'Printed pieces in', from: 'Printer · ' + (mv.printer || ''), stat: 'In store', tone: 'grn' };
  if (mv.src === 'plan') return { activity: 'Fabric to PPC plan', from: 'PPC plan', stat: 'Issued', tone: 'blu' };
  if (mv.src === 'cut') return mv.qty < 0 ? { activity: 'Fabric to cutting', from: 'Cutting', stat: 'Issued', tone: 'blu' } : { activity: 'Cut pieces', from: 'Cutting master', stat: 'Cut', tone: 'grn' };
  if (mv.src === 'waste') return { activity: 'Left over fabric back from cutting', from: 'Cutting', stat: 'Back', tone: 'amb' };
  if (mv.kind === 'RETURN') return { activity: 'Returned to printer', from: 'To · ' + (mv.printer || 'printer'), stat: 'Returned', tone: 'amb' };
  if (mv.kind === 'OUT') return { activity: m ? 'Fabric issue' : 'Pieces out', from: 'Store', stat: 'Issued', tone: 'blu' };
  if (mv.kind === 'OPENING') return { activity: 'Opening stock', from: 'Store', stat: 'Opening', tone: 'grn' };
  if (mv.kind === 'ADJUST') return { activity: 'Correction', from: 'Store', stat: 'Corrected', tone: 'amb' };
  return { activity: 'Taken in by hand', from: 'Store', stat: 'In', tone: 'grn' };
}
/**
 * The lists' data. src: { vlog (flowVlogRows), cut (Cutting Data), ready ([{ key, orderNo, sku, item, pcs, x }]), base (Job Work register),
 * stock ([{ key, unit, sku, fabric, colour, name, qty, last }]: every printed cloth / pieces balance of the store), moves (stMoves()),
 * avail ([{ orderNo, sku, item, pcs, cutReq }]: order lines Job Work lets you issue), held ({ 'ORDER|SKU': pieces cut but not accepted yet }) };
 * o: { today, win, from, to, acc ({ <soKey>: record }), gate ({ from } — the cutover day), q, iso (a date reader), now }. A typed From / To wins over the window.
 * Returns { rows: { print, cut, issue, krecv, hist, stock }, kpi, counts }.
 */
function soBuild(src, o) {
  const iso = o.iso || (() => ''), dayOf = at => iso(at) || soDayOf(at);
  const typed = !!(o.from || o.to), from = typed ? (o.from || '') : soFrom(o.today, o.win), to = typed ? (o.to || '') : '', acc = o.acc || {};
  const gate = { from: (o.gate && o.gate.from) || '' };
  const inWin = d => (!from || (!!d && d >= from)) && (!to || (!!d && d <= to));
  const accOf = k => acc[soKey(k)] || null;
  const q = String(o.q || '').toLowerCase().trim();
  const hit = r => !q || [r.order, r.ref, r.material, r.from, r.activity].join(' ').toLowerCase().indexOf(q) >= 0;
  const rows = { print: [], stock: [], cut: [], issue: [], krecv: [], hist: [] };
  const up = s => String(s || '').trim().toUpperCase(), held = src.held || {};
  /* a delivery still to settle: from the cutover day on, every unsettled one */
  const pend = (day, rec, recorded) => {
    if (day && day < gate.from) return 0;                    // before the cutover: counted at once, nothing to accept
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
  const counts = { print: rows.print.length, cut: rows.cut.length, accept: rows.print.length + rows.cut.length, issue: rows.issue.length, krecv: rows.krecv.length, jobwork: rows.issue.length, hist: rows.hist.length, stock: rows.stock.length };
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
const SOP = { tab: 'fabric', accBusy: false, card: '' };      // card: the Acceptance card that is open ('print' | 'cut' | 'today' | '')
const ST_JW = { in: false, home: null, next: null };
const SO_MAX_ROWS = 300;
const stJwOk = () => (typeof flowMay === 'function' ? flowMay('pbase') : true);
/** Opening the Job Work Register (any way) goes to the Store Desk's Job Work tab when this account may open both and the screen is not the phone's own layout. */
function stJwRedirect() {
  try {
    if (typeof mobOn === 'function' && mobOn()) return false;
    const me = typeof ME !== 'undefined' ? ME : null, tabs = me && me.tabs && me.tabs.length ? me.tabs : null;
    if (tabs && !me.admin && !tabs.includes('fab')) return false;
    if (!stJwOk() || !$('stJwHost')) return false;
    SOP.tab = 'jobwork';
    return true;
  } catch (e) { return false; }
}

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
  #soWrap .so-card{background:#fff;border:1px solid #E6EBF1;border-radius:18px;padding:18px 22px;text-align:left;font:inherit;color:inherit;width:100%;display:block}
  #soWrap button.so-card{cursor:pointer}
  #soWrap button.so-card:hover{border-color:#B9C6D6}
  #soWrap button.so-card:focus-visible{outline:3px solid #2F5D8C55;outline-offset:2px}
  #soWrap button.so-card.on{border-color:#2F5D8C;box-shadow:0 0 0 2px #2F5D8C33;background:#F4F8FC}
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
  @media (max-width:760px){#soWrap .so-list{overflow-x:auto}#soWrap table{min-width:900px}}`;
  document.head.appendChild(st);
}

/** Every order line Job Work itself lets a karigar be issued, by the same rules as its issue form (bdOrdersFor: ordered less issued, held down by cutting where cutting is required —
 *  and by what the store has accepted — and bdPrintedBackErr for a printed line). Kept until the registers it reads change. */
let SO_AV = { sig: null, rows: [] };
function soAvailLines() {
  if (typeof ordLines !== 'function' || typeof bdCutReq !== 'function' || typeof obIssueOfOrder !== 'function') return [];
  const lines = ordLines(), sig = [lines, PT.base, PT.cut, PTG.press, typeof QC !== 'undefined' && QC ? QC.checks : null, typeof FLOW !== 'undefined' && FLOW ? FLOW.ppc : null, (PT.base || []).length, ST_ACC];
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
const soBuildNow = q => soBuild(soSource(), { today: dToday(), win: '7', from: SOP.tab === 'accept' ? '' : ($('fbD1') || {}).value || '', to: SOP.tab === 'accept' ? '' : ($('fbD2') || {}).value || '', acc: ST_ACC || {}, gate: { from: ST_CUTOVER_DAY }, q: SOP.tab === 'accept' ? '' : q,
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
  show('stToolCard', tab !== 'accept' && tab !== 'jobwork'); show('stTableCard', fab); show('fbKpis', fab); show('fbMsg', fab);
  if ($('soWrap')) $('soWrap').classList.toggle('hide', fab || jw);      // Job Work: only the old Job Work pane, nothing of ours around it
  if ($('stJwHost') && !jw) $('stJwHost').classList.add('hide');
}
function stTabsHtml(counts) {
  const tabs = SO_TABS.filter(t => t[0] !== 'jobwork' || stJwOk()).map(t => {
    const n = counts && t[0] === 'accept' && counts[t[0]] != null ? ` <b>${nf(counts[t[0]])}</b>` : '';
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
  if (tab === 'jobwork') { stJwEmbed(); return true; }
  stJwRelease();
  soRender(b);
  return true;
}

const soKpi = (l, v, color, sub, card) => card
  ? `<button type="button" class="so-card${SOP.card === card ? ' on' : ''}" data-so-card="${card}" aria-pressed="${SOP.card === card}"><div class="l">${esc(l)}</div><div class="v" style="color:${color}">${v}</div><div class="l">${esc(sub)}</div></button>`
  : `<div class="so-card"><div class="l">${esc(l)}</div><div class="v" style="color:${color}">${v}</div><div class="l">${esc(sub)}</div></div>`;
function soRowHtml(r) {
  const v = soView(r), can = ptCanEdit() || r.kind === 'issue' || r.kind === 'krecv';
  const cls = v.action === 'Receive' ? 'rec' : v.action === 'View' ? 'plain' : 'pri';
  const sub = r.kind === 'hist' ? (soAgo(r.at) || r.day || '') + (r.by ? ' · ' + soWho(r.by) : '')
    : r.kind === 'print' ? 'Received ' + soAgo(r.at) + (r.acc ? ' · ' + soAccWords(r.acc, r.unit) : '') : r.kind === 'cut' ? 'Added ' + soAgo(r.at) + (r.acc ? ' · ' + soAccWords(r.acc, r.unit) : '')
    : r.kind === 'krecv' ? 'Issued ' + (r.day || '') : r.avail ? (r.stat || 'Pieces available') : 'Ready to issue';
  const settle = r.kind === 'print' || r.kind === 'cut';
  const qtyNote = (r.kind === 'print' || r.kind === 'cut') && r.recorded != null && r.recorded !== r.qty ? `<div class="so-s">of ${esc(nf(r.recorded))} ${esc(r.unit)}</div>` : '';
  return `<tr><td><b>${esc(r.activity)}</b><div class="so-s">${esc(sub)}</div></td>`
    + `<td><b>${esc(r.order || '—')}</b><div class="so-m">${esc(r.ref)}</div></td>`
    + `<td>${esc(r.material)}${r.kind === 'hist' && r.note ? `<div class="so-s">${esc(r.note)}</div>` : ''}</td><td><b${r.qty < 0 ? ' style="color:#9B2C2C"' : ''}>${esc(nf(r.qty))} ${esc(r.unit)}</b>${qtyNote}${r.kind === 'krecv' && r.received ? `<div class="so-s">${esc(nf(r.received))} back of ${esc(nf(r.issued))}</div>` : ''}</td>`
    + `<td>${esc(r.from)}</td><td><span class="so-pill ${v.tone}">${esc(v.status)}</span></td>`
    + `<td>${settle ? ['Accept', 'Part', 'Return'].map(a => `<button type="button" class="so-btn mini ${a === 'Accept' ? 'pri' : 'plain'}" data-so-act="${a}" data-so-kind="${esc(r.kind)}" data-so-key="${esc(r.key)}"${can ? '' : ' disabled title="Only store users can do this"'}>${a}</button>`).join(' ') : v.action ? `<button type="button" class="so-btn ${cls}" data-so-act="${esc(v.action)}" data-so-kind="${esc(r.kind)}" data-so-key="${esc(r.kind === 'hist' && r.accKey ? r.accKey : r.key)}"${can ? '' : ' disabled title="Only store users can do this"'}>${esc(v.action)}</button>` : ''}</td></tr>`;
}
function soTableHtml(list, empty) {
  if (!list.length) return `<div class="so-empty">${ST_ACC === null || STORE.rows === null ? 'Reading the store…' : esc(empty)}</div>`;
  const shown = list.slice(0, SO_MAX_ROWS);
  return `<div class="so-scroll"><table><thead><tr><th>Activity</th><th>Order / Challan</th><th>Material</th><th>Qty</th><th>From</th><th>Status</th><th>Action</th></tr></thead><tbody>${shown.map(soRowHtml).join('')}</tbody></table></div>`
    + (list.length > shown.length ? `<div class="so-empty">${nf(shown.length)} of ${nf(list.length)} shown — narrow the dates or search.</div>` : '');
}
const soSection = (title, sub, body) => `<div><div class="so-bar" style="margin:0 0 8px"><h3>${esc(title)}</h3><span class="so-s">${esc(sub)}</span></div><div class="so-list">${body}</div></div>`;
/** The cards and lists of the open tab (Acceptance, Job Work, History), drawn in #soWrap. */
function soRender(b) {
  const w = $('soWrap'); if (!w) return;
  if (ST_ACC === null) { w.innerHTML = '<div class="so-empty">Reading the store…</div>'; return; }
  b = b || soBuildNow(($('fbQ') || {}).value || '');
  const dated = !!(($('fbD1') || {}).value || ($('fbD2') || {}).value);
  const tail = `<div class="so-s">${dated ? 'Showing the dates chosen above.' : 'History shows the last 7 days: pick From / To above for other dates.'}${STORE.at ? ' Read live · ' + esc(STORE.at) : ''}</div>`;
  if (SOP.tab === 'accept') {
    const card = SOP.card, today = dToday();
    const secPrint = soSection('Printed fabric from the printers', 'Accept all, part or return', `<div id="soListPrint">${soTableHtml(b.rows.print, 'Nothing is waiting from the printers.')}</div>`);
    const secCut = soSection('Raw cutting from the cutting master', 'Accepted pieces move to Job Work', `<div id="soListCut">${soTableHtml(b.rows.cut, 'No cutting is waiting for acceptance.')}</div>`);
    const settled = b.rows.hist.filter(x => x.acc && x.day === today);
    const secToday = soSection('Settled today', 'printed cloth and raw cutting: counted, accepted, returned, who and when. Press the card again to go back.', `<div id="soListToday">${soTableHtml(settled, 'Nothing has been settled today yet.')}</div>`);
    w.innerHTML = `<div class="so-kpis">${soKpi('Printed fabric to accept', nf(b.kpi.printPending), '#C2405A', 'Challans waiting' + (b.kpi.printM ? ' · ' + nf(b.kpi.printM) + ' m' : ''), 'print')}${soKpi('Raw cutting to accept', nf(b.kpi.cutPending), '#B7791F', 'Cutting master entries', 'cut')}`
      + `${soKpi('Accepted today', nf(b.kpi.acceptedToday), '#2E7D5B', 'Deliveries settled', 'today')}</div>`
      + (card === 'print' ? secPrint : card === 'cut' ? secCut : card === 'today' ? secToday : secPrint + secCut) + tail;
    return;
  }
  if (SOP.tab === 'hist') {
    w.innerHTML = soSection('History', nf(b.counts.hist) + ' line(s): accepted, returned, rejected, every store movement, karigar issues and receipts', `<div id="soListHist">${soTableHtml(b.rows.hist, 'Nothing for this filter.')}</div>`) + tail;
    return;
  }
  w.innerHTML = '';      // the Job Work tab draws nothing of its own: the old Job Work pane stands there
}
function soFind(kind, key) {
  const b = soBuildNow('');
  return [].concat(b.rows.print, b.rows.stock, b.rows.cut, b.rows.issue, b.rows.krecv, b.rows.hist).find(r => r.kind === kind && (String(r.key) === String(key) || String(r.accKey) === String(key))) || null;
}
function soSay(msg) { try { alert(msg); } catch (e) { /* no dialog */ } }

/* ==== TWO PCs, ONE STORE (Ravi, 30 Nov; behind the switch lineHold, the one the cutting form uses: core/line-hold.js) ====
 * Accept, Fabric issue and Return to printer each check what is left and then write. Two PCs doing that at the same moment both saw
 * the same figure: a delivery settled twice, a shelf issued below zero, a receipt sent back twice. Now what is being settled (a delivery,
 * a cloth, a receipt) is HELD by one PC at a time, the acceptance record / store book is read again from the database inside the hold,
 * the check is made on that fresh copy, and Save pressed again for the same figures writes the same entry (never a second one).
 * ERRORS (one rule): stock is at stake, so anything that stops the hold or the fresh read fails loudly and nothing is saved.
 * Letting go of the hold is the one quiet step (core/line-hold.js says why). Switch off: every save behaves exactly as it did. */
const SO_DRAFTS = new Map();   // the figures of a save → the id they are written under, so a second Save press writes the same entry
const stHeldWhy = e => 'Nothing was saved — what the store holds could not be read again (' + ((e && e.message) || e) + '). Check the connection and press Save again.';
/** Runs save(held) while this PC holds what is being settled; `key` names it (a delivery, a cloth, a receipt). Switch off: save(false), as before. */
function stHeldSave(register, key, form, save) {
  if (!lineHoldOn()) return save(false);
  return lineHoldRun({ register, orderNo: key, sku: '', form }, () => save(true));
}
/** Inside a hold: the store book is read again from the database. '' when read, 'saved' when `id` is already in it (an earlier press of Save got through), else the sentence to show. */
async function stHeldBook(id) {
  try { STORE.rows = ptList(await ptGetFresh('pt_storeLedger')); }
  catch (e) { console.warn('[store hold] could not read the store book before saving:', e); return stHeldWhy(e); }
  return id && STORE.rows.some(x => x && (x.id || x._key) === id) ? 'saved' : '';
}

/** ACCEPT: what the store settles of a delivery — accept all, accept part, return (quantities add up over visits). Nothing is counted into the stock except what is accepted. */
function soAcceptOpen(r, mode) {
  if (!ptCanEdit()) return soSay('Only store users can accept.');
  const cut = r.kind === 'cut', u = r.unit, left = r.qty, recorded = r.recorded != null ? r.recorded : r.qty, back = cut ? 'the cutting master' : 'the printer', rec0 = ST_ACC && ST_ACC[soKey(r.key)] || null;
  ptOpenDialog({
    title: cut ? 'Accept raw cutting' : 'Accept printed ' + (u === 'm' ? 'cloth' : 'pieces'),
    subtitle: [r.material, r.order].filter(Boolean).join(' · '),
    note: `${r.from} · ${nf(left)} ${u} to settle${left < recorded ? ' (of ' + nf(recorded) + ')' : ''}. ` + (cut ? 'Only the accepted pieces can be issued to a karigar.' : 'Only the accepted quantity goes into the store. A returned quantity never enters it.'),
    fields: [
      { key: 'action', label: 'What happened', type: 'select', value: ({ Part: 'part', Return: 'return' })[mode] || 'all', options: [['all', 'Accept all'], ['part', 'Accept part'], ['return', 'Return to ' + back]] },
      { key: 'accepted', label: 'Accepted (' + u + ')', type: 'number', step: 'any', min: 0, value: (!mode || mode === 'Accept') ? left : '' },
      { key: 'returned', label: 'Returned to ' + back + ' (' + u + ')', type: 'number', step: 'any', min: 0, value: mode === 'Return' ? left : '' },
      { key: 'note', label: 'Note (needed to return)', span: true, value: '' },
    ],
    saveLabel: 'Save',
    onSave: async v => {
      /* ONE NUMBER RULE (switch lineHold): the same words as every other form; pieces are whole, a blank box is 0 */
      if (lineHoldOn()) { const numErr = ptNumErr(v.accepted, 'Accepted', u === 'pcs' ? 'pcs' : 'm', true) || ptNumErr(v.returned, 'Returned', u === 'pcs' ? 'pcs' : 'm', true); if (numErr) return numErr; }
      const a = parseFloat(v.accepted) || 0, rt = parseFloat(v.returned) || 0, rj = 0, note = String(v.note || '').trim();
      if (a < 0 || rt < 0 || rj < 0) return 'A quantity cannot be negative.';
      if (!(a + rt + rj > 0)) return 'Type what was accepted or returned.';
      if (a + rt + rj > left + 0.001) return 'That is more than the ' + nf(left) + ' ' + u + ' still to settle.';
      if ((rt > 0 || rj > 0) && !note) return 'Write why it is returned, so ' + back + ' can be told.';
      return soAcceptSave(r, rec0, { a, rt, rj, note });
    },
  });
  const sel = $('ptf_action');
  if (sel) sel.addEventListener('change', () => {
    const set = (a, rt) => { $('ptf_accepted').value = a; $('ptf_returned').value = rt; };
    const x = sel.value; if (x === 'all') set(left, ''); else if (x === 'part') set('', ''); else set('', left);
  });
}
/** Saves one acceptance step (accept / return) of a delivery: held, checked on a fresh read, written once. '' when saved, else the sentence to show. */
async function soAcceptSave(r, rec0, f) {
  const form = lineHoldDraftId(SO_DRAFTS, 'sa_', { key: r.key, a: f.a, rt: f.rt, note: f.note });
  const err = await stHeldSave('storeAccept', r.key, form, held => soAcceptWrite(r, rec0, f, held ? form : ''));
  if (!err) lineHoldDraftDone(SO_DRAFTS, form);
  return err;
}
/** Saves a Fabric issue of cloth `z`: the cloth is held, the book read again, the shelf and the order checked on it, the entry written once. */
async function soIssueSave(z, f) {
  const form = lineHoldDraftId(SO_DRAFTS, 'st_', { cloth: z.key, qty: f.qty, to: f.to, art: f.art, ordSku: f.ordSku, note: f.note });
  const err = await stHeldSave('storeCloth', z.key, form, held => soIssueWrite(z, f, held ? form : ''));
  if (!err) lineHoldDraftDone(SO_DRAFTS, form);
  return err;
}
/** Saves a Return to printer of `v` from receipt `mv`: the receipt is held, the book read again, how much can still go back worked out on it, the entry written once. */
async function stReturnHeld(mv, v) {
  const form = lineHoldDraftId(SO_DRAFTS, 'st_', { ref: mv.id, qty: v.qty, reason: v.reason, date: v.date });
  const err = await stHeldSave('storeReturn', mv.id, form, async held => {
    if (held) { const fresh = await stHeldBook(form); if (fresh === 'saved') return ''; if (fresh) return fresh; }
    return stReturnSave(mv, v, held ? form : '');
  });
  if (!err) lineHoldDraftDone(SO_DRAFTS, form);
  return err;
}
/** Writes one acceptance step. `rec0` is the record as the dialog opened on it. With a `form` (the hold is on): the record is read again, the figures are
 *  checked against what is STILL to settle there, and it is written only if nobody wrote it in between. '' when saved, else the sentence to show. */
async function soAcceptWrite(r, rec0, f, form) {
  const key = soKey(r.key), path = 'pt_storeAccept/' + key, cut = r.kind === 'cut', recorded = r.recorded != null ? r.recorded : r.qty, u = r.unit;
  let base = rec0;
  if (form) {
    try { base = (await ptGetFresh(path)) || null; } catch (e) { console.warn('[store hold] could not read ' + path + ' before saving:', e); return stHeldWhy(e); }
    if (base && (base.log || []).some(x => x && x.form === form)) { stAccPut(key, base); renderFab(); return ''; }   // an earlier press of Save got through
    const left = soPending(recorded, base);
    if (f.a + f.rt + f.rj > left + 0.001) {
      if (base) stAccPut(key, base);
      renderFab();
      return 'Not saved — somebody else settled part of this delivery meanwhile: ' + nf(left) + ' ' + u + ' is still to settle. Check the list and try again.';
    }
  }
  const at = new Date().toISOString();
  const rec = Object.assign({}, base || {}, { key: r.key, kind: r.kind, orderNo: r.order, ref: r.ref, item: r.material, unit: u, recorded, from: r.from,
    accepted: soRound(soAccepted(base) + f.a), returned: soRound(soReturned(base) + f.rt), rejected: soRound(soRejected(base) + f.rj), note: f.note || (base && base.note) || '', by: ME.email || '', at,
    log: ((base && base.log) || []).concat([Object.assign({ at, by: ME.email || '', accepted: f.a, returned: f.rt, rejected: f.rj, note: f.note }, form ? { form } : {})]) });
  delete rec.counted; delete rec.short; delete rec.damaged;
  rec.status = soAccStatus(rec, recorded);
  try {
    if (form) { if (await ptCas(path, base, rec)) return 'Not saved — somebody else saved this ' + (cut ? 'cutting' : 'delivery') + ' at the same moment. Press Save again.'; }
    else await ptPut(path, rec);
  } catch (e) { return 'Not saved: ' + (e.message || e); }
  stAccPut(key, rec);
  renderFab();
  return '';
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
/** The printed cloth, in metres, that the pieces still to make on one order line need: the PPC plan's own figure where the line has one, else the master row's
 *  own Consumption field (the same figure Demand, RFD requirements and Printing fabric m² all read — NOT the geometric cloth-per-piece suggestion
 *  master-database.js works out from the cut size, which is only ever offered there as a suggested Consumption to set, never used live elsewhere).
 *  null when neither is known (nothing is then capped, and the form says so). */
/** HOW MUCH OVER (Ravi, 2 Dec: "me 10% + issue kar saku"): a line's calculated need is a floor, not an exact cut — some wastage is normal, so up to
 *  10% over the calculated figure can still be issued. Applies wherever a line's need is capped, single order or several together. */
const SO_OVER = 1.1;
/** What the store has already issued for a line, in metres (0 when none). */
function soIssuedM(line) { if (!line) return 0; const z = typeof stIssuedForLine === 'function' ? stIssuedForLine(line.orderNo, line.sku) : { m: 0 }; return z.m; }
/** What is still to issue for a line: the 10%-buffered need less what the store has already issued for it (null when the need is not known). */
function soLeftM(line) { if (!line || line.need == null) return null; return Math.max(0, Math.round((line.need * SO_OVER - soIssuedM(line)) * 100) / 100); }
function soNeedM(orderNo, sku, pcs) {
  try {
    const p = typeof FLOW !== 'undefined' && FLOW && FLOW.ppc && typeof flowKey === 'function' ? FLOW.ppc[flowKey(orderNo, sku)] : null, f = p && p.fabric;
    if (f && +f.perPc > 0) return Math.round(+f.perPc * pcs * 100) / 100;
    const m = typeof mdbOf === 'function' ? mdbOf(sku) : null, cons = m && +m.consumption > 0 ? +m.consumption : 0;
    if (cons > 0) return Math.round(cons * pcs * 100) / 100;
  } catch (e) { /* unknown */ }
  return null;
}
/** The OPEN order lines of those SKUs — never the whole order book. [{ orderNo, sku, item, pcs }] oldest first. */
function soOrdersFor(skus) {
  const set = new Set((skus || []).map(obUC));
  return (typeof ordLines === 'function' ? ordLines() : []).filter(l => l && l.open && !l.shopDoneAt && l.qty > 0 && !/^TEST-/.test(l.orderNo) && set.has(obUC(l.sku)))
    .map(l => ({ orderNo: l.orderNo, sku: obUC(l.sku), item: [l.articleSubtype, l.color, l.size].filter(Boolean).join(' · ') || l.sku, pcs: Math.max(0, (l.qty || 0) - (l.made || 0)), date: l.orderDate || '', need: soNeedM(l.orderNo, obUC(l.sku), Math.max(0, (l.qty || 0) - (l.made || 0))) }))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.orderNo).localeCompare(String(b.orderNo)));
}
/** Every open order line of every article this cloth is used for (soArticlesFor's articles, merged), each tagged with its article. */
function soOrdersAll(z) {
  const arts = soArticlesFor(z.fabric, z.colour), out = [];
  Object.keys(arts).forEach(a => soOrdersFor(arts[a]).forEach(l => out.push(Object.assign({ art: a }, l))));
  return out.sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.orderNo).localeCompare(String(b.orderNo)));
}
/** FABRIC ISSUE (Ravi, 30 Nov): "kisko issued kiya, kya article banane ke liye (master data se), jo jo related orders honge wo hi open honge". The store's own OUT entry
 *  (pt_storeLedger, what "+ Store entry" writes) — so the shelf, the Issued column and History follow — with the article, the order and who it goes to in its remark.
 *  Refused when the shelf holds less than is asked.
 *  SEVERAL ORDERS, ONE NUMBER (Ravi, 2 Dec: "me yaha multiple article select kar saku and one time me fabric ki qty dalkar issue kar saku"): every open order of
 *  every article this cloth is used for is offered as a checklist (soOrdersAll, across articles — not one article at a time), one total metres is typed, and it is
 *  split across the orders ticked in proportion to how much each still needs (soLeftM, which already carries the 10% allowance) — so one Save writes one store OUT
 *  entry per order, each correctly tied to its own order for Order Tracking/RFD, and none pushed past its own cap. */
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
  const orderLabel = l => l.orderNo + ' · ' + l.art + ' · ' + l.item + ' · ' + nf(l.pcs) + ' pcs to make' + (soLeftM(l) == null ? '' : ' · up to ' + nf(soLeftM(l)) + ' m');
  ptOpenDialog({
    title: 'Fabric issue', subtitle: 'Printed cloth out of the store',
    note: 'This is the store\'s own OUT entry (the same as "+ Store entry" > Taken out by hand). The orders are worked out from the master data — every open order of every '
      + 'article this cloth is used for is offered. Tick one order or several and type the total metres: it is split across them by how much each still needs. Up to 10% '
      + 'over an order\'s calculated need can be issued.',
    fields: [
      rowMode ? { key: 'cloth', label: 'Printed cloth', value: sel.name + ' · ' + nf(sel.qty) + ' m on the shelf', readonly: true, span: true }
        : { key: 'cloth', label: 'Printed cloth', type: 'select', value: sel.key, options: cloth.map(z => [z.key, z.name + ' · ' + nf(z.qty) + ' m on the shelf']) },
      { key: 'orders', label: 'For order(s)', type: 'multi', value: [], options: [], span: true },
      { key: 'qty', label: 'Total metres to issue', type: 'number', step: '0.01', min: 0, value: '' },
      { key: 'to', label: 'Issued to', value: '', list: cutters },
      { key: 'note', label: 'Note', span: true, value: '' },
    ],
    saveLabel: 'Issue',
    onSave: async v => {
      const z = rowMode ? sel : cloth.find(x => x.key === v.cloth); if (!z) return 'Pick the printed cloth.';
      /* ONE NUMBER RULE (switch lineHold) */
      if (lineHoldOn()) { const numErr = ptNumErr(v.qty, 'Total metres to issue', 'm'); if (numErr) return numErr; }
      const qty = parseFloat(v.qty), to = String(v.to || '').trim();
      if (!isFinite(qty) || qty <= 0) return 'How many metres, in total?';
      if (!to) return 'Who is it issued to?';
      const picked = Array.isArray(v.orders) ? v.orders.filter(Boolean) : [];
      if (!picked.length) return 'Tick at least one order.';
      const all = soOrdersAll(z), withLeft = picked.map(k => all.find(l => l.orderNo + '|' + l.sku === k)).filter(Boolean)
        .map(l => ({ l, left: soLeftM(l) || 0 })).filter(x => x.left > 0.001);
      if (!withLeft.length) return 'Nothing more is needed for the order(s) ticked (with the 10% allowance already counted).';
      const totalLeft = Math.round(withLeft.reduce((s, x) => s + x.left, 0) * 100) / 100;
      if (qty > totalLeft + 0.005) return 'Only ' + nf(totalLeft) + ' m in total can be issued for the order(s) ticked (with the 10% allowance).';
      const bal = stBalances(stMoves()).find(b => b.key === z.key), have = bal ? bal.qty : 0;
      if (qty > have + 0.001) return 'Only ' + nf(have) + ' m of ' + z.name + ' is on the shelf.';
      /* SPLIT BY NEED: each order's share is proportional to how much of its own (10%-buffered) need is still left, so none is pushed past its
       * own cap. The last share takes whatever rounding left over, so the shares always add up to exactly the total typed. */
      const note = String(v.note || '').trim();
      let remaining = qty, errs = [];
      for (let i = 0; i < withLeft.length; i++) {
        const { l, left } = withLeft[i], isLast = i === withLeft.length - 1;
        const share = isLast ? remaining : Math.min(left, Math.round((qty * left / totalLeft) * 100) / 100);
        remaining = Math.round((remaining - share) * 100) / 100;
        if (share <= 0.001) continue;
        const err = await soIssueSave(z, { qty: share, to, art: l.art, ordSku: l.orderNo + '|' + l.sku, arts: { [l.art]: [l.sku] }, note });
        if (err) errs.push(l.orderNo + ': ' + err);
      }
      if (errs.length) return errs.join(' · ');
      renderFab();
      return '';
    },
  });
  /* the order checklist depends on the cloth: rebuilt here, since a dialog field has no change hook of its own */
  const body = $('ptDlgBody');
  const renderOrders = () => {
    const z = rowMode ? sel : (cloth.find(x => x.key === ($('ptf_cloth') || {}).value) || sel);
    const box = body.querySelector('.ptmulti'); if (!box) return;
    const checked = new Set([...box.querySelectorAll('[data-multi="orders"]:checked')].map(x => x.value));
    const list = soOrdersAll(z);
    box.innerHTML = list.length ? list.map(l => { const val = l.orderNo + '|' + l.sku; return `<label style="display:inline-flex;align-items:center;gap:6px;font-weight:400;cursor:pointer">`
      + `<input type="checkbox" data-multi="orders" value="${esc(val)}" style="width:auto"${checked.has(val) ? ' checked' : ''}>${esc(orderLabel(l))}</label>`; }).join('')
      : '<span class="muted">No open order uses this cloth.</span>';
    qtyHint();
  };
  /* the box says the most this many orders together can take */
  const qtyHint = () => {
    const q = $('ptf_qty'); if (!q) return;
    const z = rowMode ? sel : (cloth.find(x => x.key === ($('ptf_cloth') || {}).value) || sel);
    const all = soOrdersAll(z), checked = [...body.querySelectorAll('[data-multi="orders"]:checked')].map(x => x.value);
    const total = Math.round(checked.reduce((s, k) => { const l = all.find(x => x.orderNo + '|' + x.sku === k); return s + (l ? (soLeftM(l) || 0) : 0); }, 0) * 100) / 100;
    q.placeholder = checked.length ? 'at most ' + nf(total) + ' m total' : ''; if (checked.length) q.max = String(total); else q.removeAttribute('max');
  };
  renderOrders();
  if (body) body.addEventListener('change', e => {
    if (e.target && e.target.id === 'ptf_cloth') renderOrders();
    else if (e.target && e.target.getAttribute && e.target.getAttribute('data-multi') === 'orders') qtyHint();
  });
}
/** What stops a Fabric issue of `f.qty` m of cloth `z`: more than the order takes, or more than the shelf holds. '' when it may go. Reads STORE.rows, so with the hold on it is the fresh book. */
function soIssueWhy(z, f) {
  /* NOT MORE THAN THE ORDER TAKES (Ravi, 29 Nov: "jitna fabric us order me lage usase jyada issue n ho pay") */
  const line = f.ordSku ? soOrdersFor(f.arts[f.art] || []).find(l => l.orderNo + '|' + l.sku === f.ordSku) : null, left = line ? soLeftM(line) : null;
  if (left != null && f.qty > left + 0.005) {
    const cap = Math.round(line.need * SO_OVER * 100) / 100;
    return line.pcs <= 0 ? 'Nothing is left to make on ' + line.orderNo + ' (' + line.sku + '), so it needs no more cloth.' : left <= 0.005
      ? 'The cloth for ' + line.orderNo + ' is already issued (' + nf(line.need) + ' m needed, up to ' + nf(cap) + ' m allowed with the 10% allowance).'
      : 'Only ' + nf(left) + ' m more can be issued for ' + line.orderNo + ' (' + nf(line.pcs) + ' pcs need ' + nf(line.need) + ' m, up to ' + nf(cap) + ' m with the 10% allowance; ' + nf(soIssuedM(line)) + ' m already issued).';
  }
  const bal = stBalances(stMoves()).find(b => b.key === z.key), have = bal ? bal.qty : 0;
  return f.qty > have + 0.001 ? 'Only ' + nf(have) + ' m of ' + z.name + ' is on the shelf.' : '';
}
/** Writes the store's OUT entry of a Fabric issue. With an `id` (the hold is on): the store book is read again first and the checks are made on it, so what another PC
 *  issued a moment ago is counted; the entry is written under `id`, so a second press of Save never writes a second one. '' when saved, else the sentence to show. */
async function soIssueWrite(z, f, id) {
  if (id) {
    const fresh = await stHeldBook(id);
    if (fresh === 'saved') return '';
    if (fresh) return fresh;
  }
  const why = soIssueWhy(z, f);
  if (why) { if (id) renderFab(); return why; }
  const ord = f.ordSku.split('|')[0], remark = ['Fabric issue', f.art ? 'for ' + f.art : '', ord, 'to ' + f.to, f.note].filter(Boolean).join(' · ');
  return stSave({ id: id || undefined, kind: 'OUT', unit: 'm', fabric: z.fabric, colour: z.colour || '', qty: f.qty, date: attToday(), remark, orderNo: ord, forSku: f.ordSku.split('|')[1] || '', article: f.art, issuedTo: f.to });
}
async function soAct(kind, key, act) {
  const r = soFind(kind, key); if (!r) return soSay('That row is not on the list any more - press Refresh.');
  if (act === 'View') return soViewOpen(r);
  if (kind === 'print' || kind === 'cut') return soAcceptOpen(r, act);
  if (kind === 'stock') {
    if (r.unit === 'm') return soFabricIssue({ fabric: r.fabric, colour: r.colour });
    return soIssueTo({ sku: r.sku });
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
  const p = e.target.closest ? e.target.closest('[data-so-pcs]') : null;
  if (p) soIssueTo({ sku: p.getAttribute('data-so-pcs') });
});
if ($('soWrap')) {
  $('soWrap').addEventListener('click', e => {
    const cd = e.target.closest ? e.target.closest('[data-so-card]') : null;
    if (cd) { const k = cd.getAttribute('data-so-card'); SOP.card = SOP.card === k ? '' : k; renderFab(); return; }
    const g = e.target.closest ? e.target.closest('[data-so-go]') : null;
    if (g) { if (g.getAttribute('data-so-go') === 'fabissue') soFabricIssue({}); return; }
    const t = e.target.closest ? e.target.closest('[data-so-act]') : null; if (!t) return;
    soAct(t.getAttribute('data-so-kind'), t.getAttribute('data-so-key'), t.getAttribute('data-so-act'));
  });
}
/* Refresh also asks again which deliveries have been settled. */
if ($('fbGo')) $('fbGo').addEventListener('click', () => { ST_ACC = null; });
