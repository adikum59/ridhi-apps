/* ================= MINIMUM STOCK LEVEL — MSL (Ravi, 12 Dec 2026) =================
 * "yaha mujhe MSL (Minimum Stock Label) add krna h like ki is product ka minimum stock label itna rahega wo me khud fill karunga
 * but excel se kar saku": every SKU may carry the fewest units it should have at FBA. Ravi sets it himself — typed in the table,
 * or many at once from Excel (Download MSL Excel → fill the MSL column → Upload MSL Excel → check → Save). Agreed design: the
 * 12 Dec canvas "Replenishment — MSL + colour range gaps", board "MSL · column + Excel upload"; "ok deploy everything".
 *
 *   - Two columns after Fulfillable: MSL (a box for whoever may change projections, the number for everybody else, with
 *     "≈ N days of sale" under it) and "Fulfillable vs MSL" (red "N below MSL", green "OK · N above").
 *   - Buttons All · Below MSL · No MSL yet, counted over every SKU of the chosen brands (like the Runs-out buttons).
 *   - It only WARNS (the design's question 2, answered with the safer default): no Air / Sea / AWD Req and no forecast month
 *     changes because of an MSL.
 *   - Saved in repl/prodstatus.msl as { SKU: units }, the document the status overrides and Req. Qty live in (same rules).
 *     No MSL = absent or null. In the Excel an EMPTY cell leaves the SKU as it is and 0 removes its MSL.
 *   - Who may change it: whoever may change the monthly projections (ME.projEdit). The rules let any Replenishment user write
 *     the document; this screen is the gate, as it is for the status override. Everybody sees the numbers.
 * Tested by tests/msl-test.js. */
var MSL = {};                    // SKU (upper case) → units; filled from repl/prodstatus.msl by fetchProd (top-asin.js)
let R_MSL = '';                  // the MSL button that is on: '' all · 'below' · 'none'
const MSL_CHUNK = 400;           // SKUs per save when a whole sheet is uploaded
const mslKey = v => String(v == null ? '' : v).trim().toUpperCase();
const mslOf = r => { const n = Number(MSL[mslKey(r && r.sku)]); return n > 0 ? Math.round(n) : 0; };
/** Fulfillable − MSL; null when the SKU has no MSL. Below zero = under the minimum. */
const mslGap = r => { const m = mslOf(r); return m ? (Number(r && r.fulfillable) || 0) - m : null; };
const mslCan = () => !!(typeof ME !== 'undefined' && ME && ME.projEdit);
const mslLoaded = () => typeof PROD_LOADED === 'undefined' || !!PROD_LOADED;

/** What repl/prodstatus holds, as fetchProd read it. */
function mslTake(x) {
  const m = (x && x.msl) || {}, out = {};
  Object.keys(m).forEach(k => { const n = Number(m[k]); if (n > 0) out[mslKey(k)] = Math.round(n); });
  MSL = out;
}

