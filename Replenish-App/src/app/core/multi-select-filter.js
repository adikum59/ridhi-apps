/* ================= MULTI-SELECT FILTER =================
 *
 * Excel-style: a button that opens a searchable checklist. Several values at once, and "none ticked"
 * means "all" — so the filter starts out of the way and only ever narrows.
 *
 * Built rather than using <select multiple>, which needs ctrl-click to add a second value and shows
 * a fixed handful of rows. With three hundred sub-categories that is not a filter, it is a puzzle.
 */
const MS = {};

function msInit(id, label, opts) {
  MS[id] = { label, opts: opts || [], sel: new Set(), open: false };
  const el = $(id);
  el.innerHTML = '<button type="button" class="ms-btn"></button>'
    + '<div class="ms-panel hide">'
    + '<input class="ms-search" placeholder="Search…">'
    + '<div class="ms-acts"><button type="button" class="ghost ms-all">All</button>'
    + '<button type="button" class="ghost ms-none">None</button></div>'
    + '<div class="ms-list"></div></div>';
  el.querySelector('.ms-btn').onclick = e => { e.stopPropagation(); msToggle(id); };
  el.querySelector('.ms-search').oninput = () => msPaint(id);
  el.querySelector('.ms-all').onclick = () => msAllNone(id, true);
  el.querySelector('.ms-none').onclick = () => msAllNone(id, false);
  // Clicks inside the panel must not reach the document handler that closes it.
  el.querySelector('.ms-panel').onclick = e => e.stopPropagation();
  msPaint(id);
}

/* ALL AND NONE WORK ON WHAT THE LIST IS SHOWING. With a search typed, All ticks every value the
 * search found and None unticks them, the way Excel's filter does — so "red" then All picks every red.
 * With no search, both start the filter over: nothing ticked, which here means everything is shown.
 * (None used to tick every box, which read as a filter on and still showed everything.) */
function msAllNone(id, all) {
  const m = MS[id], el = $(id);
  const q = (el.querySelector('.ms-search').value || '').trim().toLowerCase();
  if (!q) m.sel = new Set();
  else m.opts.filter(o => o.toLowerCase().includes(q)).forEach(o => (all ? m.sel.add(o) : m.sel.delete(o)));
  msTidy(m);
  msPaint(id); msChanged(id);
}
/* Every value ticked is the same as none ticked — kept as none, so the button says "All" and does not
 * show as a filter that is on when nothing is being left out. */
function msTidy(m) { if (m.sel.size && m.opts.length && m.opts.every(o => m.sel.has(o))) m.sel = new Set(); }

function msToggle(id, force) {
  const open = force != null ? force : !MS[id].open;
  // One open at a time — two panels overlapping is unreadable, and closing them by hand is a chore.
  Object.keys(MS).forEach(k => { MS[k].open = false; $(k).querySelector('.ms-panel').classList.add('hide'); });
  MS[id].open = open;
  $(id).querySelector('.ms-panel').classList.toggle('hide', !open);
  if (open) { const q = $(id).querySelector('.ms-search'); q.value = ''; msPaint(id); q.focus(); }
}
document.addEventListener('click', () => Object.keys(MS).forEach(k => {
  if (MS[k].open) { MS[k].open = false; $(k).querySelector('.ms-panel').classList.add('hide'); }
}));

function msPaint(id) {
  const m = MS[id], el = $(id);
  const n = m.sel.size;
  const btn = el.querySelector('.ms-btn');
  // The button says what is chosen, not just "3 selected" — one pick is the common case and its
  // name fits, so read the toolbar and you know what you are looking at.
  btn.textContent = !n ? `All ${m.label}` : n === 1 ? [...m.sel][0] : `${n} of ${m.opts.length} ${m.label}`;
  btn.classList.toggle('on', !!n);
  btn.title = n ? [...m.sel].sort().join(', ') : `All ${m.label}`;
  const q = (el.querySelector('.ms-search').value || '').trim().toLowerCase();
  const list = m.opts.filter(o => !q || o.toLowerCase().includes(q));
  el.querySelector('.ms-list').innerHTML = list.length
    ? list.map(o => '<label class="ms-opt"><input type="checkbox" data-v="' + esc(o) + '"'
        + (m.sel.has(o) ? ' checked' : '') + '><span>' + esc(o) + '</span></label>').join('')
    : '<div class="muted" style="padding:6px">Nothing matches.</div>';
  el.querySelectorAll('.ms-list input').forEach(cb => {
    cb.onchange = () => { cb.checked ? m.sel.add(cb.dataset.v) : m.sel.delete(cb.dataset.v); msPaint(id); msChanged(id); };
  });
}

