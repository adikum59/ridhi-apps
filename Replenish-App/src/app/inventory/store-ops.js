/* STORE OPERATIONS (Ravi, 29 Nov: "Store Operations: receive printed fabric, accept raw cutting and issue material to karigar, all in one place").
 * One list on the Fabric tab (button "Store Operations"), one action per row:
 *   Printed fabric  — printed cloth / pieces a printer's challan was received for      → Receive  (the store confirms what it counted)
 *   Raw cutting     — a cutting entry the cutting master made                            → Review   (the store confirms the pieces)
 *   Karigar issue   — raw cutting waiting to be issued (the flow's "Raw cutting in store") → Issue   (the existing Job Work issue form, filled in)
 *   Karigar receive — pieces still out with a karigar                                    → Receive  (the existing Job Work receive dialog)
 *
 * ACCEPT IS A CONFIRMATION ONLY. It writes one record to pt_storeAccept/<key> (who, when, counted, short, damaged, note) and does not move a
 * stock figure: the store's automatic IN and OUT (inventory/store.js stFlowMoves) stay exactly as they were. "Pending" is a received challan
 * line or a cutting entry that has no such record yet. A raw-cutting line is "ready to issue" once its cutting entries are accepted.
 * Whoever made the Cutting Data entry is the "cutting master" — no new login. The existing Store page stays one click away ("View shelf stock").
 *
 * A NEW LIST: pt_storeAccept must be in the database rules and in Supabase core.sy_list before this goes live (until then a save is refused
 * on the live ERP; on the UAT preview saves stay in the browser). */

/* SO-PURE-BEGIN */
const SO_WINS = [['today', 'Today'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['all', 'All']];
const SO_TABS = [['all', 'All activity'], ['print', 'Printed receive'], ['cut', 'Cutting acceptance'], ['issue', 'Karigar issue'], ['krecv', 'Receive from karigar'], ['hist', 'History']];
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
  if (r.acc) {
    const sh = +r.acc.short || 0;
    return sh > 0 ? { status: 'Short ' + sh + ' ' + r.unit, tone: 'red', action: 'View' } : { status: 'Accepted', tone: 'grn', action: 'View' };
  }
  if (r.kind === 'print') return { status: 'Pending receive', tone: 'amb', action: 'Receive' };
  if (r.kind === 'cut') return { status: 'Accept', tone: 'amb', action: 'Review' };
  if (r.kind === 'issue') return { status: 'Ready to issue', tone: 'blu', action: 'Issue' };
  return { status: (+r.received || 0) > 0 ? 'Part received' : 'With karigar', tone: 'blu', action: 'Receive' };
}
/**
 * The whole screen's data. src: { vlog (flowVlogRows), cut (Cutting Data), ready ([{ key, orderNo, sku, item, pcs, x }]), base (Job Work register) };
 * o: { today, win, acc ({ <soKey>: record }), q, iso (a date reader), now }. Returns { rows: { print, cut, issue, krecv, hist }, kpi }.
 */