/* ---------- the two columns (renderRepl puts them after Fulfillable) ---------- */
const mslDays = r => { const m = mslOf(r), avg = Number(r && r.avgSale) || 0; return m && avg > 0 ? `≈ ${nf(Math.round(m / avg))} days of sale` : ''; };
function mslCell(r) {
  if (!mslLoaded()) return '<span class="muted" title="Still reading the saved MSLs">…</span>';
  const m = mslOf(r), d = mslDays(r);
  const days = d ? `<div class="seatag" title="MSL ÷ Avg/day">${d}</div>` : '';
  if (!mslCan()) return (m ? nf(m) : '<span class="muted">—</span>') + days;
  return `<input class="mslin" type="text" inputmode="numeric" autocomplete="off" data-sku="${esc(r.sku)}" value="${m || ''}" placeholder="—"`
    + ` aria-label="MSL of ${esc(r.sku)}" title="Minimum stock of ${esc(r.sku)} at FBA, in units. Empty = no MSL. Enter or Tab saves and goes to the next SKU.">` + days;
}
function mslGapCell(r) {
  const g = mslGap(r);
  if (g == null) return '<span class="muted">—</span>';
  if (g < 0) return `<span class="msl-low">${nf(-g)} below MSL</span>`;
  return `<span class="msl-ok">${g ? `OK · ${nf(g)} above` : 'OK · at MSL'}</span>`;
}
function mslDefs() {
  return [
    { k: 'msl', t: 'MSL', num: 1, map: r => mslOf(r), cell: mslCell,
      tip: 'Minimum stock level: the fewest units this SKU should have at FBA, set by you. '
        + (mslCan() ? 'Type it in the box (empty = no MSL), or many at once with Download / Upload MSL Excel. ' : 'Set by whoever may change the projections. ')
        + 'It only warns: Air / Sea / AWD Req do not change with it.' },
    { k: 'mslGap', t: 'Fulfillable vs MSL', num: 1, noTotal: 1, map: r => { const g = mslGap(r); return g == null ? '' : g; }, cell: mslGapCell,
      /* a SKU without an MSL goes last, whichever way the column is sorted */
      sortv: r => { const g = mslGap(r); return g == null ? (R_SORT.dir < 0 ? -1e15 : 1e15) : g; },
      tip: 'Fulfillable minus MSL. Red: that many units below the minimum. Green: at or above it. —: no MSL set.' },
  ];
}

/* ---------- All · Below MSL · No MSL yet ---------- */
/** Counts the buttons over every SKU of the chosen brands, then applies the one that is on to `rows`. */
function mslSeg(rows) {
  const all = typeof R_ALL_ROWS !== 'undefined' && R_ALL_ROWS && R_ALL_ROWS.length ? R_ALL_ROWS : rows;
  let below = 0, none = 0;
  all.forEach(r => { const g = mslGap(r); if (g == null) none++; else if (g < 0) below++; });
  const seg = $('rMslSeg');
  if (seg) seg.querySelectorAll('[data-msl]').forEach(b => {
    const k = b.dataset.msl;
    b.textContent = k === 'below' ? `Below MSL · ${nf(below)}` : k === 'none' ? `No MSL yet · ${nf(none)}` : `All · ${nf(all.length)}`;
    b.classList.toggle('on', k === R_MSL);
  });
  if ($('rMslIn')) $('rMslIn').classList.toggle('hide', !mslCan());   // the upload is for whoever may change MSLs
  const set = all.length - none, note = $('rMslNote');
  if (note) note.textContent = !mslLoaded() ? '' : set ? `${nf(set)} SKU(s) have an MSL` : 'No MSL set yet';
  if (R_MSL === 'below') return rows.filter(r => { const g = mslGap(r); return g != null && g < 0; });
  if (R_MSL === 'none') return rows.filter(r => !mslOf(r));
  return rows;
}
$('rMslSeg').addEventListener('click', e => {
  const b = e.target.closest('[data-msl]'); if (!b) return;
  R_MSL = b.dataset.msl === R_MSL ? '' : b.dataset.msl;      // the button that is on turns it off, as the Runs-out ones do
  renderRepl();
});

/* ---------- typing one ---------- */
/** After a save: that row's cells, the buttons' counts and the MSL total — without redrawing the table, so Tab goes on to the
 *  next box. Whether the row still belongs in a "Below MSL" view is settled at the next redraw. */