function msChanged(id) { if (MS[id].onChange) MS[id].onChange(); }
function msFill(id, vals, label) {
  const m = MS[id];
  m.opts = [...new Set(vals.map(v => (v == null ? '' : String(v).trim())).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));
  // A value that no longer exists in the data is dropped, so a stale tick cannot silently filter
  // everything away.
  m.sel = new Set([...m.sel].filter(v => m.opts.includes(v)));
  m.sig = null;                 // the list was replaced wholesale — let msRefine draw it again
  if (label) m.label = label;
  msPaint(id);
}
/**
 * Narrow a picker's list to the values still REACHABLE under the other filters.
 *
 * Two things it deliberately does NOT do, both of which msFill does:
 *
 *   It never prunes the selection. Here a value going missing means "the rest of the filters exclude
 *   it right now", not "it has left the data" — dropping the tick would change what is on screen as
 *   a side effect of redrawing a dropdown.
 *
 *   It keeps every TICKED value in the list even when nothing reachable carries it, because a tick
 *   that cannot be seen cannot be undone, and the filter would be stuck with no way back.
 *
 * Repaints only when the list actually changed. This runs on every render, and rebuilding three
 * hundred checkboxes each time is the exact cost that msFill's signature check exists to avoid.
 */
function msRefine(id, vals) {
  const m = MS[id];
  if (!m) return;
  const opts = [...new Set(vals.map(v => (v == null ? '' : String(v).trim())).filter(Boolean).concat([...m.sel]))]
    .sort((a, b) => a.localeCompare(b));
  // Joined on a control character no sub-category can contain: on a comma, ["a,b"] and
  // ["a","b"] would look like the same list and the repaint would be skipped.
  const sig = opts.join("\u0001");
  if (sig === m.sig) return;
  m.sig = sig; m.opts = opts;
  msPaint(id);
}
/** Chosen values. EMPTY MEANS ALL — the caller never has to special-case "nothing ticked". */
const msVals = id => (MS[id] ? [...MS[id].sel] : []);
const msHas = (id, v) => { const m = MS[id]; return !m || !m.sel.size || m.sel.has(String(v || '')); };
function msSet(id, arr) { if (MS[id]) { MS[id].sel = new Set((arr || []).filter(Boolean)); msPaint(id); } }
function msClearAll() { Object.keys(MS).forEach(k => { MS[k].sel = new Set(); msPaint(k); }); }

msInit('rCat', 'categories', ['A', 'B', 'C', 'D']);
msInit('rSubcat', 'sub-categories', []);
msInit('rColor', 'colors', []);
msInit('rStatus', 'statuses', []);
msInit('rSend', 'send modes', ['Air+Sea', 'Air', 'Sea', 'AWD', 'OK', 'Stopped']);
msInit('arSub', 'articles', []);
MS['arSub'].onChange = () => renderArticle();
['rCat', 'rSubcat', 'rColor', 'rStatus', 'rSend'].forEach(id => { MS[id].onChange = () => renderRepl(); });

function fillReplFilters(brands) {
  const rows = brands.flatMap(b => REPL[b]?.rows || []);
  // The option lists only change when the data/brand changes — skip the (DOM-rebuilding) work on a
  // plain re-render (sort, status edit, India-stock load), which is most renders.
  const sig = brands.join(',') + ':' + rows.length;
  if (sig === FILTERS_SIG) return;
  FILTERS_SIG = sig;
  msFill('rSubcat', rows.map(r => r.subcat));
  msFill('rColor', rows.map(r => r.color));
  msFill('rStatus', rows.map(r => r.status));
}