function soBuild(src, o) {
  const iso = o.iso || (() => ''), dayOf = at => iso(at) || soDayOf(at);
  const from = soFrom(o.today, o.win), acc = o.acc || {};
  const inWin = d => !from || (!!d && d >= from);
  const accOf = k => acc[soKey(k)] || null;
  const q = String(o.q || '').toLowerCase().trim();
  const hit = r => !q || [r.order, r.ref, r.material, r.from, r.activity].join(' ').toLowerCase().indexOf(q) >= 0;
  const rows = { print: [], cut: [], issue: [], krecv: [], hist: [] };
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
  let issuedToday = 0;
  (src.base || []).forEach(b => {
    if (!b || /^TEST-/.test(String(b.orderNo || ''))) return;
    if (o.today && dayOf(b.addedAt) === o.today) issuedToday += parseFloat(b.issuePieces) || 0;
    const iss = parseFloat(b.issuePieces) || 0, rec = parseFloat(b.receivedPieces) || 0, rej = parseFloat(b.rejectionPieces) || 0;
    const left = iss - rec - rej;
    if (b.frozen || !(left > 0)) return;
    rows.krecv.push({ kind: 'krecv', key: b.id, at: b.addedAt || '', day: dayOf(b.issueDate || b.addedAt), activity: 'Karigar receive', order: b.orderNo || '', ref: up(b.sku),
      material: [b.articleSubtype, b.color, b.size].filter(Boolean).join(' · ') || up(b.sku), qty: left, unit: 'pcs', received: rec, issued: iss, from: 'From · ' + (b.empName || 'karigar') });
  });
  const kpi = { printPending: new Set(rows.print.map(r => r.ref)).size, cutPending: rows.cut.length, ready: rows.issue.length, issuedToday: Math.round(issuedToday) };
  const newest = (a, b) => String(b.at).localeCompare(String(a.at));
  rows.print.sort(newest); rows.cut.sort(newest);
  rows.hist.sort((a, b) => String((b.acc && b.acc.at) || b.at).localeCompare(String((a.acc && a.acc.at) || a.at)));
  rows.krecv.sort((a, b) => String(a.day).localeCompare(String(b.day)));
  const counts = { print: rows.print.length, cut: rows.cut.length, issue: rows.issue.length, krecv: rows.krecv.length, hist: rows.hist.length };
  Object.keys(rows).forEach(k => { rows[k] = rows[k].filter(hit); });
  return { rows, kpi, counts };
}
/** The rows a tab shows, in the order the screen reads them. */
function soTabRows(rows, tab) {
  return tab === 'all' ? [].concat(rows.print, rows.cut, rows.issue, rows.krecv) : (rows[tab] || []);
}
/* SO-PURE-END */

/* ---- the screen ---- */
const SOP = { on: false, tab: 'all', q: '', win: '7', acc: null, accBusy: false };
const SO_MAX_ROWS = 400;

function soCss() {
  if (document.getElementById('soCss')) return;
  const st = document.createElement('style'); st.id = 'soCss';
  st.textContent = `
  #soWrap{display:flex;flex-direction:column;gap:22px;padding:6px 2px 24px}
  #soWrap .so-h1{margin:0;font-size:30px;font-weight:800;letter-spacing:-.02em}
  #soWrap .so-sub{font-size:15px;color:#5A6472;margin-top:4px}
  #soWrap .so-head{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-end;justify-content:space-between}
  #soWrap .so-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px}
  #soWrap .so-card{background:#fff;border:1px solid #E6EBF1;border-radius:18px;padding:18px 22px}
  #soWrap .so-card .l{font-size:14px;color:#5A6472}
  #soWrap .so-card .v{font-size:40px;font-weight:800;line-height:1.15;margin:6px 0 4px}
  #soWrap .so-tabs{display:flex;flex-wrap:wrap;gap:10px}
  #soWrap .so-tab{font:inherit;font-size:15px;font-weight:500;border-radius:12px;border:1px solid #E1E6EE;background:#fff;color:#17202B;padding:10px 18px;min-height:44px;cursor:pointer;width:auto}
  #soWrap .so-tab b{margin-left:6px}
  #soWrap .so-tab.on{background:#2F5D8C;border-color:#2F5D8C;color:#fff}
  #soWrap .so-bar{display:flex;flex-wrap:wrap;gap:12px;align-items:center}
  #soWrap .so-bar input{flex:1 1 360px;min-width:0}
  #soWrap .so-bar select{flex:0 0 160px}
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
  @media (max-width:760px){#soWrap .so-list{overflow-x:auto}#soWrap table{min-width:900px}}`;
  document.head.appendChild(st);
}

/** Everything the screen reads, as soBuild wants it. */
function soSource() {
  let vlog = [], ready = [];
  try { vlog = typeof flowVlogRows === 'function' ? flowVlogRows() : []; } catch (e) { vlog = []; }
  try {
    ready = typeof flowRows === 'function' && typeof flowInView === 'function'
      ? flowRows().filter(x => flowInView('raw', x.s)).map(x => ({ key: x.s.key, orderNo: x.r.orderNo, sku: obUC(x.r.sku), item: flowChItem(x.r), pcs: flowIssuable(x.r, x.s), x })) : [];
  } catch (e) { ready = []; }
  return { vlog, cut: PT.cut || [], base: PT.base || [], ready };
}
const soBuildNow = q => soBuild(soSource(), { today: dToday(), win: SOP.win, acc: SOP.acc || {}, q, iso: at => (typeof ptIsoDate === 'function' ? ptIsoDate(at) : '') || '' });

