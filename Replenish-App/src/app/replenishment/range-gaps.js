/* ================= RANGE GAPS — colour × shape (Ravi, 12 Dec 2026) =================
 * "mujhe 1 aisa option or chahiye man lo koi color h jisme rectangle tablecloth achcha chal rha h but usme round nahi h to wo data
 * dekh kar me action le saku": the colours that sell well in one shape (or style) of a product group and have no SKU in another.
 * Agreed design: the 12 Dec canvas, boards "Range gaps · A · colour × shape grid" and "B · list to act on" — both, in one window
 * that the Range gaps button on Replenishment opens; "ok deploy everything".
 *
 *   Sales     = L90 units (and L90 $) from the Replenishment snapshot, per brand + colour + sub-category (the master's subtype).
 *   A gap     = no SKU of that colour in that shape in the snapshot, while another shape of the same colour sold at least `min` pcs.
 *   Not made  = the Master Database has no SKU of that brand, colour and shape either. "In master, not on Amazon" = it has one.
 *   Plan it / Not now are kept in repl/prodstatus.gapPlan { key: { st: 'plan'|'no', brand, colour, sub, note, by, at } } so the
 *   open list shrinks as things are decided. Planning makes no SKU and no order: it says somebody is on it, with the sizes that
 *   sell best in that shape as a starting point. Who may decide: whoever may change MSLs and projections (ME.projEdit).
 * Tested by tests/msl-test.js. */
var GAP_PLAN = {};               // filled from repl/prodstatus.gapPlan by fetchProd (top-asin.js)
const RG = { group: 'tc', brand: 'ALL', min: 20, onlyGap: false, tab: 'grid', ltab: 'open', miss: '', planning: '', mset: null, msrc: null, mwait: false, last: null };
const RG_CAP = 150;              // colours drawn in the grid
/* The product groups and their shapes / styles: [the master's subtype, the column's name]. */
const RG_GROUPS = [
  { key: 'tc', name: 'Tablecloths & runners', cols: [['Rectangular Tablecloth', 'Rectangular'], ['Round Tablecloth', 'Round'], ['Square Tablecloth', 'Square'], ['Table Runner', 'Runner']] },
  { key: 'rtc', name: 'Ruffle tablecloths', cols: [['Ruffle Rectangular Tablecloth', 'Rectangular'], ['Ruffle Round Tablecloth', 'Round'], ['Ruffle Square Tablecloth', 'Square']] },
  { key: 'pm', name: 'Embroidery placemats', cols: [['Rectangle Embroidery Placemat', 'Rectangle'], ['Round Embroidery Placemat', 'Round'], ['Square Embroidery Placemat', 'Square']] },
  { key: 'pc', name: 'Pillow covers', cols: [['Ruffle Pillow Cover', 'Ruffle'], ['Piping Pillow Cover', 'Piping'], ['Piping Flap Pillow Cover', 'Piping flap'], ['Scallop Pillow Cover', 'Scallop']] },
  { key: 'np', name: 'Napkins', cols: [['Embroidery Napkin', 'Embroidery'], ['Border Napkin', 'Border'], ['Plain Napkin', 'Plain']] },
  { key: 'qt', name: 'Quilts', cols: [['Twin Quilt', 'Twin'], ['Queen Quilt', 'Queen'], ['King Quilt', 'King']] },
  { key: 'ct', name: 'Curtains', cols: [['Window Curtains', 'Window'], ['French Door Curtains', 'French door'], ['Café & Kitchen Curtains', 'Café & kitchen'],
    ['Window Valances', 'Valance'], ['Sink & Cabinet Curtains', 'Sink & cabinet'], ['Room Divider Curtains', 'Room divider'], ['Shower Curtains', 'Shower']] },
];
const rgNorm = s => String(s == null ? '' : s).trim().replace(/\s+/g, ' ').toLowerCase();
/** A decision's key: brand | colour | subtype, with the characters a saved field name cannot carry made safe. */
const rgKey = (brand, cn, sub) => [brand, cn, rgNorm(sub)].map(x => String(x).replace(/[^a-z0-9 &|_-]/gi, '_')).join('|');
const rgBrandName = b => (typeof BRAND_NAME !== 'undefined' && BRAND_NAME[b]) || b;
const rgWho = e => String(e || '').split('@')[0];

