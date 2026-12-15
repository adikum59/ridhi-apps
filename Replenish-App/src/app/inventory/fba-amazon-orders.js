/* ================= FBA DISPATCH: AMAZON ORDERS TO SEND (AIR / SEA) =================
 * Business rule (12 Dec, Ravi): "jo sales order mene open kiye h for amazon Sea Air mujhe FBA dispatch me 1 bucket chahiye ki
 * wo order FBA team ko visibility rahe". FBA Dispatch opens on a tab of the approved Amazon sales orders still to send, one row
 * per order (design C, approved the same day, with "% complete" and "Pending" asked for on it):
 *   Mode (AIR / SEA) · Sales order · For month · Deliver by · SKUs · Ordered · Ready in store · Sent to FBA · Pending (pcs, %)
 *   · % complete (sent ÷ ordered, with a bar: dark = sent, light = ready in store) · See SKUs · Make FBA list.
 *   Complete = sent to FBA; pending = ordered − sent. An order drops off once nothing is pending.
 *
 * WHERE THE FIGURES COME FROM — nothing new is counted here:
 *   ordered        the sales order's own lines (pt_salesOrders), the same SKU on two lines added together;
 *   ready          the SKU's real stock in the India store (fgiStock), whichever order it came in for (13 Dec, Ravi); the order's
 *                  own Ready adds min(stock, pending) per SKU. Received-against-the-order is ordFgAt(..).store, kept as readyOrder.
 *   sent           ordFgAt(order, SKU) (orders/vendor-holdings.js): .store (received against the order and still in the
 *                  India Store) and .fba (sent to FBA by name, returns taken off) — the Order Console reads the same.
 * Make FBA list opens the ordinary Make FBA list box (fba-lists-view.js) on the order's lane, each box at what the order still
 * needs, and the list carries the order number, so its shipment is booked to this order first (fblShipRows).
 *
 * The tabs: "Amazon orders to send", "FBA lists waiting" (only while FBA lists are on), "Dispatches". The last two show the
 * screen as it was, the lists or the dispatch table under the same filters and message line. The tab is kept per browser.
 *
 * WHEN SOMETHING GOES WRONG:
 *   loud, to the user — sales orders that cannot be read say so in the tab, with the reason; the other tabs still work.
 *   There is no quiet fallback here. */
const FBAO_TAB_KEY = 'fbaTab';
const FBAO_TABS = ['orders', 'lists', 'disp'];
const FBAO_MODE_PILL = { AIR: 'pill-air', SEA: 'pill-sea' };
const FBAO_LANE = { AIR: 'air', SEA: 'sea' };
const FBAO_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

let FBAO = { tab: '', mode: '', busy: false, err: '', readAt: 0 };