/* ---------- rolling month-by-month forecast (On Hand → Proj → Excess) ---------- */
// Rolling forecast from the CURRENT month onward, exactly as the user works it by hand:
//
//   CURRENT month On Hand = Warehouse + Inbound Receiving + this month's "Rec." + AWD Available
//   LATER   month On Hand = max(0, previous month's Excess) + that month's "Rec."
//                           + AWD Transit, but ONLY in the month it is due to land
//   Proj   = Avg/day × days           (current month = the days still LEFT in it; later = whole month)
//   Excess = On Hand − Proj           (negative = you run out during that month)
//
// AWD Transit is deliberately NOT part of the current month's on-hand — it is not in the warehouse yet;
// it is credited to whichever month its ETA falls in (inflow.awdDay = days until it arrives).
const FC_DEFAULT_MONTHS = 9;   // Jul '26 → Mar '27; the user picks the horizon in the toolbar
const fcMonths = () => Number(($('rHorizon') || {}).value) || FC_DEFAULT_MONTHS;
const MON_ABBR = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
let FC_PLAN = [];
// The forecast is the same for a SKU until the snapshot, the horizon or a manual projection changes —
// so it is cached across renders. Without this, every sort / filter / status edit recomputed
// 4.7k rows × N months (~140ms of the render). PROJ_VER is bumped whenever an override is written.
let FC_CACHE = new Map(), FC_CACHE_SIG = '', PROJ_VER = 0;
/* Bumped by hand wherever something the row walk reads is edited in place — a priority, a Req. Qty.
 * Counting the keys of those maps would miss a value being CHANGED, which is the common case. */