function mslRowRedraw(inp) {
  const td = inp.closest('td'), tr = td && td.parentElement;
  const r = ((typeof R_RENDER !== 'undefined' && R_RENDER.rows) || []).find(x => mslKey(x.sku) === mslKey(inp.dataset.sku));
  if (!r || !tr) { renderRepl(); return; }
  const d = mslDays(r), tag = td.querySelector('.seatag');
  if (tag) { if (d) tag.textContent = d; else tag.remove(); }
  else if (d) td.insertAdjacentHTML('beforeend', `<div class="seatag" title="MSL ÷ Avg/day">${d}</div>`);
  const ix = R_RENDER.defs.findIndex(x => x.k === 'mslGap');
  if (ix >= 0 && tr.children[ix]) tr.children[ix].innerHTML = mslGapCell(r);
  mslSeg([]);
  const ti = R_RENDER.defs.filter(x => x.num && !x.noTotal).findIndex(x => x.k === 'msl');
  const tot = $('rTable').querySelector('thead tr.subtot');
  if (tot && ti >= 0 && tot.children[ti]) tot.children[ti].textContent = nf(R_RENDER.rows.reduce((s, x) => s + mslOf(x), 0));
}
let MSL_SEQ = 0;                 // typing fast down the column: only the newest save says "saved" (an error always shows)
async function mslSaveOne(inp) {
  const k = mslKey(inp.dataset.sku), was = Number(MSL[k]) || 0;
  if (!mslCan()) { renderRepl(); return; }
  const raw = String(inp.value).replace(/[,\s]/g, '');
  if (raw !== '' && !/^\d+$/.test(raw)) {
    rMsg(`"${inp.value}" is not a minimum stock — whole units only, or leave the box empty for no MSL.`, true);
    inp.value = was || ''; return;
  }
  const n = raw === '' ? 0 : Number(raw);
  if (n === was) { inp.value = was || ''; return; }
  if (n > 0) MSL[k] = n; else delete MSL[k];
  inp.value = n || '';
  mslRowRedraw(inp);
  const seq = ++MSL_SEQ;
  try {
    await fsSetDoc(doc(db, 'repl', 'prodstatus'), { msl: { [k]: n > 0 ? n : null } }, { merge: true });
    if (seq === MSL_SEQ) rMsg(n > 0 ? `MSL of ${k} saved: ${nf(n)}.` : `MSL of ${k} removed.`);
  } catch (err) {
    if (was) MSL[k] = was; else delete MSL[k];
    renderRepl();
    rMsg('Could not save the MSL: ' + (err.message || err), true);
  }
}
$('rTable').addEventListener('change', e => { const inp = e.target.closest('.mslin'); if (inp) mslSaveOne(inp); });
/** Enter / Tab / ↓ go to the next row's MSL box, Shift+Tab / ↑ to the one above (the status button sits between two boxes, so a
 *  plain Tab would stop there first). Leaving a box fires its change, which saves it. Escape puts the saved value back. */
function mslStep(inp, by) {
  const boxes = [...$('rTable').querySelectorAll('input.mslin')], i = boxes.indexOf(inp), next = boxes[i + by];
  if (!next) { inp.blur(); return; }
  next.focus(); next.select();
}
$('rTable').addEventListener('keydown', e => {
  const inp = e.target.closest('.mslin'); if (!inp) return;
  if (e.key === 'Escape') { inp.value = mslOf({ sku: inp.dataset.sku }) || ''; inp.blur(); return; }
  if (e.key === 'Enter' || e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) { e.preventDefault(); mslStep(inp, 1); }
  else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) { e.preventDefault(); mslStep(inp, -1); }
});

