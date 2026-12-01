/* ================= PROJECTION FROM RAVI'S EXCEL (Ravi, 1 Dec 2026: "replenishment app me jo projection mene excel me bheja h usko seasonal
 * man kar iske according app me sahi karlo") =================
 * The SKU-wise Amazon projection workbooks (RIDHI_… / CPC_Amazon_SKU_Projection_Dec26-Jun27.xlsx, sheet "SKU Projection": SKU, …, Dec-26 … Jun-27)
 * are uploaded here and kept in ONE document, repl/projexcel = { map: { "SKU|YYYY-MM": units }, when, by, files }. In the default Proj view
 * (article × colour, FC_ARTCOL) a SKU-month that has a number from the Excel takes it — a whole-month number, pro rata in the running month like a
 * typed Proj — and everything else stays the app's own article × colour figure (core/multi-select-filter.js replForecast). Hand-typed numbers stay
 * hidden in that view, as before. Uploading one brand's file replaces that file's SKUs only; the other brand's stay.
 * Who: anybody with "Edit projections" (ME.projEdit), the right every other projection change asks for. */
let PROJ_XL = {}, PROJ_XL_INFO = null;
const PXL_MON = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };
/** "Dec-26" / "Dec 2026" → "2026-12"; anything else ''. */
function pxlMonthKey(h) {
  const m = String(h || '').trim().match(/^([A-Za-z]{3})[\s\-']*(\d{2}|\d{4})$/);
  if (!m || !PXL_MON[m[1].charAt(0).toUpperCase() + m[1].slice(1, 3).toLowerCase()]) return '';
  const y = m[2].length === 2 ? '20' + m[2] : m[2];
  return y + '-' + PXL_MON[m[1].charAt(0).toUpperCase() + m[1].slice(1, 3).toLowerCase()];
}
/**
 * The SKU × month numbers of one workbook: the first sheet (of all of them) with a header row that starts "SKU" and has month columns
 * ("Dec-26" …) before any "Total" column. A row named "Total" and rows with no SKU are left out; blank cells are not numbers.
 * rows: [[cells]] per sheet; month columns before fromMonth (default: this month) are history and left out. Returns { map, sheet, skus, months } or { err }.
 */
function pxlParse(sheets, fromMonth) {
  for (const s of sheets) {
    const rows = s.rows || [];
    for (let hi = 0; hi < Math.min(rows.length, 15); hi++) {
      const h = rows[hi] || [];
      if (String(h[0] || '').trim().toUpperCase() !== 'SKU') continue;
      const cols = [];
      /* only this month on: the workbook also carries the months already sold (Sep-26 … Nov-26), which are history, not a projection */
      const from = (fromMonth || new Date().toISOString().slice(0, 7));
      for (let j = 1; j < h.length; j++) { if (/^total/i.test(String(h[j] || '').trim())) break; const k = pxlMonthKey(h[j]); if (k && k >= from) cols.push([j, k]); }
      if (!cols.length) continue;
      const map = {}, skus = new Set();
      rows.slice(hi + 1).forEach(r => {
        const sku = String((r && r[0]) || '').trim().toUpperCase();
        if (!sku || sku === 'TOTAL') return;
        cols.forEach(([j, k]) => { const v = String(r[j] == null ? '' : r[j]).trim(); if (v === '' || !isFinite(Number(v))) return; map[sku + '|' + k] = Math.max(0, Math.round(Number(v))); skus.add(sku); });
      });
      if (skus.size) return { map, sheet: s.name, skus: skus.size, months: cols.map(c => c[1]) };
    }
  }
  return { err: 'No sheet in it starts with a "SKU" column followed by month columns (Dec-26, Jan-27 …).' };
}
/** Every worksheet of a workbook as { name, rows }, names from the workbook (the reader of packing-list-labels.js, all sheets). */
async function pxlReadSheets(bytes) {
  const files = await pkUnzip(bytes, n => n === 'xl/sharedStrings.xml' || n === 'xl/workbook.xml' || n === 'xl/_rels/workbook.xml.rels' || /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  const sx = files['xl/sharedStrings.xml'] ? PK_TD.decode(files['xl/sharedStrings.xml']) : '';
  const shared = sx.split('<si>').slice(1).map(si => { let s = ''; for (const m of si.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)) s += m[1]; return pkUnesc(s); });
  const wb = files['xl/workbook.xml'] ? PK_TD.decode(files['xl/workbook.xml']) : '', rels = files['xl/_rels/workbook.xml.rels'] ? PK_TD.decode(files['xl/_rels/workbook.xml.rels']) : '';
  const target = {}; for (const m of rels.matchAll(/<Relationship[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) target[m[1]] = 'xl/' + m[2].replace(/^\/?xl\//, '');
  const order = []; for (const m of wb.matchAll(/<sheet[^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)) order.push({ name: pkUnesc(m[1]), file: target[m[2]] });
  const list = order.length ? order : Object.keys(files).filter(n => n.startsWith('xl/worksheets/')).sort().map(f => ({ name: f, file: f }));
  return list.filter(s => files[s.file]).map(s => {
    const xml = PK_TD.decode(files[s.file]), rows = [];
    for (const rm of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const cm of rm[1].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>|<c([^>]*)\/>/g)) {
        const attrs = cm[1] ?? cm[3] ?? '', body = cm[2] ?? '', ref = (attrs.match(/r="([A-Z]+)\d+"/) || [])[1], type = (attrs.match(/t="([^"]+)"/) || [])[1] || 'n';
        let v = '';
        if (type === 'inlineStr') { for (const t of body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)) v += t[1]; v = pkUnesc(v); }
        else { const vm = body.match(/<v>([\s\S]*?)<\/v>/); v = vm ? pkUnesc(vm[1]) : ''; if (type === 's') v = shared[Number(v)] ?? ''; }
        const at = ref ? pkColIx(ref) : cells.length; while (cells.length < at) cells.push(''); cells[at] = v;
      }
      rows.push(cells);
    }
    return { name: s.name, rows };
  });
}
/** Reads repl/projexcel (from loadProd, top-asin.js). Never throws: no document → no Excel numbers, the app's own stand. */
async function pxlLoad() {
  try {
    const s = await getDoc(doc(db, 'repl', 'projexcel'));
    if (!s.exists()) return;
    const d = s.data() || {};
    PROJ_XL = d.map || {};
    PROJ_XL_INFO = { when: String(d.when || ''), by: d.by || '', files: d.files || [], n: Object.keys(PROJ_XL).length };
  } catch (e) { console.warn('Projection Excel: could not be read, the app\'s own projection stands.', e); }
}
/** The Excel number of one SKU-month, or null. */
const pxlOf = (sku, monthKey) => { const v = PROJ_XL[String(sku || '').trim().toUpperCase() + '|' + monthKey]; return v == null || v === '' || !isFinite(Number(v)) ? null : Number(v); };

/** Upload: one or more workbooks; each replaces the SKUs it holds. */
async function pxlUpload(fileList) {
  const say = (t, bad) => (typeof rMsg === 'function' ? rMsg(t, bad) : alert(t));
  if (!ME.projEdit) return say('You do not have permission to change projections — ask an admin for “Edit projections”.', true);
  const got = [], errs = [];
  for (const f of Array.from(fileList || [])) {
    try { const p = pxlParse(await pxlReadSheets(new Uint8Array(await f.arrayBuffer()))); if (p.err) errs.push(f.name + ': ' + p.err); else got.push(Object.assign({ file: f.name }, p)); }
    catch (e) { errs.push(f.name + ': ' + (e.message || e)); }
  }
  if (!got.length) return say('Nothing read. ' + errs.join(' '), true);
  const skus = new Set(), next = {};
  got.forEach(g => Object.keys(g.map).forEach(k => skus.add(k.split('|')[0])));
  Object.entries(PROJ_XL).forEach(([k, v]) => { if (!skus.has(k.split('|')[0])) next[k] = v; });   // the other brand's numbers stay
  got.forEach(g => Object.assign(next, g.map));
  const months = [...new Set(got.flatMap(g => g.months))].sort();
  if (!confirm(got.map(g => `${g.file}: ${nf(g.skus)} SKUs, ${g.months[0]} … ${g.months[g.months.length - 1]} (sheet "${g.sheet}")`).join('\n')
    + `\n\nThese become the Proj of those SKUs in "article × colour" (the default view). ${nf(Object.keys(next).length)} SKU-months in all. Go ahead?`)) return say('Not uploaded.');
  const files = [...new Set((PROJ_XL_INFO && PROJ_XL_INFO.files || []).filter(x => !got.some(g => g.file === x)).concat(got.map(g => g.file)))];
  const body = { map: next, when: new Date().toISOString(), by: ME.email || '', files, months };
  try { await setDoc(doc(db, 'repl', 'projexcel'), body); }
  catch (e) { return say('Not saved: ' + (e.message || e), true); }
  PROJ_XL = next; PROJ_XL_INFO = { when: body.when, by: body.by, files, n: Object.keys(next).length };
  if (typeof FC_CACHE !== 'undefined') FC_CACHE = new Map();
  if (typeof renderRepl === 'function') renderRepl();
  say(`Projection Excel saved: ${got.map(g => nf(g.skus) + ' SKUs from ' + g.file).join(', ')}.` + (errs.length ? ' Not read: ' + errs.join(' ') : ''));
}
if (typeof document !== 'undefined' && document.getElementById && document.getElementById('rProjXl')) {
  document.getElementById('rProjXl').addEventListener('click', () => { const i = document.getElementById('rProjXlFile'); if (i) { i.value = ''; i.click(); } });
  document.getElementById('rProjXlFile').addEventListener('change', e => { pxlUpload(e.target.files); });
}