let R_VER = 0;
/* The finished rows, and the signature of everything they were worked out from. */
let R_ROWS_CACHE = { sig: '', rows: null, usHidden: 0 };
function fcFor(r) {
  const k = String(r.sku || '').trim().toUpperCase();
  let v = FC_CACHE.get(k);
  if (v === undefined) { v = replForecast(r, FC_PLAN); FC_CACHE.set(k, v); }
  return v;
}
// The sheet's monthly "Rec." headers are free text ("Jul '26", "Jul-26", "July 2026"…) — parse them to
// {m,y} so a forecast month finds its receipts column whatever the sheet happens to call it.
function parseMonthLabel(s) {
  const t = String(s || '').toLowerCase();
  const m = MON_ABBR.findIndex(a => t.includes(a));
  if (m < 0) return null;
  const ym = t.match(/'?(\d{2,4})\b/);
  let y = ym ? Number(ym[1]) : null;
  if (y != null && y < 100) y += 2000;
  return { m, y };
}
function buildFcPlan(recCols) {
  const now = new Date(), plan = [];
  const parsed = (recCols || []).map(c => ({ c, p: parseMonthLabel(c) }));
  for (let i = 0, n = fcMonths(); i < n; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
    const y = d.getFullYear(), m = d.getMonth();
    const dim = new Date(y, m + 1, 0).getDate();
    const days = i === 0 ? Math.max(0, dim - now.getDate() + 1) : dim;   // current month → days left
    const hit = parsed.find(x => x.p && x.p.m === m && (x.p.y == null || x.p.y === y));
    plan.push({ y, m, days, dim, partial: i === 0, recCol: hit ? hit.c : null,
      key: y + '-' + String(m + 1).padStart(2, '0'),          // 'YYYY-MM' — the manual-override key
      label: MON_ABBR[m].charAt(0).toUpperCase() + MON_ABBR[m].slice(1) + " '" + String(y).slice(2) });
  }
  return plan;
}
// Which forecast month an AWD-transit shipment lands in: today + inflow.awdDay. Unknown ETA → the
// next month (it is in transit, so it is certainly not sellable this month). -1 = lands outside the
// horizon, so it is never credited.
function awdArrivalIdx(r, plan) {
  const qty = r.awdTransit || 0;
  if (qty <= 0 || !plan.length) return -1;
  const day = r.inflow ? r.inflow.awdDay : null;
  if (day == null) return Math.min(1, plan.length - 1);
  const arr = new Date(); arr.setDate(arr.getDate() + Number(day));
  const i = plan.findIndex(p => p.y === arr.getFullYear() && p.m === arr.getMonth());
  if (i >= 0) return i;
  // ETA already passed (or before the horizon starts) → treat as landing now.
  return (arr.getFullYear() < plan[0].y || (arr.getFullYear() === plan[0].y && arr.getMonth() < plan[0].m)) ? 0 : -1;
}
// A manually-typed Proj for one SKU in one month, or null. Overrides live in repl/prodstatus
// .projOverride keyed "SKU|YYYY-MM", so they are independent of the sheet snapshot and survive
// "Refresh from sheet" — they only change when the user edits or clears them.
function projOvrOf(sku, monthKey) {
  const v = PROJ_OVR[String(sku).trim().toUpperCase() + '|' + monthKey];
  return (v == null || v === '') ? null : Number(v);
}
/* SEASON (Ravi, 22 Nov: "last year iska sale achcha hua tha" — RPC72-1818's Proj was 291 a month all winter, Jan '26 sold 564).
 * Proj = Avg/day × days × season factor, where
 *   season factor = last year's same month, a day  ÷  last year, a day, over the SAME window today's Avg/day comes from
 * (the last 30 or 90 days a year ago; the whole year for a SKU rated on its year). Dividing by the matching window, not the year
 * average, matters: today's Avg/day is itself taken in a season, and dividing by the year would count that season twice.
 * The snapshot (Pricing-API ReplSnap.gs) carries lym[12] = units in each calendar month of the last 12 complete months, and
 * lyw30 / lyw90 = units in the 30 / 90 days that ended a year ago. Guards: factor kept to ×0.5–×2.5; ×1 when the SKU has no
 * year history (under 12 units), when last year's month sold nothing, or beyond 12 months out. A manual Proj still wins. */
const FC_SEASON_MIN = 0.5, FC_SEASON_MAX = 2.5;
/* FC_SEASON (on / off) is declared in replenishment/replenishment.js, which runs before this file */
function fcSeasonBase(r) {
  const lym = Array.isArray(r.lym) ? r.lym : null; if (!lym) return null;
  const yr = lym.reduce((t, v) => t + (Number(v) || 0), 0); if (yr < 12) return null;
  const a30 = (r.last30 || 0) / 30, a90 = (r.last90 || 0) / 90, avg = r.avgSale || 0;
  if (r.avgHist || r.oosYear) return { perDay: yr / 365, win: 'the last 12 months' };
  if (a30 > a90 && Math.abs(avg - a30) < 0.01 && r.lyw30 > 0) return { perDay: r.lyw30 / 30, win: 'the 30 days to this date last year', units: r.lyw30 };
  if (r.lyw90 > 0) return { perDay: r.lyw90 / 90, win: 'the 90 days to this date last year', units: r.lyw90 };
  return { perDay: yr / 365, win: 'the last 12 months' };
}
function fcSeasonOf(r, p, i, base) {
  if (!FC_SEASON || !base || !(base.perDay > 0) || i >= 12) return null;
  const ly = Number(r.lym[p.m]) || 0; if (!ly) return null;
  const dimLy = new Date(p.y - 1, p.m + 1, 0).getDate(), raw = (ly / dimLy) / base.perDay;
  return { f: Math.round(Math.min(FC_SEASON_MAX, Math.max(FC_SEASON_MIN, raw)) * 100) / 100, raw, ly, dimLy, base };
}
/* ARTICLE × COLOUR SEASON (Ravi, 30 Nov: "if the sales of Apatite blue is higher in a specific month then the consideration is to be given for all
 * the products of that color … if the sales of tablecloth is increasing in a specific month, the entire table cloth category will be increased";
 * square and rectangular tablecloth are ONE category, ruffle and plain pillow cover too). The view 'a' of the Proj select.
 *   month factor = article family's month ÷ its year average  ×  colour's month ÷ its year average, over the brand's own month ÷ year
 *                  (the colour's lift above the brand, so the brand's season is not counted twice); the twelve are scaled so the year averages ×1.
 *   Only SKUs that sold in at least 11 of last year's 12 months make the indices (a SKU launched mid-year would look like a season).
 *   A thin family or colour is pulled toward ×1 (weight = its year ÷ (its year + 300 units)); each factor is kept to ×0.4–×2.5.
 *   Proj = today's Avg/day with the season of the last three months taken out (acBaseOf) × days × the month factor.
 *   NEW (under 12 units in the last 12 months): base = 70% its own pace + 30% the median Avg/day of the same family + colour (else family);
 *   no own sales = nothing projected. Discontinued = 0, as everywhere. */
const AC_SHRINK = 300, AC_MIN = 0.4, AC_MAX = 2.5, AC_FULL_MONTHS = 11;
const AC_FAMILIES = [['tablecloth', 'Tablecloth'], ['table cloth', 'Tablecloth'], ['pillow cover', 'Pillow Cover'], ['pipping pillow', 'Pillow Cover'], ['sham', 'Pillow Cover'],
  ['cushion cover', 'Pillow Cover'], ['pillow insert', 'Pillow Insert'], ['napkin', 'Napkin'], ['placemat', 'Placemat'], ['place mat', 'Placemat'], ['runner', 'Table Runner'],
  ['tissue box', 'Tissue Box Cover'], ['quilt', 'Quilt'], ['curtain', 'Curtain'], ['tree skirt', 'Tree Skirt'], ['lampshade', 'Lampshade'], ['lamp shade', 'Lampshade'],
  ['towel', 'Towel'], ['seat pad', 'Seat Pad'], ['apron', 'Apron'], ['stocking', 'Christmas Stocking'], ['coaster', 'Coaster']];
function acFamily(r) {
  const m = typeof mdbOf === 'function' ? mdbOf(r.sku) : null;
  const hay = [m && (m.articleType || m.article_type), m && m.subtype, r.subcat].filter(Boolean).join(' ').toLowerCase();
  const hit = AC_FAMILIES.find(([k]) => hay.indexOf(k) >= 0);
  return hit ? hit[1] : '';          // '' = no family known: only the colour and the brand count
}
const acCol = r => String(r.color || '').trim().toLowerCase();
let AC = { a: null, b: null, idx: null };
function acIndex() {
  const a = REPL.SP && REPL.SP.rows, b = REPL.CPC && REPL.CPC.rows;
  if (AC.idx && AC.a === a && AC.b === b) return AC.idx;
  const add = (map, k, lym) => { const t = map.get(k) || new Array(12).fill(0); for (let i = 0; i < 12; i++) t[i] += Number(lym[i]) || 0; map.set(k, t); };
  const brandOf = new Map(), O = new Map(), F = new Map(), K = new Map(), peers = new Map();
  [['SP', a], ['CPC', b]].forEach(([br, rows]) => (rows || []).forEach(r => {
    if (!r || !r.sku) return;
    brandOf.set(String(r.sku).trim().toUpperCase(), br);
    const fam = acFamily(r), col = acCol(r), lym = Array.isArray(r.lym) ? r.lym : null;
    if (lym && lym.filter(v => Number(v) > 0).length >= AC_FULL_MONTHS) { add(O, br, lym); if (fam) add(F, br + '|' + fam, lym); if (col) add(K, br + '|' + col, lym); }
    if (!isStopped(r) && (r.avgSale || 0) > 0) [br + '|' + fam + '|' + col, br + '|' + fam].forEach(k => { const l = peers.get(k) || []; l.push(r.avgSale); peers.set(k, l); });
  }));
  AC = { a, b, idx: { brandOf, O, F, K, peers, comb: new Map() } };
  return AC.idx;
}
/** A month's sales a day over the year's average a day, pulled toward ×1 when the year is thin. m = 0..11 (calendar month). */
function acIdx(series, m) {
  if (!series) return 1;
  const yr = series.reduce((t, v) => t + v, 0); if (!(yr > 0)) return 1;
  const dim = new Date(2025, m + 1, 0).getDate(), v = (series[m] / dim) / (yr / 365), w = yr / (yr + AC_SHRINK);
  return 1 + w * (v - 1);
}
/** The twelve month factors of a brand + family + colour: { f: [12], art: [12], col: [12] }, the year averaging ×1. */
function acCombOf(ix, br, fam, col) {
  const key = br + '|' + fam + '|' + col; let c = ix.comb.get(key); if (c) return c;
  const O = ix.O.get(br), F = fam ? ix.F.get(br + '|' + fam) : null, K = col ? ix.K.get(br + '|' + col) : null;
  const art = [], colr = [], raw = [];
  for (let m = 0; m < 12; m++) {
    const io = acIdx(O, m); art.push(F ? acIdx(F, m) : io); colr.push(K && io > 0 ? acIdx(K, m) / io : 1);
    raw.push(Math.min(AC_MAX, Math.max(AC_MIN, art[m] * colr[m])));
  }
  const norm = raw.reduce((t, f, m) => t + f * new Date(2025, m + 1, 0).getDate(), 0) / 365 || 1;
  c = { f: raw.map(f => Math.min(AC_MAX, Math.max(AC_MIN, f / norm))), art, col: colr };
  ix.comb.set(key, c); return c;
}
const acMedian = l => { const s = (l || []).slice().sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0; };
/** The SKU's base a day (before the month factor), and how it was found. */
/* THE BASE IS TODAY'S PACE WITH ITS SEASON TAKEN OUT. lym is the last 12 COMPLETE months (mostly this year), so it is not "last year" and
 * the growth to date is not put on it again: the Avg/day (the same figure every other view uses) is divided by the article × colour factor of
 * the month it was sold in (today less 15 days) — a SKU rated on its year (avgHist / oosYear) is already a year average. Then each month
 * gets its own factor back. */
function acBaseOf(r, ix, c, br, fam, col) {
  const lym = Array.isArray(r.lym) ? r.lym : [], yr = lym.reduce((t, v) => t + (Number(v) || 0), 0), ads = r.avgSale || 0;
  if (!(ads > 0)) return { perDay: 0, how: 'no sales pace' };
  /* THE BASE MONTH IS THE MONTH THE Avg/day WAS SOLD IN (Ravi, 1 Dec: CPC007-04 showed Dec 203 / Jan 248 against his sheet's 149 / 183 — "projection bahut
   * jyada h"). Avg/day is the last ~30 days, so it is divided by the factor of the month those days sit in (today less 15 days: on 1 Dec, November),
   * which makes that month ×1.00 as on his sheet. It was the average of the last three months' factors counting the current one, so on 1 Dec the
   * quiet December (×0.51) pulled the divisor down and every month came out about a third too high. */
  const bm = new Date(new Date().getTime() - 15 * 864e5).getMonth(), MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const win = (r.avgHist || r.oosYear) ? 1 : (c.f[bm] || 1);
  const own = ads / win, r2 = n => Math.round(n * 100) / 100;
  if (yr >= 12) return { perDay: own, how: 'Avg/day ' + r2(ads) + ' ÷ ' + r2(win) + (win === 1 && (r.avgHist || r.oosYear) ? ' (rated on its year)' : ' (the season of ' + MN[bm] + ', the month the Avg/day was sold in)') };
  /* NEW (under 12 units in the last 12 months): its own pace, steadied by what the same family + colour sells (else the family) */
  const peer = acMedian(ix.peers.get(br + '|' + fam + '|' + col)) || acMedian(ix.peers.get(br + '|' + fam));
  const pr = peer ? peer / win : own;
  return { perDay: 0.7 * own + 0.3 * pr, how: 'new: 70% its Avg/day ' + r2(ads) + ' + 30% the median of the same ' + (fam || 'article') + (col ? ' + colour' : '') + ' ' + r2(peer) + ', ÷ ' + r2(win) + ' (the season of ' + MN[bm] + ')' };
}
function acProj(r, p) {
  const ix = acIndex(), br = ix.brandOf.get(String(r.sku || '').trim().toUpperCase()) || 'SP', fam = acFamily(r), col = acCol(r);
  const c = acCombOf(ix, br, fam, col), b = acBaseOf(r, ix, c, br, fam, col), m = p.m;
  /* YEAR-ON-YEAR GROWTH (Ravi, 1 Dec): the base is the pace of the month the Avg/day was sold in, so the growth to date is in it already; what is added is
   * the growth still to come — (1 + g)^(months ahead of that month / 12): one month on about 1/12 of it, a year on all of it. Per brand (GROWTH, setup.js). */
  const bd = new Date(new Date().getTime() - 15 * 864e5), ahead = Math.max(0, ((p.y != null ? p.y : bd.getFullYear()) * 12 + m) - (bd.getFullYear() * 12 + bd.getMonth()));
  const g = typeof GROWTH !== 'undefined' && GROWTH ? (Number(GROWTH[br === 'CPC' ? 'CPC' : 'SP']) || 0) : 0, gf = Math.pow(1 + g / 100, ahead / 12);
  return { q: Math.round(b.perDay * p.days * c.f[m] * gf), f: Math.round(c.f[m] * 100) / 100, art: Math.round(c.art[m] * 100) / 100, col: Math.round(c.col[m] * 100) / 100,
    perDay: Math.round(b.perDay * 100) / 100, how: b.how, fam: fam || 'no article family', colour: col || 'no colour', g, gf: Math.round(gf * 100) / 100, ahead };
}
/* the hover line of a calculated Proj cell */
function fcSeasonTip(r, f, p) {
  if (f.xl) return `${nf(f.auto)} = from the projection Excel: ${nf(f.xl.whole)} for the whole month${f.xl.q !== f.xl.whole ? `, ${nf(f.xl.q)} for the ${p.days} days left` : ''}`
    + `${typeof PROJ_XL_INFO !== 'undefined' && PROJ_XL_INFO ? ' (uploaded ' + String(PROJ_XL_INFO.when).slice(0, 10) + ')' : ''}. The app's own article × colour figure would be ${f.ac ? nf(f.ac.q) : '—'}. Flat would be ${nf(f.flat)}. `;
  if (f.ac) return `${nf(f.auto)} = ${f.ac.perDay} a day × ${p.days} days × ${f.ac.f.toFixed(2)} (article ${f.ac.fam} ×${f.ac.art.toFixed(2)} · colour ${f.ac.colour} ×${f.ac.col.toFixed(2)}, the year averaging ×1)${f.ac.g ? ` × growth ${f.ac.gf.toFixed(2)} (${f.ac.g}% a year, ${f.ac.ahead} month${f.ac.ahead === 1 ? '' : 's'} ahead)` : ''}. Base: ${f.ac.how}. Flat would be ${nf(f.flat)}. `;
  if (f.nl) return `${nf(f.auto)} = new launch: ${f.nl.how}, ${p.label.slice(0, 3)} last year${p.partial ? ' (for the ' + p.days + ' days left)' : ''}. Its own Avg/day gives ${nf(f.flat)}. `;
  const s = f.sea, ads = Math.round((isStopped(r) ? 0 : (r.avgSale || 0)) * 100) / 100;
  if (!s) return FC_SEASON ? `${nf(f.auto)} = ${ads} a day × ${p.days} days (no season: not enough sales history for ${p.label.slice(0, 3)} last year). ` : '';
  const pd = n => Math.round(n * 100) / 100;
  return `${nf(f.auto)} = ${ads} a day × ${p.days} days × season ${s.f.toFixed(2)}. Last year ${p.label.slice(0, 3)} sold ${nf(s.ly)} (${pd(s.ly / s.dimLy)} a day); `
    + `${s.base.win} sold ${pd(s.base.perDay)} a day → ${pd(s.raw)}${s.f !== Math.round(s.raw * 100) / 100 ? ' (kept to ' + FC_SEASON_MIN + '–' + FC_SEASON_MAX + ')' : ''}. Flat would be ${nf(f.flat)}. `;
}
function replForecast(r, plan) {
  // A Discontinued / Use-In-Mix SKU is not being sold on any more, so it gets NO forward projection —
  // the same rule replReq() and the "Stopped" Send pill already follow. Its stock simply sits, so On
  // Hand carries forward untouched and Excess = On Hand. Determined with isStopped() (not r.stopped)
  // so it is identical whether the caller passes a raw snapshot row or one applyStatus() has processed —
  // both share the FC_CACHE. A MANUAL projection still wins: an explicit number beats the rule.
  const ads = isStopped(r) ? 0 : (r.avgSale || 0);
  const rec = m => (m && r.rec ? (Number(r.rec[m]) || 0) : 0);
  const awdIdx = awdArrivalIdx(r, plan), awdQty = r.awdTransit || 0;
  const sBase = fcSeasonBase(r);
  let carry = 0;
  return plan.map((p, i) => {
    // Current month starts from what is actually in hand + what lands this month; later months start
    // from whatever survived the previous month.
    let inc = i === 0
      ? (r.warehouse || 0) + (r.inbReceiving || 0) + rec(p.recCol) + (r.awdAvail || 0)
      : rec(p.recCol);
    if (i === awdIdx) inc += awdQty;                 // AWD transit counts only in its arrival month
    const oh = Math.max(0, carry) + inc;             // a shortage does not carry a negative forward
    // A manual Proj wins over the calculated one — and because Excess and every later month are
    // carried from it, one override re-flows the whole rest of the forecast for that SKU.
    const ovr = FC_HAND ? projOvrOf(r.sku, p.key) : null;   // "hand-typed hidden" (25 Nov): the typed number is not used
    const ac = typeof FC_ARTCOL !== 'undefined' && FC_ARTCOL && !isStopped(r) ? acProj(r, p) : null;
    const sea = ads && !ac ? fcSeasonOf(r, p, i, sBase) : null, flat = Math.round(ads * p.days);
    /* RAVI'S PROJECTION EXCEL (1 Dec, replenishment/projection-excel.js): in the article × colour view a SKU-month with a number from the Excel takes it —
     * a whole-month number, pro rata in the running month like a typed one; the rest stays the app's own article × colour figure. */
    const xw = ac && typeof pxlOf === 'function' ? pxlOf(r.sku, p.key) : null;
    const xl = xw == null ? null : { whole: xw, q: p.partial && p.dim && p.days < p.dim ? Math.round(xw * p.days / p.dim) : xw };
    const own = ac ? (xl ? xl.q : ac.q) : (sea ? Math.round(ads * p.days * sea.f) : flat);
    /* A NEW SKU (replenishment/colour-trend.js nlAutoOf): what the same article + size + colour family sold in this month last
     * year, unless its own Avg/day already says more. The article × colour view has its own new-SKU rule. */
    const nl = !ac && FC_SEASON && typeof nlAutoOf === 'function' && !isStopped(r) ? nlAutoOf(r, p) : null;
    const auto = nl && nl.q > own ? nl.q : own;
    /* A typed Proj is a WHOLE-MONTH number. In the running month only the days still left are sold from here on, so it counts
     * pro rata (Ravi, 22 Nov: RPC72-2020's 316 for November stood against 9 days left, where the pace gives 94). */
    const man = ovr != null && isFinite(ovr), part = man && p.partial && p.dim && p.days < p.dim;
    const proj = man ? (part ? Math.round(ovr * p.days / p.dim) : ovr) : auto;
    const exc = oh - proj;
    carry = exc;
    return { oh, proj, exc, inc, auto, flat, sea, ac, xl, nl: nl && nl.q > own ? nl : null, manual: man, typed: man ? ovr : null, awd: i === awdIdx ? awdQty : 0 };
  });
}

/**
 * Where each month's shortfall is actually going to come from.
 *
 * The per-month Excess columns say HOW SHORT you are. They do not say whether that shortage is a
 * problem, because the answer usually already exists: units sitting in India, or a batch a factory
 * is halfway through. This walks the horizon once and settles each month's gap in the order the
 * money was already spent —
 *   1. India stock   (paid for, sitting there — nothing should be made while it exists)
 *   2. In production (committed; the money goes whether the units turn out to be needed or not)
 *   3. Fresh production (the only figure on the row that is still a DECISION)
 *
 * Both balances CARRY between months, which is exactly what the Excess columns cannot express:
 * stock left over in August is still there in September.
 */
let R_PMAP = {};                     // in-production units per SKU — rebuilt once per render
let SUPPLY_COLS = true;              // the toolbar toggle, read once per render
function supplyPlan(r) {
  const key = String(r.sku || '').trim().toUpperCase();
  const p = R_PMAP[key] || { qty: 0, ready: '' };
  const arrival = inProdArrivalMonth(p.ready);
  let india = indiaNum(key), prod = 0;
  const m = [];
  for (let i = 0; i < FC_PLAN.length; i++) {
    if (i === arrival) prod += p.qty;            // the batch can be sold from this month on
    const need = Math.max(0, -((r._fc[i] || {}).exc || 0));
    const fromIndia = Math.min(need, india); india -= fromIndia;
    let rem = need - fromIndia;
    const needProd = rem;                        // what PRODUCTION has to supply, after India stock
    const fromProd = Math.min(rem, prod); prod -= fromProd; rem -= fromProd;
    /* SHORT BECAUSE NOTHING IS BEING MADE, or short because what IS being made lands too late?
     *
     * These are different problems with different answers, and the column used to give the same one
     * to both: "produce this much". Telling somebody to open an order for 85 units while 2,483 of the
     * same SKU sit on a machine is how the same goods get paid for twice — and the real fix, chasing
     * that batch or flying part of it, never gets considered.
     *
     * So a shortfall that a batch STILL TO ARRIVE could cover is counted as LATE, not as new
     * production. Only what no existing batch can ever cover is a new order. */
    const comingLater = (arrival < 0 || arrival > i) ? p.qty : 0;
    const late = Math.min(rem, comingLater);
    rem -= late;
    /* Three different questions, kept apart:
     *   needProd  what this month needs OUT OF PRODUCTION at all (shortfall minus India stock)
     *   covered   how much of that a batch already on a machine will cover
     *   fresh     what is left, and therefore what somebody has to start making
     * India stock and existing batches are both RUNNING BALANCES down the months — whatever a month
     * does not use stays available to the next one, which is the carry-forward. */
    m.push({ india: fromIndia, needProd: needProd, prod: fromProd, late: late, fresh: rem });
  }
  return { m, indiaLeft: india, prodLeft: prod, prodQty: p.qty, ready: p.ready, arrival };
}