/* ---------- Excel: download what is on screen, upload it back ---------- */
const MSL_XL_HEAD = ['SKU', 'Brand', 'ASIN', 'Colour', 'Size', 'Sub-Category', 'Fulfillable', 'L90', 'Avg/day', 'MSL'];
function mslXlRows(rows) {
  return [MSL_XL_HEAD].concat(rows.map(r => [String(r.sku || ''), (typeof BRAND_NAME !== 'undefined' && BRAND_NAME[r.brand]) || r.brand || '',
    r.asin || '', r.color || '', r.size || '', r.subcat || '', Number(r.fulfillable) || 0, Number(r.last90) || 0,
    Math.round((Number(r.avgSale) || 0) * 100) / 100, mslOf(r) || '']));
}
$('rMslOut').onclick = () => {
  const rows = (typeof R_RENDER !== 'undefined' && R_RENDER.rows) || [];
  if (!rows.length) { rMsg('There is nothing on screen to download.', true); return; }
  const bytes = recipeXlsx(mslXlRows(rows), { name: 'MSL', freeze: 1, cols: {} });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = 'msl-' + ($('rBrand').value !== 'ALL' ? $('rBrand').value.toLowerCase() + '-' : '') + new Date().toISOString().slice(0, 10) + '.xlsx';
  a.click(); URL.revokeObjectURL(a.href);
  rMsg(`Downloaded ${nf(rows.length)} SKU(s) — the ones on screen. Fill the MSL column (an empty cell leaves a SKU as it is, 0 removes its MSL) and bring it back with Upload MSL Excel.`);
};
/** Every SKU the Replenishment snapshot knows, both brands, hidden ones too. */
function mslKnown() {
  const m = new Set();
  ['SP', 'CPC'].forEach(b => ((REPL[b] && REPL[b].rows) || []).forEach(r => { const k = mslKey(r && r.sku); if (k) m.add(k); }));
  return m;
}
/** An uploaded sheet (rows of cells) → what would change. { err } or { items, patch, n }. Nothing is saved here. */
function mslPlan(rows, known) {
  const norm = v => String(v == null ? '' : v).replace(/^﻿/, '').trim().toLowerCase();
  let h = -1, cs = -1, cm = -1;
  for (let i = 0; i < Math.min(rows.length, 15) && h < 0; i++) {
    const r = rows[i] || [];
    const s = r.findIndex(c => norm(c) === 'sku'), m = r.findIndex(c => /^(msl|min(imum)? stock( level)?)$/.test(norm(c)));
    if (s >= 0 && m >= 0) { h = i; cs = s; cm = m; }
  }
  if (h < 0) return { err: 'This file has no header row with a "SKU" column and an "MSL" column. Use Download MSL Excel for the layout.' };
  const items = [], seen = new Map();
  rows.slice(h + 1).forEach((r, i) => {
    const sku = mslKey(r[cs]), raw = String(r[cm] == null ? '' : r[cm]).replace(/[,\s]/g, '');
    if (!sku || raw === '') return;                   // an empty line, or an empty MSL: no change
    const it = { sku, line: r.r || h + 2 + i, raw, was: Number(MSL[sku]) || 0 }, n = Number(raw);
    if (!known.has(sku)) { it.kind = 'skip'; it.why = 'No such SKU in Replenishment'; }
    else if (!/^\d+(\.0+)?$/.test(raw) || !isFinite(n)) { it.kind = 'skip'; it.why = `"${raw}" is not a whole number of units`; }
    else { it.now = Math.round(n); it.kind = it.now === it.was || (!it.now && !it.was) ? 'same' : !it.now ? 'remove' : it.was ? 'change' : 'new'; }
    if (it.kind !== 'skip') {
      const prev = seen.get(sku);
      if (prev && prev.now === it.now) return;          // the same number twice: once is enough
      if (prev) {                                       // two different numbers for one SKU: neither is saved
        const why = `In the file twice with different MSLs (lines ${prev.line} and ${it.line})`;
        prev.kind = 'skip'; prev.why = why; it.kind = 'skip'; it.why = why;
      } else seen.set(sku, it);
    }
    items.push(it);
  });
  const patch = {};
  items.forEach(it => { if (it.kind === 'new' || it.kind === 'change') patch[it.sku] = it.now; else if (it.kind === 'remove') patch[it.sku] = null; });
  const n = { new: 0, change: 0, remove: 0, same: 0, skip: 0 };
  items.forEach(it => { n[it.kind]++; });
  return { items, patch, n };
}
const MSL_KIND = { skip: ['Skipped', 'var(--bad)', 0], new: ['New', '#166534', 1], change: ['Changed', '#1d4ed8', 2], remove: ['Removed', '#b45309', 3] };
function mslPlanHtml(plan) {
  const list = plan.items.filter(it => it.kind !== 'same').sort((a, b) => MSL_KIND[a.kind][2] - MSL_KIND[b.kind][2] || a.line - b.line);
  if (!list.length) return '<div class="muted" style="padding:8px 0">Nothing in this file would change an MSL.</div>';
  const CAP = 400;
  const rows = list.slice(0, CAP).map(it => `<tr><td class="num">${nf(it.line)}</td><th scope="row" style="text-align:left">${esc(it.sku)}</th>`
    + `<td style="color:${MSL_KIND[it.kind][1]};font-weight:600">${MSL_KIND[it.kind][0]}</td>`
    + `<td class="num">${it.was ? nf(it.was) : '—'}</td>`
    + `<td class="num">${it.kind === 'skip' ? esc(it.raw) : it.kind === 'remove' ? '0 (remove)' : nf(it.now)}</td>`
    + `<td>${it.why ? esc(it.why) : ''}</td></tr>`).join('');
  return '<div class="xlwrap" style="max-height:52vh;border:1px solid var(--line);border-radius:10px"><table class="xl"><thead><tr>'
    + '<th scope="col" class="num">Line</th><th scope="col">SKU</th><th scope="col">What</th><th scope="col" class="num">MSL now</th>'
    + '<th scope="col" class="num">In the file</th><th scope="col">Why skipped</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
    + (list.length > CAP ? `<div class="muted" style="margin-top:6px">…and ${nf(list.length - CAP)} more line(s), saved the same way.</div>` : '');
}
async function mslSavePlan(plan) {
  if (!mslCan()) return 'MSL needs the right to change the monthly projections — ask an admin.';
  const keys = Object.keys(plan.patch);
  let done = 0;
  try {
    for (let i = 0; i < keys.length; i += MSL_CHUNK) {
      const part = {}, ks = keys.slice(i, i + MSL_CHUNK);
      ks.forEach(k => { part[k] = plan.patch[k]; });
      await fsSetDoc(doc(db, 'repl', 'prodstatus'), { msl: part }, { merge: true });
      ks.forEach(k => { const v = plan.patch[k]; if (v > 0) MSL[k] = v; else delete MSL[k]; });
      done += ks.length;
    }
  } catch (e) {
    renderRepl();
    return `Saved ${nf(done)} of ${nf(keys.length)}, then the save failed: ${e.message || e}. Upload the same file again to finish.`;
  }
  renderRepl();
  rMsg(`Saved ${nf(keys.length)} MSL change(s) from the Excel.`);
  return '';
}
async function mslXlFile(file) {
  if (!file) return;
  let rows;
  try {
    rows = /\.xlsx$/i.test(file.name) ? await pkReadXlsx(new Uint8Array(await file.arrayBuffer()))
      : (t => parseCsv(t, /\t/.test(t.split('\n').slice(0, 12).join('\n')) ? '\t' : undefined))(await file.text());
  } catch (e) { rMsg('Could not read that file: ' + (e.message || e), true); return; }
  const plan = mslPlan(rows, mslKnown());
  if (plan.err) { rMsg(plan.err, true); return; }
  const N = plan.n, writes = N.new + N.change + N.remove;
  ptOpenDialog({
    title: 'Upload MSL — check before saving',
    subtitle: `${file.name} · ${nf(N.new)} new · ${nf(N.change)} changed · ${nf(N.remove)} removed · ${nf(N.same)} unchanged · ${nf(N.skip)} skipped`,
    wide: true,
    note: 'Empty MSL cells were left as they are, and 0 removes a SKU\'s MSL. Skipped lines are not saved: put them right in the file and upload it again.',
    html: mslPlanHtml(plan),
    saveLabel: writes ? `Save ${nf(writes)} MSL change(s)` : undefined,
    onSave: writes ? () => mslSavePlan(plan) : undefined,
  });
}
$('rMslIn').onclick = () => {
  if (!mslCan()) { rMsg('MSL needs the right to change the monthly projections — ask an admin.', true); return; }
  if (!mslLoaded()) { rMsg('Still reading the saved MSLs — try again in a moment.', true); return; }
  $('rMslFile').value = ''; $('rMslFile').click();
};
$('rMslFile').addEventListener('change', () => mslXlFile($('rMslFile').files[0]));