/** What repl/prodstatus holds, as fetchProd read it. */
function rgTake(x) {
  const m = (x && x.gapPlan) || {}, out = {};
  Object.keys(m).forEach(k => { const v = m[k]; if (v && (v.st === 'plan' || v.st === 'no')) out[k] = v; });
  GAP_PLAN = out;
}

/** Brand of a master row: CPC, Ridhi (= SP); blank → by the SKU. */
function rgMasterBrand(m) {
  const b = rgNorm(m && m.brand);
  if (b === 'cpc') return 'CPC';
  if (b === 'ridhi') return 'SP';
  if (!b) return /^CPC/i.test(String(m && m.sku || '')) ? 'CPC' : 'SP';
  return '';
}
/** brand|colour|subtype of every real (not custom) SKU in the Master Database; null while it is not loaded. */
function rgMasterSet() {
  const src = typeof replMaster === 'function' ? replMaster() : null;
  if (!src || !src.length) return null;
  if (RG.mset && RG.msrc === src) return RG.mset;
  const s = new Set();
  src.forEach(m => {
    if (!m || !m.sku || /^(yes|true|1)$/i.test(String(m.isCustom == null ? '' : m.isCustom).trim()) || /-CUST-/i.test(m.sku)) return;
    const b = rgMasterBrand(m); if (!b) return;
    s.add(b + '|' + rgNorm(m.color) + '|' + rgNorm(m.subtype));
  });
  RG.mset = s; RG.msrc = src;
  return s;
}

/** Every snapshot row of the chosen brand(s) the main table would count (hidden and non-US SKUs left out), as fn(row, brand). */
function rgEach(brand, fn) {
  ['SP', 'CPC'].filter(b => brand === 'ALL' || b === brand).forEach(b => ((REPL[b] && REPL[b].rows) || []).forEach(r => {
    if (!r || !r.sku) return;
    if (typeof skuOutOfScope === 'function' && skuOutOfScope(r)) return;
    fn(r, b);
  }));
}

/** The grid and the gaps for one group: { group, colours, gaps, colTotals, sizes, master }. */
function rgBuild(group, brand, min, rowsOf) {
  const each = rowsOf || rgEach;
  const colIx = new Map(group.cols.map((c, i) => [rgNorm(c[0]), i]));
  const by = new Map(), colTotals = group.cols.map(() => 0), sizes = new Map();
  each(brand, (r, b) => {
    const ci = colIx.get(rgNorm(r.subcat)); if (ci == null) return;
    const cn = rgNorm(r.color); if (!cn) return;
    const u = Number(r.last90) || 0, a = Number(r.l90amt) || 0;
    let x = by.get(b + '|' + cn);
    if (!x) by.set(b + '|' + cn, x = { brand: b, cn, colour: String(r.color).trim(), cells: group.cols.map(() => ({ units: 0, amt: 0, skus: 0 })), units: 0, amt: 0, gaps: [] });
    const c = x.cells[ci];
    c.units += u; c.amt += a; c.skus++; x.units += u; x.amt += a; colTotals[ci] += u;
    /* the sizes that sell in this shape, per brand — the starting point offered when a gap is planned */
    const sk = b + '|' + ci, sz = String(r.size || '').trim() || '(no size)';
    if (!sizes.has(sk)) sizes.set(sk, new Map());
    const m = sizes.get(sk), y = m.get(sz) || { size: sz, units: 0, skus: 0 };
    y.units += u; y.skus++; m.set(sz, y);
  });
  const master = rgMasterSet();
  const gaps = [];
  const colours = [...by.values()].sort((p, q) => q.units - p.units || q.amt - p.amt || p.colour.localeCompare(q.colour));
  colours.forEach(x => {
    x.best = Math.max(0, ...x.cells.map(c => c.units));
    x.cells.forEach((c, ci) => {
      if (c.skus) return;
      const other = Math.max(0, ...x.cells.map((o, oi) => (oi === ci ? 0 : o.units)));
      if (other < min) return;
      const sub = group.cols[ci][0];
      const state = !master ? 'unknown' : master.has(x.brand + '|' + x.cn + '|' + rgNorm(sub)) ? 'nolist' : 'none';
      const g = { key: rgKey(x.brand, x.cn, sub), brand: x.brand, colour: x.colour, cn: x.cn, ci, sub, label: group.cols[ci][1], state,
        units: x.units, amt: x.amt,
        sells: x.cells.map((o, oi) => ({ label: group.cols[oi][1], units: o.units, skus: o.skus })).filter(o => o.skus).sort((p, q) => q.units - p.units) };
      c.gap = g; x.gaps.push(g); gaps.push(g);
    });
  });
  const sizeList = (b, ci) => [...((sizes.get(b + '|' + ci)) || new Map()).values()].sort((p, q) => q.units - p.units || q.skus - p.skus).slice(0, 6);
  return { group, colours, gaps, colTotals, sizeList, master: !!master };
}