async function soLoadAcc() {
  if (SOP.accBusy) return;
  SOP.accBusy = true;
  try { const v = await ptGet('pt_storeAccept'); SOP.acc = v && typeof v === 'object' ? v : {}; } catch (e) { SOP.acc = SOP.acc || {}; }
  SOP.accBusy = false;
}

/** Show or hide the Fabric tab's own toolbar and table behind the screen. */
function soShow(on) {
  const pane = $('paneFab'); if (!pane) return;
  [...pane.children].forEach(c => { if (c.id !== 'soWrap') c.style.display = on ? 'none' : ''; });
  const w = $('soWrap'); if (w) w.classList.toggle('hide', !on);
}
function soOpsOpen() {
  SOP.on = true; soCss(); soShow(true);
  soRender();
  if (STORE.rows === null) ensureStore(false); else renderFab();
  if (SOP.acc === null) soLoadAcc().then(() => { if (SOP.on) soRender(); });
}
function soOpsClose() { SOP.on = false; soShow(false); renderFab(); }

const soKpi = (l, v, color, sub) => `<div class="so-card"><div class="l">${esc(l)}</div><div class="v" style="color:${color}">${v}</div><div class="l">${esc(sub)}</div></div>`;
function soRowHtml(r) {
  const v = soView(r), can = ptCanEdit() || r.kind === 'issue' || r.kind === 'krecv';
  const cls = v.action === 'Receive' ? 'rec' : v.action === 'View' ? 'plain' : 'pri';
  const sub = r.acc ? 'Accepted ' + soAgo(r.acc.at) + (r.acc.by ? ' · ' + soWho(r.acc.by) : '')
    : r.kind === 'print' ? 'Received ' + soAgo(r.at) : r.kind === 'cut' ? 'Added ' + soAgo(r.at)
    : r.kind === 'krecv' ? 'Issued ' + (r.day || '') : 'Ready to issue';
  return `<tr><td><b>${esc(r.activity)}</b><div class="so-s">${esc(sub)}</div></td>`
    + `<td><b>${esc(r.order || '—')}</b><div class="so-m">${esc(r.ref)}</div></td>`
    + `<td>${esc(r.material)}</td><td><b>${esc(nf(r.qty))} ${esc(r.unit)}</b>${r.kind === 'krecv' && r.received ? `<div class="so-s">${esc(nf(r.received))} back</div>` : ''}</td>`
    + `<td>${esc(r.from)}</td><td><span class="so-pill ${v.tone}">${esc(v.status)}</span></td>`
    + `<td><button type="button" class="so-btn ${cls}" data-so-act="${esc(v.action)}" data-so-kind="${esc(r.kind)}" data-so-key="${esc(r.key)}"${can ? '' : ' disabled title="Only store users can do this"'}>${esc(v.action)}</button></td></tr>`;
}
function soListHtml(b) {
  const list = soTabRows(b.rows, SOP.tab);
  if (!list.length) return `<div class="so-empty">${SOP.acc === null || STORE.rows === null ? 'Reading the store…' : 'Nothing here for this filter.'}</div>`;
  const shown = list.slice(0, SO_MAX_ROWS);
  return `<table><thead><tr><th>Activity</th><th>Order / Challan</th><th>Material</th><th>Qty</th><th>From</th><th>Status</th><th>Action</th></tr></thead><tbody>${shown.map(soRowHtml).join('')}</tbody></table>`
    + (list.length > shown.length ? `<div class="so-empty">${nf(shown.length)} of ${nf(list.length)} shown — narrow the dates or search.</div>` : '');
}
function soRender() {
  const w = $('soWrap'); if (!w || !SOP.on) return;
  soCss();
  const b = soBuildNow(''), fb = SOP.q ? soBuildNow(SOP.q) : b;
  const tabCount = t => b.counts[t];
  w.innerHTML = `<div class="so-head"><div><h1 class="so-h1">Store Operations</h1><div class="so-sub">Receive printed fabric, accept raw cutting and issue material to karigar, all in one place.</div></div>`
    + `<button type="button" class="so-btn plain" data-so-go="shelf">View shelf stock</button></div>`
    + `<div class="so-kpis">${soKpi('Printed fabric pending', nf(b.kpi.printPending), '#C2405A', 'Challans waiting for receive')}${soKpi('Raw cutting to accept', nf(b.kpi.cutPending), '#B7791F', 'Cutting master entries pending')}`
    + `${soKpi('Ready for karigar issue', nf(b.kpi.ready), '#2F5D8C', 'Cutting lines to issue')}${soKpi('Issued today', nf(b.kpi.issuedToday), '#2E7D5B', 'Pieces issued')}</div>`
    + `<div class="so-tabs" role="group" aria-label="Show">${SO_TABS.map(t => `<button type="button" class="so-tab${SOP.tab === t[0] ? ' on' : ''}" data-so-tab="${t[0]}">${esc(t[1])}${tabCount(t[0]) != null ? ` <b>${nf(tabCount(t[0]))}</b>` : ''}</button>`).join('')}</div>`
    + `<div class="so-bar"><input id="soQ" aria-label="Search" placeholder="Search order no., fabric, colour, challan, SKU…" value="${esc(SOP.q)}">`
    + `<select id="soWin" aria-label="Dates">${SO_WINS.map(x => `<option value="${x[0]}"${SOP.win === x[0] ? ' selected' : ''}>${x[1]}</option>`).join('')}</select>`
    + `<button type="button" class="so-btn pri" data-so-go="entry">+ New store entry</button></div>`
    + `<div class="so-list" id="soList">${soListHtml(fb)}</div>`
    + `<div class="so-s">Accepting records that the store checked the goods; it does not change any stock figure. Printer deliveries and cutting entries of the chosen dates are listed; karigar issue and receive show what is open now. ${STORE.at ? 'Read live · ' + esc(STORE.at) : ''}</div>`;
}
function soFind(kind, key) {
  const b = soBuildNow('');
  return [].concat(b.rows.print, b.rows.cut, b.rows.issue, b.rows.krecv, b.rows.hist).find(r => r.kind === kind && String(r.key) === String(key)) || null;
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
      soRender();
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
function soAct(kind, key, act) {
  const r = soFind(kind, key); if (!r) return soSay('That row is not on the list any more — press Refresh.');
  if (act === 'View') return soViewOpen(r);
  if (kind === 'print' || kind === 'cut') return soAcceptOpen(r);
  if (kind === 'issue') { if (r.x && typeof flowIssueEntry === 'function') return flowIssueEntry(r.x.r, r.x.s); return soSay('The Job Work issue form could not be opened from here.'); }
  if (kind === 'krecv') { if (typeof jwRecvOpen === 'function') { jwRecvOpen(key); return; } }
}

/* clicks, search and dates of the screen */
if ($('soWrap')) {
  $('soWrap').addEventListener('click', e => {
    const t = e.target.closest ? e.target.closest('[data-so-tab],[data-so-go],[data-so-act]') : null; if (!t) return;
    if (t.getAttribute('data-so-tab')) { SOP.tab = t.getAttribute('data-so-tab'); return soRender(); }
    const go = t.getAttribute('data-so-go');
    if (go === 'shelf') return soOpsClose();
    if (go === 'entry') { if ($('fbStoreNew') && $('fbStoreNew').onclick) $('fbStoreNew').onclick(); return; }
    if (t.getAttribute('data-so-act')) return soAct(t.getAttribute('data-so-kind'), t.getAttribute('data-so-key'), t.getAttribute('data-so-act'));
  });
  $('soWrap').addEventListener('input', e => {
    if (!e.target || e.target.id !== 'soQ') return;
    SOP.q = e.target.value; const l = $('soList'); if (l) l.innerHTML = soListHtml(soBuildNow(SOP.q));
  });
  $('soWrap').addEventListener('change', e => { if (e.target && e.target.id === 'soWin') { SOP.win = e.target.value; soRender(); } });
}
if ($('fbStoreOps')) $('fbStoreOps').onclick = soOpsOpen;
if ($('fbGo')) $('fbGo').addEventListener('click', () => { if (SOP.on) { SOP.acc = null; soLoadAcc().then(() => { if (SOP.on) soRender(); }); } });
