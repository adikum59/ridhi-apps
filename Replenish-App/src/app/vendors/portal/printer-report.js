/* ================= PRINTER'S VIEW · PRINTER REPORT (Excel) =================
 * Ravi, 12 Dec 2026: a button on the Printer's portal for the office, not for the printer, that downloads one printer's open work in
 * the layout of his sheet: Printer Name on top, then S.no, Sales Order Number, SKU, Print Name, Buyer Channel, Fabric Quality, Mtr/Pcs,
 * Sales Order Date, Printer Open Order, VPO Number, Category Bucket.
 * What he chose (12 Dec):
 *   - only the printer picked in "See the portal as printer";
 *   - open lines only: not cancelled and still something to receive. Lines still waiting for our cloth are in, with no open date;
 *   - a printer line made for several sales orders is one row per sales order, its figures shared out by what each sales order asked
 *     for (the same rule Receive uses for a cloth line of several SKUs, 19 Nov);
 *   - Mtr/Pcs is two columns, Ordered and To receive, the same figures as the screen, with the unit beside them;
 *   - Printer Open Order = the day the printer marked the cloth for that sales order received (printer-cloth.js);
 *   - Category Bucket = the A/B/C/D of Replenishment → Revenue target, read from the snapshot every sign-in already has.
 * Errors: a download saves nothing. The order book and the cloth copies are read when the button is pressed; one that cannot be read
 * leaves its cells blank (a cloth line then shows its fabric SKU), says so on the sheet's second row, and writes a console line.
 * Nothing open to list is said in a toast. */

/** The button shows for the office looking at a printer (vprOn), on the tabs that list order lines. */
function prpSync() {
  const show = vprOn() && !!VP.code && !['rfd', 'dch', 'hist'].includes(VP.tab);
  if ($('vpPrintRep')) $('vpPrintRep').classList.toggle('hide', !show);
}

/** Read what the report needs, build it and hand the file over. The button is off while it works, so a double click makes one file. */
async function prpDownload() {
  const btn = $('vpPrintRep'), code = VP.code, name = VP.name || code;
  if (!code || (btn && btn.disabled)) return;
  if (btn) { btn.disabled = true; btn.textContent = 'Preparing…'; }
  try {
    const gaps = await prpReadSources(code);
    const rows = prpRows(VP.rows || [], prpLookups());
    if (!rows.length) { toast(`No open line for ${name}.`); return; }
    prpSave(`printer-report-${code}-${dToday()}`, prpSheet(name, rows, prpNote(rows, gaps)));
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Printer report (Excel)'; }
  }
}

/** The order book (sales order date and channel) and this printer's cloth copies (open date), read fresh. The names of the ones
 *  that could not be read come back; neither read throws. */
async function prpReadSources(code) {
  await Promise.all([ptNeed(['ob'], 'printer report'), pclLoad(code)]);
  const gaps = [];
  if (!PTG.ob) { gaps.push('the order book (sales order dates)'); console.warn(`Printer report ${code}: the order book could not be read; sales order dates left blank.`); }
  if (PCL.err) gaps.push('cloth received dates');   // pclLoad has already said why on the console
  return gaps;
}

/** What the rows are looked up in: the order book by its line key, the Revenue target category, the day the cloth came. */
function prpLookups() {
  const ob = new Map();
  (PTG.ob || []).forEach(r => { const k = flowKey(r.orderNo, r.sku); if (r && r.orderNo && !ob.has(k)) ob.set(k, r); });
  const repl = replRowMap();
  return { obOf: key => ob.get(key) || null, catOf: sku => String((repl[obUC(sku)] || {}).category || ''), clothDayOf: prpClothDay };
}