/* ---- the figures ---- */
const fbaoIsAmazon = o => !!o && String(o.status) === 'approved' && (String(o.channel || '').toUpperCase() === 'AMZ' || /^AMZ-/i.test(String(o._id || o._key || '')));
const fbaoNo = o => obUC(o._id || o._key || '');
const fbaoMonth = ym => { const m = String(ym || '').match(/^(\d{4})-(\d{2})$/); return m ? `${FBAO_MONTHS[+m[2] - 1]} ${m[1]}` : ''; };
const fbaoDay = iso => { const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
/** "0%", "<1%", "37%" — a sliver is never shown as 0. */
const fbaoPct = (a, b) => { const p = b > 0 ? a / b * 100 : 0; return p <= 0 ? '0%' : p < 1 ? '<1%' : `${Math.min(100, Math.round(p))}%`; };

/** What each SKU has in the India store right now, whichever order it was received for (Ravi, 13 Dec: "ready in store me actual
 *  inventory dikhani chahiye chahe kisi bhi order ke liye ho"). One pass over the ledger: Map SKU → pieces. */
function fbaoStore() {
  const m = new Map();
  if (typeof fgiStock === 'function') fgiStock().forEach((b, sku) => m.set(sku, Math.max(0, Math.round(b.current || 0))));
  return m;
}
/** One order's SKUs: [{ sku, ordered, ready, readyOrder, sent, pending }], the same SKU on two lines added together.
 *  ready = the SKU's real stock in the store (any order); readyOrder = what was received against this order. */
function fbaoSkus(o, store) {
  const by = new Map();
  (Array.isArray(o.lines) ? o.lines : Object.values(o.lines || {})).forEach(l => {
    const sku = obUC(l && l.sku), q = Number(l && l.qty) || 0;
    if (sku && q > 0) by.set(sku, (by.get(sku) || 0) + q);
  });
  const no = fbaoNo(o), st = store || fbaoStore();
  return [...by].map(([sku, ordered]) => {
    const fg = ordFgAt(no, sku) || {}, sent = Math.max(0, Math.min(ordered, fg.fba || 0));
    return { sku, ordered, ready: Math.max(Math.max(0, fg.store || 0), st.get(sku) || 0), readyOrder: Math.max(0, fg.store || 0), sent, pending: ordered - sent };
  }).sort((a, b) => b.pending - a.pending || a.sku.localeCompare(b.sku));
}

/** What one SKU of an order is doing, for See SKUs (Ravi, 12 Dec: "isme ye kese mark hoga ki ye sku ship ho chuka to FBA").
 *  Nothing is marked by hand. Sent comes from the FBA dispatches booked to this order — Ship on an FBA list, or a Finished Goods
 *  dispatch naming it — and shows their shipment IDs; "On FBA list" is an open list made for this order (Make FBA list here).
 *  Returns { text, tone, ships } — tone: done / part / list / ready / none. */
function fbaoStatus(no, s) {
  const fg = ordFgAt(no, s.sku) || {};
  const seen = new Map();
  (fg.docs || []).forEach(d => { if (d && d.type === 'FBA') { const k = d.shipment || (d.st === 'shipped' ? 'shipped' : 'with the FBA team'); seen.set(k, (seen.get(k) || 0) + (Number(d.qty) || 0)); } });
  const ships = [...seen].map(([k, q]) => `${k} · ${nf(Math.round(q))} pcs`);
  let onList = 0;
  if (typeof fblLists === 'function') Object.values(fblLists()).forEach(l => {
    if (!l || obUC(l.orderNo) !== no || !FBL_ALLOTTING.includes(l.status)) return;
    Object.values(l.lines || {}).forEach(x => { if (obUC(x && x.sku) === s.sku) onList += Number(x.qty) || 0; });
  });
  if (s.pending <= 0) return { text: 'Sent — complete', tone: 'done', ships };
  if (s.sent > 0) return { text: `Part sent · ${nf(s.pending)} to go${onList ? ` · ${nf(onList)} on an FBA list` : ''}`, tone: 'part', ships };
  if (onList > 0) return { text: `On an FBA list · ${nf(onList)} pcs — waiting to ship`, tone: 'list', ships };
  if (s.ready > 0) return { text: s.readyOrder > 0 ? 'Ready in store — make an FBA list' : `${nf(s.ready)} in store (not received for this order) — make an FBA list`, tone: 'ready', ships };
  return { text: 'Not in store yet', tone: 'none', ships };
}
const FBAO_TONE = { done: 'color:#15803d;font-weight:700', part: 'color:#1d4ed8;font-weight:700', list: 'color:#1d4ed8;font-weight:600',
  ready: 'color:#15803d;font-weight:600', none: 'color:var(--muted)' };
function fbaoStatusCell(no, s) {
  const st = fbaoStatus(no, s);
  return `<span style="${FBAO_TONE[st.tone]}">${esc(st.text)}</span>`
    + (st.ships.length ? `<small>${st.ships.map(esc).join('<br>')}</small>` : '');
}

/** The approved Amazon orders with something still to send, AIR first, then the newest first. */
function fbaoOrders() {
  const store = fbaoStore();
  return (SOX.rows || []).filter(fbaoIsAmazon).map(o => {
    const skus = fbaoSkus(o, store), sum = k => skus.reduce((t, s) => t + s[k], 0);
    /* the order's own Ready: what could go now, so a SKU with 900 in store and 12 ordered adds 12, not 900 */
    const ready = skus.reduce((t, s) => t + Math.min(s.ready, s.pending), 0);
    return { no: fbaoNo(o), mode: soShipMode(o), month: fbaoMonth(o.saleMonth), by: fbaoDay(o.deliveryDate), date: o.orderDate || '',
      skus, ordered: sum('ordered'), ready, sent: sum('sent'), pending: sum('pending') };
  }).filter(x => x.pending > 0)
    .sort((a, b) => (a.mode === 'AIR' ? 0 : 1) - (b.mode === 'AIR' ? 0 : 1) || String(b.date).localeCompare(String(a.date)) || b.no.localeCompare(a.no));
}

/* ---- reading ---- */
/** Read the sales orders when they are not read yet, or after Refresh. Draws the tab when done. */
async function fbaoLoad(force) {
  if (FBAO.busy || (SOX.rows && !force)) return;
  FBAO.busy = true; FBAO.err = '';
  fbaoRender();
  try { SOX.rows = ptList(await ptGet('pt_salesOrders')); FBAO.readAt = Date.now(); }
  catch (e) { FBAO.err = e.message || String(e); console.error('FBA Dispatch, Amazon orders: the sales orders could not be read', e); }
  FBAO.busy = false;
  fbaoRender();
}

/* ---- the tab ---- */
function fbaoCompleteCell(x) {
  const sentW = x.ordered ? x.sent / x.ordered * 100 : 0, readyW = x.ordered ? Math.min(100 - sentW, x.ready / x.ordered * 100) : 0;
  return `<div class="fbao-done"><b>${fbaoPct(x.sent, x.ordered)} complete</b>`
    + `<div class="fbao-bar" title="Dark: sent to FBA · light: ready in the store"><i style="width:${sentW.toFixed(1)}%"></i>`
    + `<i class="fbao-ready" style="width:${readyW.toFixed(1)}%${x.ready ? ';min-width:3px' : ''}"></i></div></div>`;
}
const fbaoPendingCell = x => `<b class="fbao-pend">${nf(x.pending)}</b><small>${fbaoPct(x.pending, x.ordered)} pending</small>`;

function fbaoRow(x, may) {
  const pill = FBAO_MODE_PILL[x.mode] ? `<span class="pill ${FBAO_MODE_PILL[x.mode]}">${esc(x.mode)}</span>` : '<span class="muted">—</span>';
  return `<tr><td>${pill}</td><th scope="row">${esc(x.no)}</th><td>${esc(x.month || '—')}</td><td>${esc(x.by || '—')}</td>`
    + `<td class="num">${nf(x.skus.length)}</td><td class="num"><b>${nf(x.ordered)}</b></td><td class="num">${nf(x.ready)}</td><td class="num">${nf(x.sent)}</td>`
    + `<td class="num">${fbaoPendingCell(x)}</td><td>${fbaoCompleteCell(x)}</td>`
    + `<td class="num fbao-acts">${may ? `<button type="button" data-fbao-make="${esc(x.no)}">Make FBA list</button>` : ''}`
    + `<button type="button" class="ghost" data-fbao-skus="${esc(x.no)}">See SKUs</button></td></tr>`;
}

function fbaoFoot(list) {
  const sum = k => list.reduce((t, x) => t + x[k], 0), o = sum('ordered'), s = sum('sent');
  return `<tfoot><tr><td></td><th scope="row">${nf(list.length)} order(s)</th><td></td><td></td><td></td>`
    + `<td class="num"><b>${nf(o)}</b></td><td class="num"><b>${nf(sum('ready'))}</b></td><td class="num"><b>${nf(s)}</b></td>`
    + `<td class="num">${fbaoPendingCell({ pending: o - s, ordered: o })}</td><td><b class="fbao-ok">${fbaoPct(s, o)} complete</b></td><td></td></tr></tfoot>`;
}

function fbaoModeChips(all) {
  const n = m => all.filter(x => x.mode === m).length;
  const chip = (m, label) => `<button type="button" class="${FBAO.mode === m ? '' : 'ghost '}fbao-chip" data-fbao-mode="${m}" aria-pressed="${FBAO.mode === m}">${label}</button>`;
  return `<div class="fbao-chips">${chip('', 'AIR + SEA')}${chip('AIR', `AIR · ${nf(n('AIR'))}`)}${chip('SEA', `SEA · ${nf(n('SEA'))}`)}`
    + '<span class="muted">Approved Amazon sales orders — the FBA team ships these to Amazon · complete = sent to FBA, pending = ordered − sent</span></div>';
}

function fbaoHtml() {
  if (FBAO.err) return `<div class="err">The sales orders could not be read: ${esc(FBAO.err)} — press Refresh.</div>`;
  if (FBAO.busy || !SOX.rows || FGI.busy || !FGI.rows) return '<div class="muted">Reading the Amazon sales orders…</div>';
  const all = fbaoOrders(), list = all.filter(x => !FBAO.mode || x.mode === FBAO.mode), may = fblvMayList();
  if (!all.length) return '<div class="muted">No approved Amazon sales order has pieces still to send.</div>';
  return fbaoModeChips(all) + '<div class="xlwrap"><table class="xl fbao-t"><thead><tr>'
    + ['Mode', 'Sales order', 'For month', 'Deliver by', 'SKUs', 'Ordered', 'Ready in store', 'Sent to FBA', 'Pending', '% complete', '']
      .map((h, i) => `<th scope="col"${i >= 4 && i <= 8 ? ' class="num"' : ''}>${h}</th>`).join('') + '</tr></thead><tbody>'
    + (list.length ? list.map(x => fbaoRow(x, may)).join('') : '<tr><td colspan="11" class="muted">No order by this mode.</td></tr>')
    + '</tbody>' + (list.length ? fbaoFoot(list) : '') + '</table></div>';
}

/** The tab names with their counts, and which blocks of the screen show. */
function fbaoTabs() {
  const listsOn = typeof fblOn === 'function' && fblOn();
  if (!FBAO.tab) { let t = ''; try { t = localStorage.getItem(FBAO_TAB_KEY) || ''; } catch (e) { /* the browser keeps no settings: start on orders */ } FBAO.tab = FBAO_TABS.includes(t) ? t : 'orders'; }
  if (FBAO.tab === 'lists' && !listsOn) FBAO.tab = 'disp';
  const orders = SOX.rows && FGI.rows ? fbaoOrders().length : null, lists = listsOn && FGI.rows ? fblvWaiting().length : null;
  const tab = (key, label, n) => `<button type="button" role="tab" data-fbao-tab="${key}" aria-selected="${FBAO.tab === key}" class="${FBAO.tab === key ? 'on' : ''}">${label}${n == null ? '' : ' · ' + nf(n)}</button>`;
  $('fbaTabs').innerHTML = tab('orders', 'Amazon orders to send', orders) + (listsOn ? tab('lists', 'FBA lists waiting', lists) : '') + tab('disp', 'Dispatches', null);
  const t = FBAO.tab;
  $('fbaAmz').classList.toggle('fbt-off', t !== 'orders');
  $('fbaTop').classList.toggle('fbt-off', t === 'orders');
  $('fbaLists').classList.toggle('fbt-off', t !== 'lists');
  $('fbaTableCard').classList.toggle('fbt-off', t !== 'disp');
}

function fbaoRender() {
  if (!$('fbaAmz')) return;
  fbaoTabs();
  if (FBAO.tab === 'orders') $('fbaAmz').innerHTML = '<h3 style="margin:0 0 10px">Amazon orders to send</h3>' + fbaoHtml();
}

/* ---- See SKUs / Make FBA list ---- */
const fbaoFind = no => fbaoOrders().find(x => x.no === no);

/** The See SKUs list as CSV lines, the columns as on screen with the status in words and the shipments beside it (Ravi, 15 Dec: "need export button here"). */
function fbaoExportLines(x) {
  const head = ['Sales order', 'Mode', 'SKU', 'Ordered', 'Ready in store', 'Sent to FBA', 'Pending', '% complete', 'Status', 'Shipment'];
  return [head].concat(x.skus.map(s => { const st = fbaoStatus(x.no, s);
    return [x.no, x.mode || '', s.sku, s.ordered, s.ready, s.sent, s.pending, fbaoPct(s.sent, s.ordered), st.text, st.ships.join(' | ')]; }))
    .map(line => line.map(csvCell).join(','));
}
function fbaoExport(no) {
  const x = fbaoFind(no); if (!x) return fblvSay('fbaMsg', `${no} has nothing left to send — press Refresh.`, true);
  ptDownload('fba-order-' + x.no, fbaoExportLines(x));
}

function fbaoSkusOpen(no) {
  const x = fbaoFind(no); if (!x) return fblvSay('fbaMsg', `${no} has nothing left to send — press Refresh.`, true);
  const rows = x.skus.map(s => `<tr><th scope="row">${esc(s.sku)}</th><td class="num">${nf(s.ordered)}</td><td class="num">${nf(s.ready)}</td>`
    + `<td class="num">${nf(s.sent)}</td><td class="num"><b class="fbao-pend">${nf(s.pending)}</b></td><td class="num">${fbaoPct(s.sent, s.ordered)}</td>`
    + `<td>${fbaoStatusCell(x.no, s)}</td></tr>`).join('');
  ptOpenDialog({
    title: x.no, wide: true,
    subtitle: `${x.mode || '—'} · ${nf(x.skus.length)} SKU(s) · ${nf(x.ordered)} ordered · ${fbaoPct(x.sent, x.ordered)} complete`,
    html: `<div style="text-align:right;margin:0 0 6px"><button type="button" class="ghost" data-fbao-export="${esc(x.no)}" title="Download this list as a CSV file (opens in Excel)">Export</button></div>`
      + '<div class="xlwrap" style="max-height:60vh"><table class="xl fbao-t"><thead><tr><th scope="col">SKU</th><th scope="col" class="num">Ordered</th>'
      + '<th scope="col" class="num">Ready in store</th><th scope="col" class="num">Sent to FBA</th><th scope="col" class="num">Pending</th>'
      + `<th scope="col" class="num">Complete</th><th scope="col">Status · shipment</th></tr></thead><tbody>${rows}</tbody></table></div>`
      + '<div class="muted" style="font-size:12.5px;margin-top:8px">Nothing is ticked by hand: a SKU counts as sent when the FBA team presses Ship on its FBA list'
      + ' (or the store sends it to FBA naming this order). Ready in store is what the India store really holds of the SKU, whichever order it was received for, so the same pieces can show on two orders.</div>',
  });
}

async function fbaoMake(no) {
  const x = fbaoFind(no); if (!x) return fblvSay('fbaMsg', `${no} has nothing left to send — press Refresh.`, true);
  const open = x.skus.filter(s => s.pending > 0 && fgiOf(s.sku).current > 0);
  if (!open.length) return fblvSay('fbaMsg', `${no}: none of its SKUs has pieces in the India Store yet — nothing to put on a list.`, true);
  const want = {}; open.forEach(s => { want[s.sku] = s.pending; });
  await fblvMakeOpen({ orderNo: x.no, skus: open.map(s => s.sku), lane: FBAO_LANE[x.mode] || '', want });
}

/* ---- wiring ---- */
/* The See SKUs window is a dialog outside #fbaAmz, so its Export button is answered at the page. */
document.addEventListener('click', e => { const ex = e.target && e.target.closest ? e.target.closest('[data-fbao-export]') : null; if (ex) fbaoExport(ex.getAttribute('data-fbao-export')); });
if ($('paneFba')) {
  $('fbaTabs').addEventListener('click', e => {
    const b = e.target.closest('[data-fbao-tab]'); if (!b) return;
    FBAO.tab = b.getAttribute('data-fbao-tab');
    try { localStorage.setItem(FBAO_TAB_KEY, FBAO.tab); } catch (err) { /* kept for this visit only */ }
    fbaoRender();
    if (FBAO.tab === 'orders') fbaoLoad(false);
  });
  $('fbaAmz').addEventListener('click', e => {
    const mode = e.target.closest('[data-fbao-mode]');
    if (mode) { FBAO.mode = mode.getAttribute('data-fbao-mode'); return fbaoRender(); }
    const skus = e.target.closest('[data-fbao-skus]'); if (skus) return fbaoSkusOpen(skus.getAttribute('data-fbao-skus'));
    const make = e.target.closest('[data-fbao-make]'); if (make) return fbaoMake(make.getAttribute('data-fbao-make'));
  });
  $('fbaGo').addEventListener('click', () => fbaoLoad(true));   // Refresh reads the sales orders again too
}