/* ---------- the window ---------- */
const RG_STATE = { none: ['Not made', 'No SKU of this colour and shape in the Master Database'],
  nolist: ['Not on Amazon', 'A SKU exists in the Master Database, but it is not in the Replenishment snapshot (not listed / no FBA stock)'],
  unknown: ['No SKU', 'The Master Database is still loading, so made-or-not cannot be told yet'] };
const rgSay = (t, bad) => { if (typeof ptDlgMsg === 'function') ptDlgMsg(t, bad); };
const rgDecision = g => GAP_PLAN[g.key] || null;
function rgCellHtml(c, max) {
  if (c.skus) {
    const a = max > 0 ? Math.round((0.06 + 0.42 * c.units / max) * 100) / 100 : 0.06;
    return `<td class="num rg-has" style="background:rgba(22,163,74,${a})">${nf(c.units)}<small>${nf(c.skus)} SKU${c.skus === 1 ? '' : 's'}</small></td>`;
  }
  if (!c.gap) return '<td class="num"><span class="muted">—</span></td>';
  const d = rgDecision(c.gap), st = RG_STATE[c.gap.state];
  const tag = d ? `<small>${d.st === 'plan' ? 'Planned' : 'Not now'}</small>` : '';
  return `<td class="rg-gap${d ? ' rg-done' : ''}" title="${esc(st[1])}"><b>${esc(st[0])}</b>${tag}`
    + (d ? '' : `<button type="button" class="ghost" data-rgplan="${esc(c.gap.key)}">Plan</button>`) + '</td>';
}
function rgGridHtml(B) {
  const shown = B.colours.filter(x => x.best >= RG.min && (!RG.onlyGap || x.gaps.length));
  const max = Math.max(0, ...shown.flatMap(x => x.cells.map(c => c.units)));
  const head = '<tr><th scope="col" style="width:22%">Colour</th>' + B.group.cols.map((c, i) => `<th scope="col" class="num">${esc(c[1])}`
    + `<small>${nf(B.colTotals[i])} pcs</small></th>`).join('') + '<th scope="col" class="num">All shapes</th></tr>';
  const body = shown.slice(0, RG_CAP).map(x => `<tr><th scope="row">${esc(x.colour)}<small>${esc(rgBrandName(x.brand))}</small></th>`
    + x.cells.map(c => rgCellHtml(c, max)).join('') + `<td class="num"><b>${nf(x.units)}</b><small>$${nf(Math.round(x.amt))}</small></td></tr>`).join('');
  return `<div class="muted rg-sum">${nf(shown.length)} colour(s) sell at least ${nf(RG.min)} pcs in one shape · ${nf(shown.filter(x => x.gaps.length).length)} have a gap.`
    + ' Figures = pieces sold in the last 90 days (L90). Amber = no SKU in that shape while another shape sells.</div>'
    + (shown.length ? `<div class="xlwrap rg-wrap"><table class="xl rg-t"><thead>${head}</thead><tbody>${body}</tbody></table></div>`
      + (shown.length > RG_CAP ? `<div class="muted" style="margin-top:6px">The first ${RG_CAP} colours are drawn — raise the pcs above to narrow it.</div>` : '')
      : '<div class="muted" style="padding:10px 0">No colour sells that much in this group.</div>');
}
function rgFormHtml(B, g) {
  const sz = B.sizeList(g.brand, g.ci);
  return `<tr class="rg-form"><td colspan="5"><div style="font-weight:700;margin-bottom:4px">Plan ${esc(rgBrandName(g.brand))} · ${esc(g.colour)} · ${esc(g.sub)}</div>`
    + `<div class="muted" style="margin-bottom:6px">Sizes that sell best in ${esc(g.sub)} (${esc(rgBrandName(g.brand))}, last 90 days): `
    + (sz.length ? sz.map(s => `<b>${esc(s.size)}</b> ${nf(s.units)} pcs (${nf(s.skus)} SKU${s.skus === 1 ? '' : 's'})`).join(' · ') : 'none sold yet') + '</div>'
    + `<textarea id="rgNote" maxlength="300" placeholder="Note (optional): sizes to make, who is on it…" aria-label="Note"></textarea>`
    + `<div style="display:flex;gap:8px;align-items:center;margin-top:6px"><button type="button" data-rgsave="${esc(g.key)}">Save as planned</button>`
    + '<button type="button" class="ghost" data-rgcancel="1">Cancel</button>'
    + '<span class="muted" style="font-size:12px">Planning makes no SKU and no order — it marks that somebody is on it.</span></div></td></tr>';
}
function rgListHtml(B) {
  const pick = B.gaps.filter(g => RG.miss === '' || String(g.ci) === RG.miss);
  const part = { open: pick.filter(g => !rgDecision(g)), plan: pick.filter(g => (rgDecision(g) || {}).st === 'plan'), no: pick.filter(g => (rgDecision(g) || {}).st === 'no') };
  const tabs = [['open', 'Open'], ['plan', 'Planned'], ['no', 'Not now']].map(([k, t]) =>
    `<button type="button" class="segbtn${RG.ltab === k ? ' on' : ''}" data-rgltab="${k}">${t} · ${nf(part[k].length)}</button>`).join('');
  const can = typeof mslCan === 'function' && mslCan();
  const rows = part[RG.ltab].map(g => {
    const d = rgDecision(g), st = RG_STATE[g.state];
    const sells = g.sells.map(o => `${esc(o.label)} <b>${nf(o.units)}</b> pcs (${nf(o.skus)} SKU${o.skus === 1 ? '' : 's'})`).join(' · ');
    const act = !can ? '' : d ? `<button type="button" class="ghost" data-rgopen="${esc(g.key)}">Back to open</button>`
      : `<button type="button" data-rgplan="${esc(g.key)}">Plan it</button> <button type="button" class="ghost" data-rgno="${esc(g.key)}">Not now</button>`;
    const said = d ? `<small>${d.st === 'plan' ? 'Planned' : 'Not now'} by ${esc(rgWho(d.by))}${d.at ? ' · ' + esc(String(d.at).slice(0, 10)) : ''}${d.note ? ' — ' + esc(d.note) : ''}</small>` : '';
    return `<tr><th scope="row">${esc(g.colour)}<small>${esc(rgBrandName(g.brand))}</small></th>`
      + `<td><b>No ${esc(g.sub)}</b><small title="${esc(st[1])}">${esc(st[0])}</small>${said}</td><td>${sells}</td>`
      + `<td class="num">$${nf(Math.round(g.amt))}<small>${nf(g.units)} pcs</small></td><td class="rg-acts">${act}</td></tr>`
      + (RG.planning === g.key && !d ? rgFormHtml(B, g) : '');
  }).join('');
  const missOpts = '<option value="">Missing: any shape</option>' + B.group.cols.map((c, i) => `<option value="${i}"${RG.miss === String(i) ? ' selected' : ''}>Missing: ${esc(c[1])}</option>`).join('');
  return `<div class="rg-bar"><div class="seg">${tabs}</div><select id="rgMiss" aria-label="Missing shape" style="width:auto">${missOpts}</select>`
    + '<span class="muted" style="font-size:12px">Biggest sellers first. Sales = the colour\'s L90 in this group.</span></div>'
    + (rows ? '<div class="xlwrap rg-wrap"><table class="xl rg-t"><thead><tr><th scope="col" style="width:18%">Colour</th><th scope="col" style="width:20%">Missing</th>'
      + '<th scope="col">Sells in</th><th scope="col" class="num" style="width:11%">L90 $</th><th scope="col" style="width:16%"></th></tr></thead><tbody>'
      + rows + '</tbody></table></div>'
      : `<div class="muted" style="padding:10px 0">${RG.ltab === 'open' ? 'No open gaps here.' : 'Nothing here yet.'}</div>`);
}
function rgDraw() {
  const box = $('rgOut'); if (!box) return;
  const group = RG_GROUPS.find(g => g.key === RG.group) || RG_GROUPS[0];
  const B = rgBuild(group, RG.brand, RG.min);
  RG.last = B;
  const open = B.gaps.filter(g => !rgDecision(g)).length;
  const tabs = $('rgTabs');
  if (tabs) tabs.innerHTML = `<button type="button" class="segbtn${RG.tab === 'grid' ? ' on' : ''}" data-rgtab="grid">Colour × shape</button>`
    + `<button type="button" class="segbtn${RG.tab === 'list' ? ' on' : ''}" data-rgtab="list">Gaps to act on · ${nf(open)}</button>`;
  const og = $('rgOnlyGapWrap'); if (og) og.classList.toggle('hide', RG.tab !== 'grid');
  box.innerHTML = (B.master ? '' : '<div class="muted" style="margin-bottom:6px">The Master Database is still loading — "Not made" and "Not on Amazon" cannot be told apart yet.</div>')
    + (RG.tab === 'grid' ? rgGridHtml(B) : rgListHtml(B));
  /* The master still loading: ask for it once, and redraw when it is there (replMasterLoad answers at once while another read of
   * it is under way, so its own answer cannot be what triggers the redraw). */
  if (!B.master && !RG.mwait) {
    RG.mwait = true;
    if (typeof replMasterLoad === 'function') { try { Promise.resolve(replMasterLoad()).catch(() => {}); } catch (e) { /* read on its own later */ } }
    let n = 0;
    const t = setInterval(() => {
      n++;
      const ready = !!rgMasterSet();
      if (ready || n > 40) { clearInterval(t); RG.mwait = false; if (ready && $('rgOut')) rgDraw(); }
    }, 1500);
  }
}
async function rgDecide(key, st, note) {
  if (!(typeof mslCan === 'function' && mslCan())) { rgSay('Deciding a gap needs the right to change the monthly projections — ask an admin.', true); return; }
  const find = B => ((B && B.gaps) || []).find(x => x.key === key);
  const g = find(RG.last) || find(rgBuild(RG_GROUPS.find(x => x.key === RG.group) || RG_GROUPS[0], RG.brand, RG.min));
  const was = GAP_PLAN[key];
  const val = st ? { st, brand: g ? g.brand : '', colour: g ? g.colour : '', sub: g ? g.sub : '', note: String(note || '').trim().slice(0, 300),
    by: (typeof ME !== 'undefined' && ME.email) || '', at: new Date().toISOString() } : null;
  if (val) GAP_PLAN[key] = val; else delete GAP_PLAN[key];
  RG.planning = '';
  rgDraw();
  try {
    await fsSetDoc(doc(db, 'repl', 'prodstatus'), { gapPlan: { [key]: val } }, { merge: true });
    rgSay(!val ? 'Moved back to the open list.' : st === 'plan' ? 'Saved as planned.' : 'Saved as not now.');
  } catch (e) {
    if (was) GAP_PLAN[key] = was; else delete GAP_PLAN[key];
    rgDraw();
    rgSay('Not saved: ' + (e.message || e), true);
  }
}
function rgOpen() {
  if (!REPL.SP && !REPL.CPC) { rMsg('The Replenishment snapshot is not loaded yet.', true); return; }
  if (!RG_GROUPS.some(g => g.key === RG.group)) RG.group = RG_GROUPS[0].key;
  if ($('rBrand') && ['SP', 'CPC'].includes($('rBrand').value)) RG.brand = $('rBrand').value;
  RG.planning = '';
  const groups = RG_GROUPS.map(g => `<option value="${g.key}"${g.key === RG.group ? ' selected' : ''}>${esc(g.name)}</option>`).join('');
  const brands = [['ALL', 'Both brands'], ['SP', rgBrandName('SP')], ['CPC', rgBrandName('CPC')]].map(([v, t]) => `<option value="${v}"${v === RG.brand ? ' selected' : ''}>${esc(t)}</option>`).join('');
  ptOpenDialog({
    title: 'Range gaps — colour × shape',
    subtitle: 'Colours that sell well in one shape but have no SKU in another',
    wide: true,
    html: '<div id="rgBox"><div class="rg-bar">'
      + `<select id="rgGroup" aria-label="Product group" style="width:auto">${groups}</select>`
      + `<select id="rgBrand" aria-label="Brand" style="width:auto">${brands}</select>`
      + `<label class="rg-min">A gap when another shape sold at least <input id="rgMin" type="number" min="1" step="1" value="${RG.min}" aria-label="Least pieces sold"> pcs in 90 days</label>`
      + `<label id="rgOnlyGapWrap"><input type="checkbox" id="rgOnlyGap"${RG.onlyGap ? ' checked' : ''}> Only colours with a gap</label>`
      + '</div><div class="seg" id="rgTabs" style="margin-bottom:10px"></div><div id="rgOut"></div></div>',
  });
  const box = $('rgBox');
  box.addEventListener('change', e => {
    const t = e.target;
    if (t.id === 'rgGroup') { RG.group = t.value; RG.miss = ''; RG.planning = ''; }
    else if (t.id === 'rgBrand') { RG.brand = t.value; RG.planning = ''; }
    else if (t.id === 'rgMin') { const n = Math.round(Number(t.value)); RG.min = n >= 1 ? n : 20; t.value = RG.min; }
    else if (t.id === 'rgOnlyGap') RG.onlyGap = t.checked;
    else if (t.id === 'rgMiss') RG.miss = t.value;
    else return;
    rgSay('');
    rgDraw();
  });
  box.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const ds = b.dataset;
    if (ds.rgtab) { RG.tab = ds.rgtab; RG.planning = ''; rgDraw(); return; }
    if (ds.rgltab) { RG.ltab = ds.rgltab; RG.planning = ''; rgDraw(); return; }
    if (ds.rgplan) {
      if (!(typeof mslCan === 'function' && mslCan())) { rgSay('Deciding a gap needs the right to change the monthly projections — ask an admin.', true); return; }
      RG.tab = 'list'; RG.ltab = 'open'; RG.planning = ds.rgplan;
      const g = ((RG.last && RG.last.gaps) || []).find(x => x.key === ds.rgplan);
      if (g && RG.miss !== '' && String(g.ci) !== RG.miss) RG.miss = '';
      rgDraw();
      const f = $('rgNote'); if (f) { f.scrollIntoView({ block: 'center' }); f.focus(); }
      return;
    }
    if (ds.rgcancel) { RG.planning = ''; rgDraw(); return; }
    if (ds.rgsave) { rgDecide(ds.rgsave, 'plan', ($('rgNote') || {}).value || ''); return; }
    if (ds.rgno) { rgDecide(ds.rgno, 'no', ''); return; }
    if (ds.rgopen) { rgDecide(ds.rgopen, '', ''); }
  });
  rgDraw();
}
$('rGaps').onclick = () => rgOpen();