/* ---- the rows ---- */
/** Every open line of these orders, one row a sales order, oldest sales order first; S.no counts them. */
function prpRows(orders, look) {
  const rows = [];
  orders.forEach(o => {
    if (!o || o.test || o.status === 'Cancelled') return;
    voLines(o).forEach(l => { if (prpIsOpen(o, l)) rows.push(...prpLineRows(o, l, look)); });
  });
  rows.sort((a, b) => (a.soDate || '9999').localeCompare(b.soDate || '9999') || a.so.localeCompare(b.so) || a.sku.localeCompare(b.sku));
  return rows.map((r, i) => Object.assign(r, { no: i + 1 }));
}
/** Open: not cancelled, and the printer still owes some of it. */
const prpIsOpen = (o, l) => !!l && !l.cancelled && prpToReceive(o, l) > 0;
const prpToReceive = (o, l) => vpToReceive(vpOrdOf(o, l), vpRecvOf(l, o).qty);

/** One printer line as rows, one for each sales order it is for. */
function prpLineRows(o, l, look) {
  const run = o.orderType === 'running', unit = run ? 'm' : 'pcs';
  const sos = prpSalesOrders(o, l), weights = sos.map(s => s.qty);
  const ordered = prpShare(vpOrdOf(o, l), weights, !run), left = prpShare(prpToReceive(o, l), weights, !run);
  const base = { print: vpColour(l), fabric: vprFabricOf(o, l).cloth, unit, vpo: String(o.orderNo || o.id || '') };
  return sos.map((s, i) => {
    const hits = prpObRows(l, s.so, look), sku = prpSkuOf(l, hits);
    return Object.assign({}, base, {
      so: s.so, sku, channel: prpChannelOf(o, s, hits), soDate: hits.length ? ptIsoDate(hits[0].orderDate) : '',
      ordered: ordered[i], toReceive: left[i], openDay: look.clothDayOf(o, l, s.so), cat: prpCatOf(sku, look) });
  });
}
/** The sales orders a line is for (forOrders), with what each asked for. A Shopify line names its own order; an old line none. */
function prpSalesOrders(o, l) {
  const by = new Map();
  ((l && l.forOrders) || []).forEach(f => { const no = String((f && f.orderNo) || '').trim(); if (no) by.set(no, (by.get(no) || 0) + (+f.qty || 0)); });
  if (by.size) return [...by].map(([so, qty]) => ({ so, qty }));
  const own = vpIsShop(o) ? String(l.shopRef || l.shopOrderNo || '') : '';
  return [{ so: own, qty: 1, channel: own ? 'Shopify' : '' }];
}
/** The order book lines behind a printer line that belong to one sales order: its parts, matched by their line key. */
function prpObRows(l, so, look) {
  const want = obUC(so);
  return vprKeys(l).map(look.obOf).filter(r => r && (!want || obUC(r.orderNo) === want));
}
/** The product SKUs of the row; a cloth line for several SKUs names them all. Without the order book, the printer line's own SKU. */
function prpSkuOf(l, hits) {
  const skus = [...new Set(hits.map(r => obUC(r.sku)).filter(Boolean))];
  return skus.length ? skus.join(', ') : String((l && l.sku) || '');
}
/** Amazon, Shopify, B2B … from the sales order number, as the PPC report names it; the printer order's own channel when there is none. */
function prpChannelOf(o, s, hits) {
  if (s.channel) return s.channel;
  if (!s.so) return String(o.channel || '');
  return flowRepChannel({ orderNo: s.so, src: hits.length ? hits[0].src : '' });
}
/** A row of several SKUs takes the category they share; mixed ones are listed. */
function prpCatOf(sku, look) {
  return [...new Set(String(sku).split(', ').map(look.catOf).filter(Boolean))].join(', ');
}

/** The day the printer marked received the cloth for this sales order on this line (the first, if it came on several challans), in
 *  India time. '' while it has not come. */
function prpClothDay(o, l, so) {
  const want = obUC(so), days = pclForLine(o, l)
    .filter(({ c }) => c.received && c.received.at && (!want || (c.lines || []).some(x => obUC(x && x.orderNo) === want)))
    .map(({ c }) => prpIndiaDay(c.received.at)).filter(Boolean).sort();
  return days[0] || '';
}
/** A moment (world time) as the day it was in India. */
const prpIndiaDay = at => { const ms = Date.parse(at); return ms ? new Date(ms + 330 * 60000).toISOString().slice(0, 10) : ''; };

/**
 * Share a figure out by weights: pieces whole, metres to two decimals. What rounding leaves goes one step at a time to the
 * shares that lost the most, so the parts always add up to the figure. No weight at all: equal shares.
 */
function prpShare(total, weights, whole) {
  const w = weights.some(x => x > 0) ? weights.map(x => Math.max(0, +x || 0)) : weights.map(() => 1);
  const step = whole ? 1 : 0.01, sum = w.reduce((a, x) => a + x, 0), raw = w.map(x => total * x / sum / step);
  const out = raw.map(x => Math.floor(x + 1e-9));
  let rest = Math.round(total / step - out.reduce((a, x) => a + x, 0));
  raw.map((x, i) => ({ i, lost: x - out[i] })).sort((a, b) => b.lost - a.lost).forEach(({ i }) => { if (rest > 0) { out[i] += 1; rest -= 1; } });
  return out.map(x => Math.round(x * step * 100) / 100);
}

/* ---- the sheet ---- */
/* The columns of Ravi's sheet, in his order: [heading, value, kind, width]. Mtr/Pcs is Ordered and To receive with the unit beside them. */
const PRP_COLS = [
  ['S.no', r => r.no, 'int', 6], ['Sales Order Number', r => r.so, '', 22], ['SKU', r => r.sku, 'bold', 20], ['Print Name', r => r.print, '', 20],
  ['Buyer Channel', r => r.channel, '', 13], ['Fabric Quality', r => r.fabric, '', 15],
  ['Ordered (Mtr/Pcs)', r => r.ordered, 'qty', 12], ['To receive (Mtr/Pcs)', r => r.toReceive, 'qty', 12], ['Unit', r => r.unit, '', 7],
  ['Sales Order Date', r => r.soDate, 'date', 13], ['Printer Open Order', r => r.openDay, 'date', 13], ['VPO Number', r => r.vpo, '', 18],
  ['Category Bucket', r => r.cat, '', 11]];
/** The second row: how many lines, when, and which columns could not be filled. */
function prpNote(rows, gaps) {
  return `Open lines: ${rows.length} · downloaded ${dToday()}` + (gaps.length ? ` · could not read ${gaps.join(' and ')} — those cells are blank` : '');
}
/** The workbook's one sheet: row 1 the printer, row 2 the note, row 3 the headings with the filter, then a row a sales order. */
function prpSheet(printer, rows, note) {
  const last = soColName(PRP_COLS.length - 1), head = { b: 1, fill: 'DDEBF7', bb: 1, wrap: 1, v: 'bottom' };
  const cell = (c, r) => {
    const v = c[1](r);
    if (c[2] === 'date') return { v: v ? flowRepSerial(v) : '', st: { fmt: 165, h: 'left' } };
    if (c[2] === 'qty') return { v: +v || 0, st: { fmt: r.unit === 'm' ? 4 : 3 } };
    if (c[2] === 'int') return { v: +v || 0, st: { fmt: 1, h: 'left' } };
    return { v: v == null ? '' : v, st: c[2] === 'bold' ? { b: 1 } : {} };
  };
  return { name: 'Printer report', freeze: { x: 0, y: 3 }, widths: PRP_COLS.map(c => c[3]), heights: { 1: 22, 3: 30 },
    merges: [`A1:${last}1`, `A2:${last}2`], filter: `A3:${last}${rows.length + 3}`,
    rows: [[{ v: `Printer Name: ${printer}`, st: { b: 1, fill: 'F1EFE8' } }], [{ v: note, st: { color: '444441' } }],
      PRP_COLS.map(c => ({ v: c[0], st: Object.assign({ h: ['qty', 'int'].includes(c[2]) ? 'right' : 'left' }, head) }))]
      .concat(rows.map(r => PRP_COLS.map(c => cell(c, r)))) };
}
/** Hand the workbook over as a download. */
function prpSave(name, sheet) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([flowRepXlsx([sheet])], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = name.replace(/[^A-Za-z0-9._-]+/g, '-') + '.xlsx';
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

if ($('vpPrintRep')) $('vpPrintRep').onclick = prpDownload;
