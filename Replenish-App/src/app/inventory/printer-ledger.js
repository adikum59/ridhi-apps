/* ==== PRINTER LEDGER SCREEN ==== */
/* PRINTER LEDGER SCREEN: Store -> Materials -> Printer Ledger, the page that shows what cloth and cut pieces stand with each
 * printer (Ravi, 3 Dec). One job: show the balances printer-ledger-core.js works out, and let the people who hold the right add an
 * entry, return cloth to the store, correct a count or void a wrong entry. The rules, the numbers and the saving live in the core
 * file; the opening-list reading in printer-ledger-import.js. This file only asks them.
 *
 * Switch and rights
 *   - Switch config/flags.printerLedger, ON by default (Ravi asked on 3 Dec to have it open for good). The way back is
 *     config/flags.printerLedger = false, or localStorage printerLedger = '0' on one device ('1' forces it on there). core/auth.js reads
 *     the flag once at sign-in (plgSaveFlag) and it applies from the NEXT page load; a missing flag means on, and a failed read leaves
 *     the last known answer alone. OFF = no menu link, nothing drawn in the pane, no reads. Nothing here runs while the page file loads.
 *     The other three Printer Ledger switches (card, orders, lines) stay OFF by default.
 *   - Three rights, ERP side: pled (see it, Excel), pledadd (add an entry), pledfix (return, correct, void). Admin always holds all
 *     three. Setting cloth aside is done by the Send to printers window, with the rights it already needs; this page has no button for it.
 *   - What the rules do and do not lock (said plainly, 4 Dec review): the Firebase rules let a staff sign-in READ pt_printerLedger only
 *     with one of the three rights (pled, pledadd, pledfix), but WRITES stay on the catch-all `$other` (any staff sign-in). So pledadd and
 *     pledfix are kept by THIS PAGE alone: the buttons are hidden and each action refuses in words when the right is missing, which stops
 *     a stale page and an honest user, not somebody calling the database directly. Locking writes needs rule lines in Pricing-App
 *     (docs/printer-ledger/RULES-FOR-RAVI.md says what); nothing there has been edited.
 *
 * Errors, one strategy
 *   - SAVES (add, return, correct, void, the opening list) fail loudly: the dialog stays open and says in plain words what was refused
 *     and why (the core's sentences name the printer, fabric and size). Nothing is written when a rule refuses; the save button stays
 *     disabled while a save runs, and a second press while it runs is answered "still saving".
 *   - The SWITCH falls back quietly to its last known answer (on when none was ever kept, or when the browser keeps nothing).
 *   - READS fail quietly: the core's plLoad never throws and answers an empty book marked failed with a console line saying why; a book
 *     marked failed, or a printer list that cannot be read, is shown as a red line over the table, with a console line.
 *   - Excel failing says so on the page and logs to the console; nothing else depends on it.
 * Outside services (Firebase, Excel files) are reached only through the core, pkReadXlsx and flowRepXlsx. */
const PLG_FLAG = 'printerLedger';             // config/flags.printerLedger; a device's own '0' / '1' under this name beats the kept answer
const PLG_OFF_KEY = 'printerLedgerOff';      // '1' = the last sign-in read config/flags.printerLedger === false
const PLG_SEARCH_WAIT_MS = 250;              // typing in the search box waits this long before the table is redrawn
const PLG_RUNNING = 'running';               // the Size filter's word for running cloth (a row with no size)
const PLG_PROBLEMS_SHOWN = 40;               // the opening-list dialog lists this many problems, then says how many more
const PLG_KIND_WORDS = { receipt: 'Received', allocate: 'Set aside', release: 'Released', dispatch: 'Taken out', return_to_store: 'Returned to store', adjustment: 'Correction' };
const PLG_NO_ORDER_TEXT = ', oldest order first';   // the cutting desk's pager line says this; the ledger has no orders
const PLG_UNREAD_TEXT = 'The printer ledger could not be read — press Refresh';   // shown in red when a printer's book came back failed

let PLG = { entries: null, busy: false, err: '', note: '', f: plgNoFilter(), page: 0, saving: false, wired: false, timer: 0, histKey: '' };

function plgNoFilter() { return { printer: '', fabric: '', size: '', from: '', to: '', avail: false, q: '' }; }

/* ---------- switch, menu link, rights ---------- */
/** On unless this device says '0' or the last sign-in found the flag explicitly false. Unlike the other three Printer Ledger switches. */
function plgOn() {
  try {
    const own = localStorage.getItem(PLG_FLAG);
    if (own === '0') return false;
    if (own === '1') return true;
    return localStorage.getItem(PLG_OFF_KEY) !== '1';
  } catch (e) { return true; }   // no storage: the default, on
}
/** Keeps the flag's answer for the NEXT page load (core/auth.js calls it at sign-in); only an explicit off is written down. */
function plgSaveFlag(on) {
  try { if (on) localStorage.removeItem(PLG_OFF_KEY); else localStorage.setItem(PLG_OFF_KEY, '1'); } catch (e) { console.warn('[printer ledger] switch answer not kept', e); }
}
/** The menu link shows only with the switch on AND the right to see the page. */
function plgNavShow() {
  const link = $('tabPled');
  if (link) link.style.display = plgOn() && flowMay('pled') ? '' : 'none';
}
const plgRights = () => ({ add: flowMay('pledadd'), fix: flowMay('pledfix'), admin: !!ME.admin });
/** What each hand entry does NOT do: the ledger is the only place it is written. No entry is made in the Greige Desk or the Store, so the
 *  shelf figures there stay as they are until somebody records the movement there (4 Dec review: nothing is invented on the shelf). */
const PLG_LEDGER_ONLY = {
  receipt: 'This only records cloth at the printer in the Printer Ledger. No Greige Desk or Store entry is made: the shelf is not reduced.',
  return_to_store: 'This only takes the cloth off the printer in the Printer Ledger. No Greige Desk or Store entry is made: put the cloth back on the shelf there yourself.',
  adjustment: 'This only corrects the count in the Printer Ledger. No Greige Desk or Store entry is made.' };
/** '' when the person holds the right; else the sentence to show. */
const plgNeed = (right, doing) => (flowMay(right) ? '' : `You do not have the right to ${doing}. Ask an admin to give you ${right}.`);

/* ---------- the numbers: moves in, rows out (pure) ---------- */
const plgPrinters = () => flowPrinters().map(v => ({ code: v.code, name: v.desc || v.name || v.code }));

/** One row = one printer, one fabric, one size, in pieces or in metres. */
function plgRowOf(printer, book, bucket, moves) {
  const first = moves[0];
  return { key: bucket, code: printer.code, printer: printer.name, fabric: first.fabric, fabKey: first.fabKey, sizeKey: first.sizeKey, unit: first.unit,
    sent: plOnHand(book.moves, bucket, book.copies), reserved: plReserved(book.moves, bucket, book.copies), available: plAvailable(book.moves, bucket, book.copies),
    last: moves.map(m => m.date).sort().pop() };
}
function plgRowsOfPrinter(entry) {
  const byBucket = new Map();
  plLive(entry.book.moves).forEach(m => byBucket.set(plBucketOf(m), (byBucket.get(plBucketOf(m)) || []).concat(m)));
  return [...byBucket].map(([bucket, moves]) => plgRowOf(entry.printer, entry.book, bucket, moves));
}
const plgSizeWords = row => plSizeLabel(row.sizeKey) || 'running cloth';
const plgSortKey = row => [row.printer, row.fabric, row.sizeKey].join('\u0001').toLowerCase();
const plgAllRows = entries => entries.flatMap(plgRowsOfPrinter).sort((a, b) => plgSortKey(a).localeCompare(plgSortKey(b)));

/* the filters, each one a named question about a row */
const plgSizeOk = (row, size) => !size || (size === PLG_RUNNING ? row.sizeKey === '' : row.sizeKey === size);
const plgDateOk = (row, f) => (!f.from || row.last >= f.from) && (!f.to || row.last <= f.to);
const plgTextOk = (row, q) => !q || [row.printer, row.fabric, row.sizeKey, plSizeLabel(row.sizeKey), plgSizeWords(row)].join(' ').toLowerCase().includes(q);
function plgKeep(rows, f) {
  const q = String(f.q || '').trim().toLowerCase();
  return rows.filter(r => (!f.printer || r.code === f.printer) && (!f.fabric || r.fabric === f.fabric) && plgSizeOk(r, f.size)
    && plgDateOk(r, f) && (!f.avail || r.available > 0) && plgTextOk(r, q));
}
const plgUnique = list => [...new Set(list)].sort((a, b) => String(a).localeCompare(String(b)));

/** The cards over the table. Pieces and metres are never added together; metres here are running cloth. */
function plgTotals(rows) {
  const sum = (unit, field) => plR2(rows.filter(r => r.unit === unit).reduce((s, r) => s + r[field], 0));
  return { printers: new Set(rows.filter(r => r.sent > 0).map(r => r.code)).size, pcsAvailable: sum('pcs', 'available'), mAvailable: sum('m', 'available'),
    pcsReserved: sum('pcs', 'reserved'), mReserved: sum('m', 'reserved') };
}

/* ---------- FABRIC FREE AT PRINTERS, FOR THE GREIGE DESK INVENTORY (Ravi, 7 Dec) ----------
 * The Inventory's Send to printer button, its PPC need bar and Raise PO count the free cloth the printers hold, so a fabric with an empty shelf
 * but cloth at the printers can still be allocated. Switch config/flags.printerStockAlloc, ON unless it is explicitly false (Ravi, 7 Dec: on for everybody); a device's own
 * localStorage printerStockAlloc '1' / '0' wins. Switched off: the Inventory is exactly as before and no ledger is read for it.
 * Free is the ledger's own available (plAvailable: on hand less what is set aside), the same figure the Send to printers window uses. */
const PSA_FLAG = 'printerStockAlloc';
const psaOn = () => plFlagOnDefault(PSA_FLAG);
const psaSaveFlag = on => plFlagSaveDefault(PSA_FLAG, on);

/** Free cloth at the printers, by fabric key: { m, pcs, pcsM, loosePcs }. m = running metres; pcs = all free pieces; pcsM = the metres those
 *  pieces make where their size has an Average; loosePcs = pieces whose size has none (never turned into metres, no guessing).
 *  entries = [{ printer, book }]. printersOf = { <fabric key>: Set of printer codes }: only those printers count for that fabric (the printers
 *  PPC's waiting lines for it are planned for), because cloth at another printer cannot be used by those lines. Without printersOf every printer counts. */
function plgFreeByFabric(entries, printersOf) {
  const out = {};
  entries.forEach(entry => plgRowsOfPrinter(entry).forEach(row => {
    const key = flowFabKey(row.fabric), allowed = printersOf ? printersOf[key] : null;
    if (!(row.available > 0) || (printersOf && !(allowed && allowed.has(row.code)))) return;
    const at = out[key] || (out[key] = { m: 0, pcs: 0, pcsM: 0, loosePcs: 0 });
    if (row.unit === 'm') { at.m = plR2(at.m + row.available); return; }
    const avg = plAverageOf(entry.book.sizes, row.sizeKey);
    at.pcs += row.available;
    if (avg) at.pcsM = plR2(at.pcsM + row.available * avg); else at.loosePcs += row.available;
  }));
  return out;
}

/* ---------- the page's words (pure: data in, markup out; every typed word goes through esc) ---------- */
const plgQty = (n, unit) => nf(n) + ' ' + unit;

function plgSkeletonHtml(may) {
  const field = (name, cls) => `data-plgf="${name}" id="plgF_${name}" aria-label="${cls}"`;
  return `<div class="card" style="padding:12px 14px"><div class="toolbar" style="flex-wrap:wrap">`
    + `<select ${field('printer', 'Printer')} style="flex:1 1 150px;min-width:0"></select>`
    + `<select ${field('fabric', 'Fabric')} style="flex:1 1 150px;min-width:0"></select>`
    + `<select ${field('size', 'Size')} style="flex:1 1 110px;min-width:0"></select>`
    + `<input type="date" ${field('from', 'Last moved from')} title="Last moved from" style="flex:1 1 135px;min-width:0">`
    + `<input type="date" ${field('to', 'Last moved to')} title="Last moved to" style="flex:1 1 135px;min-width:0">`
    + `<label style="display:flex;align-items:center;gap:6px;margin:0;font-size:12.5px;flex:0 0 auto"><input type="checkbox" ${field('avail', 'Only available')} style="width:auto"> only available</label>`
    + `<input type="search" ${field('q', 'Search')} placeholder="Search printer, fabric, size" style="flex:2 1 190px;min-width:0">`
    + `<button type="button" class="ghost" data-plg="clear">Clear</button>`
    + (may.add ? '<button type="button" data-plg="add">+ Add entry</button>' : '')
    + '<button type="button" class="ghost" data-plg="excel">Excel</button>'
    + (may.admin ? '<button type="button" class="ghost" data-plg="import" title="Read the stock sheet kept by the store. You see what it would add before anything is saved.">Load opening list</button><input type="file" id="plgFile" accept=".xlsx" style="display:none">' : '')
    + '<button type="button" class="ghost" data-plg="refresh">Refresh</button>'
    + `</div><div id="plgMsg" class="muted" style="margin-top:8px;font-size:12.5px"></div><div id="plgCards" class="kpis" style="margin-top:10px"></div></div>`
    + '<div class="card xlwrap" style="margin-top:12px"><table class="xl" id="plgTable"></table></div><div id="plgPager"></div>';
}

function plgCardsHtml(t) {
  const card = (name, big, small) => `<div class="kpi" style="flex:1 1 170px"><div class="kpihead"><span class="kpiname">${name}</span></div>`
    + `<div style="font-size:22px;font-weight:700">${esc(big)}</div><div class="muted" style="font-size:12px">${esc(small)}</div></div>`;
  return card('Printers holding stock', nf(t.printers), 'with something on hand')
    + card('Pieces available', nf(t.pcsAvailable), 'cut pieces not set aside')
    + card('Metres available', nf(t.mAvailable), 'running cloth not set aside')
    + card('Reserved', plgQty(t.pcsReserved, 'pcs'), `and ${plgQty(t.mReserved, 'm')} set aside for challans`);
}

const plgGroupRowHtml = (row, count) => `<tr class="plg-grp"><td colspan="7" style="text-align:left;font-weight:700;background:var(--hover)">${esc(row.printer)} <span class="muted" style="font-weight:400">· ${esc(nf(count))} line(s) in view</span></td></tr>`;
function plgRowHtml(r) {
  const cell = (n, unit) => `<td class="num">${r.unit === unit ? esc(nf(n)) : ''}</td>`;
  return `<tr data-plgrow="${esc(r.key)}" style="cursor:pointer" title="Click for every movement"><td style="text-align:left">${esc(r.fabric)}</td><td style="text-align:left">${esc(plgSizeWords(r))}</td>`
    + cell(r.sent, 'pcs') + cell(r.sent, 'm')
    + `<td class="num">${esc(plgQty(r.reserved, r.unit))}</td><td class="num"><b>${esc(plgQty(r.available, r.unit))}</b></td><td>${esc(r.last || '')}</td></tr>`;
}
/** The page's rows under their printer's heading; a heading is repeated at the top of each page. */
function plgTableHtml(pageRows, shown) {
  const head = '<thead><tr><th style="text-align:left">Fabric</th><th style="text-align:left">Size</th><th>Sent pcs</th><th>Sent m</th><th>Reserved</th><th>Available</th><th>Last movement</th></tr></thead>';
  let lastCode = null;
  const body = pageRows.map(r => {
    const heading = r.code === lastCode ? '' : plgGroupRowHtml(r, shown.filter(x => x.code === r.code).length);
    lastCode = r.code;
    return heading + plgRowHtml(r);
  }).join('');
  return head + '<tbody>' + body + '</tbody>';
}
const plgPagerHtml = (pg, total) => cdkPagerHtml(pg, total).replace(PLG_NO_ORDER_TEXT, '');

/** True when a printer's book could not be read (the core marks it failed): its empty rows must not pass for "nothing entered". */
const plgBookFailed = st => (st.entries || []).some(e => e.book.failed);
/** What the line over the table says: reading, failed, nothing entered yet, nothing matches, or the note of the last save. */
function plgMessageText(st, all, shown) {
  if (st.busy) return 'Reading the printer ledger…';
  if (st.err) return `Could not read the printer ledger: ${st.err} Press Refresh.`;
  if (plgBookFailed(st)) return PLG_UNREAD_TEXT;
  if (!all.length) return 'Nothing has been entered for any printer yet.' + (flowMay('pledadd') ? ' Use + Add entry.' : '');
  if (!shown.length) return 'No stock matches these filters. Press Clear to see everything.';
  return st.note || '';
}

/* ---------- the movements of one row (the pop-up) ---------- */
const plgKindWords = m => PLG_KIND_WORDS[m.type] || m.type;
const plgSignedQty = m => (m.type === 'adjustment' && m.qty > 0 ? '+' : '') + nf(m.qty) + ' ' + m.unit;
/** What became of the challan a set-aside line belongs to, from the printer's own copy: still waiting, received, cancelled, or both (a conflict). '' for any other move. */
function plgChallanState(m, copies) {
  if (m.type !== 'allocate') return '';
  const copy = (copies || {})[m.ref.challan];
  if (!copy) return 'Challan not at the printer';
  if (plCopyConflict(copy)) return 'Conflict: received AND cancelled — check with the printer';
  if (copy.received) return `Received by the printer${copy.received.at ? ' on ' + String(copy.received.at).slice(0, 10) : ''}`;
  if (copy.cancelled) return 'Challan cancelled — set free';
  return 'Waiting for the printer to press Received';
}
/** The moves with a challanState added (new objects: the book's own moves are left as they are). */
const plgWithState = (moves, copies) => moves.map(m => Object.assign({}, m, { challanState: plgChallanState(m, copies) }));
const plgMoveStatus = m => (m.void ? `Voided: ${m.void.why}` : m.challanState || '');
function plgMoveHtml(m, may) {
  const ref = [m.ref && m.ref.challan, m.ref && m.ref.orderNo].filter(Boolean).join(' · ');
  const voidBtn = may.fix && !m.void ? `<button type="button" class="ghost" data-plgact="void" data-id="${esc(m.id)}" style="width:auto;padding:3px 10px;font-size:12px">Void</button>` : '';
  return `<tr${m.void ? ' style="color:var(--muted);text-decoration:line-through"' : ''}><td>${esc(m.date)}</td><td>${esc(m.no)}</td><td>${esc(plgKindWords(m))}</td>`
    + `<td class="num">${esc(plgSignedQty(m))}</td><td style="text-align:left">${esc([m.reason, m.note, ref].filter(Boolean).join(' · '))}</td><td>${esc(m.by || '')}</td>`
    + `<td style="text-align:left">${esc(plgMoveStatus(m))}${voidBtn}</td></tr>`;
}
function plgHistoryHtml(row, moves, may) {
  const actions = may.fix ? '<div style="display:flex;gap:8px;margin:10px 0"><button type="button" class="ghost" data-plgact="return">Return to store</button><button type="button" class="ghost" data-plgact="adjust">Adjust</button></div>' : '';
  const body = moves.length ? moves.map(m => plgMoveHtml(m, may)).join('') : '<tr><td colspan="7" class="muted">No movements.</td></tr>';
  return `<div class="muted" style="font-size:12.5px">With the printer ${esc(plgQty(row.sent, row.unit))} · set aside ${esc(plgQty(row.reserved, row.unit))} · available <b>${esc(plgQty(row.available, row.unit))}</b></div>${actions}`
    + `<div style="overflow:auto;max-height:55vh"><table class="xl"><thead><tr><th>Date</th><th>Entry</th><th>Kind</th><th>Quantity</th><th style="text-align:left">Why / note / challan</th><th>By</th><th style="text-align:left">Status</th></tr></thead><tbody>${body}</tbody></table></div>`;
}

/* ---------- Excel: Balances and Movements ---------- */
const PLG_BALANCE_COLS = [['Printer', r => r.printer, 24], ['Fabric', r => r.fabric, 24], ['Size', r => plSizeLabel(r.sizeKey), 12], ['Unit', r => r.unit, 8],
  ['Sent', r => r.sent, 11], ['Reserved', r => r.reserved, 11], ['Available', r => r.available, 11], ['Last movement', r => r.last, 14]];
const PLG_MOVE_COLS = [['Date', m => m.date, 12], ['Entry no', m => m.no, 16], ['Printer', m => m.vendor.name || m.vendor.code, 22], ['Fabric', m => m.fabric, 22], ['Size', m => plSizeLabel(m.sizeKey), 12],
  ['Kind', plgKindWords, 18], ['Unit', m => m.unit, 8], ['Quantity', m => m.qty, 11], ['Why', m => m.reason, 24], ['Note', m => m.note, 24], ['Challan', m => (m.ref || {}).challan || '', 18],
  ['By', m => m.by || '', 24], ['Status', plgMoveStatus, 28]];
/** Every move (voided ones too, marked) of the rows in view, oldest first. */
function plgMovesOf(shown, entries) {
  const keys = new Set(shown.map(r => r.key));
  return entries.flatMap(e => plgWithState(e.book.moves, e.book.copies)).filter(m => keys.has(plBucketOf(m)));
}
/** The two sheets as plain rows of values, header first. */
function plgExcelData(shown, entries) {
  const table = (cols, list) => [cols.map(c => c[0])].concat(list.map(x => cols.map(c => c[1](x))));
  return { balances: table(PLG_BALANCE_COLS, shown), movements: table(PLG_MOVE_COLS, plgMovesOf(shown, entries)) };
}
function plgSheet(name, cols, rows) {
  const cells = rows.map((r, i) => r.map(v => ({ v, st: i === 0 ? { b: 1, fill: 'F1EFE8' } : {} })));
  return { name, rows: cells, freeze: { x: 0, y: 1 }, widths: cols.map(c => c[2]), merges: [], filter: 'A1:' + soColName(cols.length - 1) + rows.length, heights: {} };
}
/** Downloads the two sheets; '' when done, else the sentence to show. */
function plgExcel(shown, entries) {
  const data = plgExcelData(shown, entries);
  try {
    const bytes = flowRepXlsx([plgSheet('Balances', PLG_BALANCE_COLS, data.balances), plgSheet('Movements', PLG_MOVE_COLS, data.movements)]);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    a.download = `printer-ledger-${dToday()}.xlsx`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    return '';
  } catch (e) { console.error('[Printer ledger] Excel failed:', e); return 'The Excel file could not be made. Nothing was downloaded.'; }
}

/* ---------- the entry forms: what was typed in, what it becomes (pure) ---------- */
function plgFabricNames() { try { return cutFabrics(); } catch (e) { return []; } }
const plgFabricKnown = name => { const names = plgFabricNames(); return !names.length || names.some(n => flowFabKey(n) === flowFabKey(name)); };

/** The typed quantity as a number; metres are rounded here, once, at the edge (pieces are left as typed so half a piece is refused, not hidden). */
const plgQtyOf = (unit, text) => (unit === 'm' ? plR2(Number(text)) : Number(text));

/** { entry } from the Add entry form, or { error } in words. Size given = cut pieces (Pieces box); no size = running cloth (Metres box). */
function plgEntryFrom(v, printers) {
  const printer = printers.find(p => p.code === v.printer);
  if (!printer) return { error: 'Choose the printer.' };
  if (!PL_DATE_FORM.test(String(v.date || ''))) return { error: 'Enter the date the entry belongs to.' };   // plMove would quietly turn a blank date into today
  const fabric = String(v.fabric || '').trim();
  if (!fabric) return { error: 'Enter the fabric name.' };
  const sizeText = String(v.size || '').trim(), sizeKey = plSizeKey(sizeText);
  if (sizeText && !sizeKey) return { error: `The size "${sizeText}" cannot be read. Write it like 60*90 or 60-R, or leave it empty for running cloth.` };
  const unit = sizeKey ? 'pcs' : 'm', unused = unit === 'pcs' ? v.metres : v.pieces;
  if (String(unused || '').trim()) return { error: unit === 'pcs' ? 'Cut pieces are counted in pieces: clear the Metres box.' : 'Running cloth is counted in metres: clear the Pieces box, or give a size.' };
  const entry = { printer, date: String(v.date || ''), fabric, sizeKey, unit, qty: plgQtyOf(unit, unit === 'pcs' ? v.pieces : v.metres), reason: '', note: String(v.note || '').trim() };
  const problem = plgShapeProblem('receipt', entry);
  return problem ? { error: problem } : { entry };
}
/** The core's own shape check on a move that would be made from this entry; '' when it is well formed. */
function plgShapeProblem(type, e) {
  return plCheckShape(plMove(type, { id: 'CHECK', date: e.date, vendor: e.printer, fabric: e.fabric, sizeKey: e.sizeKey, unit: e.unit, qty: e.qty, reason: e.reason, note: e.note }));
}
/** { entry } for a return or a correction on one row, or { error }. */
function plgEntryOfRow(type, row, v) {
  const reason = String(v.reason || '').trim();
  if (!reason) return { error: type === 'adjustment' ? 'Say why the count is being corrected.' : 'Say why the cloth is going back to the store.' };
  const entry = { printer: { code: row.code, name: row.printer }, date: String(v.date || ''), fabric: row.fabric, sizeKey: row.sizeKey, unit: row.unit, qty: plgQtyOf(row.unit, v.qty), reason, note: '' };
  const problem = plgShapeProblem(type, entry);
  return problem ? { error: problem } : { entry };
}
function plgEntryWords(e, type) {
  const what = type === 'return_to_store' ? 'Return to the store' : type === 'adjustment' ? 'Correct the count' : 'Add to the ledger';
  return [`${what}: ${e.printer.name}`, `${e.fabric}${e.sizeKey ? ' ' + plSizeLabel(e.sizeKey) : ' (running cloth)'}`, `${e.qty > 0 && type === 'adjustment' ? '+' : ''}${nf(e.qty)} ${e.unit} on ${e.date}`,
    e.reason ? `Why: ${e.reason}` : '', PLG_LEDGER_ONLY[type] || '', !plgFabricKnown(e.fabric) ? 'This fabric name is not in the Master data list. Check the spelling.' : ''].filter(Boolean).join('\n');
}

/** One hand entry of any kind, saved through the core's single compare-and-set. */
const plgSaveMove = (type, e) => plSaveEntry(e.printer.code, (moves, copies, no) => ({ add: [plMove(type, { id: no, no, date: e.date, vendor: e.printer, fabric: e.fabric,
  sizeKey: e.sizeKey, unit: e.unit, qty: e.qty, reason: e.reason, note: e.note })] }));

/** Runs a save so that it is never run twice at once, and answers '' when it worked or the words to show when it did not. */
async function plgGuardedSave(work) {
  if (PLG.saving) return 'Still saving the last change. Wait a moment, then look at the list before trying again.';
  PLG.saving = true;
  try { await work(); return ''; }
  catch (e) { console.warn('[Printer ledger] not saved:', e && e.message || e); return (e && e.partial ? '' : 'Not saved. ') + (e && e.message || e); }   // a half-saved opening list says how far it got
  finally { PLG.saving = false; }
}
async function plgReloadPrinter(code) {
  const book = await plLoad(code);
  PLG.entries = PLG.entries.map(e => (e.printer.code === code ? Object.assign({}, e, { book }) : e));
  plgDraw();
}
/** Asks for the right, shows the typed entry back in words, asks yes, then saves. Answers '' (closes the dialog) or the words to show. */
async function plgCommit(type, right, doing, built) {
  if (built.error) return built.error;
  const refused = plgNeed(right, doing);
  if (refused) return refused;
  if (!(await flowAskBox(plgEntryWords(built.entry, type), { yes: 'Save', no: 'Go back' }))) return 'Not saved. Change the entry, or press Cancel.';
  return plgGuardedSave(async () => { await plgSaveMove(type, built.entry); await plgReloadPrinter(built.entry.printer.code); });
}

/* ---------- dialogs ---------- */
function plgOpenAdd() {
  const printers = plgPrinters();
  ptOpenDialog({ title: 'Add entry', subtitle: 'Cloth or cut pieces that are now with a printer',
    note: 'Leave Size empty for running cloth and enter Metres. Give a size such as 60*90 or 60-R for cut pieces and enter Pieces. ' + PLG_LEDGER_ONLY.receipt,
    fields: [{ key: 'date', label: 'Date', type: 'date', value: dToday() },
      { key: 'printer', label: 'Printer', type: 'select', options: [['', 'Choose…']].concat(printers.map(p => [p.code, p.name])), value: PLG.f.printer },
      { key: 'fabric', label: 'Fabric', list: plgFabricNames(), value: '' },
      { key: 'size', label: 'Size (empty = running cloth)', value: '' },
      { key: 'pieces', label: 'Pieces', type: 'number', min: 1, step: 1, value: '' },
      { key: 'metres', label: 'Metres', type: 'number', min: 0, step: '0.01', value: '' },
      { key: 'note', label: 'Remarks', value: '', span: true }],
    saveLabel: 'Review and save', onSave: v => plgCommit('receipt', 'pledadd', 'add entries', plgEntryFrom(v, printers)) });
}
const plgRowOfKey = key => plgAllRows(PLG.entries || []).find(r => r.key === key);

function plgOpenReturn(row) {
  plgOpenRowForm(row, 'return_to_store', { title: 'Return to store', label: `Quantity to return (${row.unit}, up to ${nf(row.available)} available)`, min: 1, saveLabel: 'Review and save' });
}
function plgOpenAdjust(row) {
  plgOpenRowForm(row, 'adjustment', { title: 'Adjust the count', label: `Correction (${row.unit}, + adds, - takes away; ${nf(row.sent)} on hand now)`, saveLabel: 'Review and save' });
}
function plgOpenRowForm(row, type, o) {
  ptOpenDialog({ title: o.title, subtitle: `${row.printer} · ${row.fabric} ${plgSizeWords(row)}`, note: PLG_LEDGER_ONLY[type], onCancel: () => plgOpenHistory(row.key),
    fields: [{ key: 'date', label: 'Date', type: 'date', value: dToday() }, { key: 'qty', label: o.label, type: 'number', step: row.unit === 'm' ? '0.01' : 1, min: o.min, value: '' },
      { key: 'reason', label: 'Reason (required)', value: '', span: true }],
    saveLabel: o.saveLabel, onSave: v => plgCommitThenBack(row, type, v) });
}
async function plgCommitThenBack(row, type, v) {
  const done = await plgCommit(type, 'pledfix', type === 'adjustment' ? 'correct the count' : 'return cloth to the store', plgEntryOfRow(type, row, v));
  if (!done) setTimeout(() => plgOpenHistory(row.key), 0);   // the dialog closes after this answers; the movements are shown again, with the new line
  return done;
}

function plgOpenVoid(row, move) {
  ptOpenDialog({ title: 'Void entry', subtitle: `${move.no || move.id} · ${plgKindWords(move)} ${plgSignedQty(move)} · ${row.printer}, ${row.fabric} ${plgSizeWords(row)}`,
    note: 'A voided entry stays in the history, struck through, and no longer counts in any balance. The reason is kept with it.', onCancel: () => plgOpenHistory(row.key),
    fields: [{ key: 'why', label: 'Reason (required)', value: '', span: true }], saveLabel: 'Void entry',
    onSave: async v => {
      const refused = plgNeed('pledfix', 'void entries');
      if (refused) return refused;
      if (!String(v.why || '').trim()) return 'Say why this entry is voided.';
      const done = await plgGuardedSave(async () => { await plVoid(move.vendor.code, move.id, v.why); await plgReloadPrinter(move.vendor.code); });
      if (!done) setTimeout(() => plgOpenHistory(row.key), 0);
      return done;
    } });
}

function plgOpenHistory(key) {
  const row = plgRowOfKey(key);
  if (!row) return;
  PLG.histKey = key;
  const entry = PLG.entries.find(e => e.printer.code === row.code);
  const moves = plgWithState(entry.book.moves, entry.book.copies).filter(m => plBucketOf(m) === key);
  ptOpenDialog({ title: `${row.printer} · ${row.fabric}`, subtitle: plgSizeWords(row), wide: true, html: plgHistoryHtml(row, moves, plgRights()) });
}
/** A button inside the open movements pop-up. */
function plgDialogClick(e) {
  const btn = e.target.closest && e.target.closest('[data-plgact]');
  const row = btn && plgRowOfKey(PLG.histKey);
  if (!row) return;
  if (btn.dataset.plgact === 'return') return plgOpenReturn(row);
  if (btn.dataset.plgact === 'adjust') return plgOpenAdjust(row);
  const move = plgMovesOf([row], PLG.entries).find(m => m.id === btn.dataset.id);
  if (move) plgOpenVoid(row, move);
}

/* ---------- the opening list (admins only; reads and shows, writes only after a clear yes) ---------- */
function plgDryRunHtml(res) {
  const c = res.counts, problems = res.problems;
  const list = problems.slice(0, PLG_PROBLEMS_SHOWN).map(p => `<li>${esc(p)}</li>`).join('') + (problems.length > PLG_PROBLEMS_SHOWN ? `<li>…and ${esc(nf(problems.length - PLG_PROBLEMS_SHOWN))} more.</li>` : '');
  return `<div>This sheet would add <b>${esc(nf(c.receipts))}</b> opening lines: <b>${esc(nf(c.pcs))}</b> pcs and <b>${esc(nf(c.metres))}</b> m, with <b>${esc(nf(c.sizes))}</b> size Average(s). `
    + `${esc(nf(c.skipped))} row(s) had nothing at printers and are left out. ${esc(nf(res.already || 0))} line(s) are already loaded. Nothing is saved yet.</div>`
    + ((res.different || []).length ? `<div class="err" style="margin-top:8px"><b>${esc(nf(res.different.length))} line(s) are in the ledger with another quantity:</b><ul style="margin:6px 0 0 18px">${res.different.slice(0, PLG_PROBLEMS_SHOWN).map(d => `<li>${esc(d)}</li>`).join('')}</ul></div>` : '')
    + ((res.unlisted || []).length ? `<div style="margin-top:8px">Not in Master data, loaded as written: ${esc(res.unlisted.join(', '))}.</div>` : '')
    + (problems.length ? `<div class="err" style="margin-top:10px"><b>${esc(nf(problems.length))} problem(s) to fix in the sheet first:</b><ul style="margin:6px 0 0 18px">${list}</ul></div>` : '');
}
async function plgReadOpening(file) {
  let res;
  try { res = await plImportDryRun(await pkReadXlsx(new Uint8Array(await file.arrayBuffer()))); }
  catch (e) { console.warn('[Printer ledger] opening list not read:', e && e.message || e); return void flowSayBox('The opening list could not be read: ' + (e && e.message || e)); }
  ptOpenDialog({ title: 'Opening list: check before saving', subtitle: file.name, html: plgDryRunHtml(res), wide: true,
    saveLabel: 'Save opening balances', onSave: res.problems.length ? null : () => plgSaveOpening(res) });
}
async function plgSaveOpening(res) {
  const fresh = res.fresh || res.moves, sum = unit => fresh.filter(m => m.unit === unit).reduce((a, m) => a + m.qty, 0);
  if (!(await flowAskBox(`Save ${nf(fresh.length)} new opening lines (${nf(sum('pcs'))} pcs, ${nf(plR2(sum('m')))} m)?\nRunning this again adds nothing that is already there.`, { yes: 'Save', no: 'Go back' }))) return 'Not saved.';
  let out;
  const failed = await plgGuardedSave(async () => { out = await plImportSave(res); });
  if (failed) { await plgRefresh(); return failed; }   // the printers saved before the stop are on the page already
  PLG.note = `Opening list saved: ${nf(out.added)} new line(s), ${nf(out.sizesAdded)} new size Average(s).`;
  await plgRefresh();
  return '';
}

/* ---------- drawing and events ---------- */
function plgFillSelect(id, first, options, current) {
  const el = $(id);
  if (!el) return;
  el.innerHTML = [[ '', first ]].concat(options).map(([v, label]) => `<option value="${esc(v)}"${String(v) === String(current) ? ' selected' : ''}>${esc(label)}</option>`).join('');
}
function plgDrawFilters(all) {
  plgFillSelect('plgF_printer', 'All printers', plgUnique(all.map(r => r.code + '\u0001' + r.printer)).map(s => s.split('\u0001')), PLG.f.printer);
  plgFillSelect('plgF_fabric', 'All fabrics', plgUnique(all.map(r => r.fabric)).map(x => [x, x]), PLG.f.fabric);
  plgFillSelect('plgF_size', 'All sizes', [[PLG_RUNNING, 'Running cloth']].concat(plgUnique(all.map(r => r.sizeKey).filter(Boolean)).map(x => [x, plSizeLabel(x)])), PLG.f.size);
}
function plgDraw() {
  const all = plgAllRows(PLG.entries || []), shown = plgKeep(all, PLG.f), pg = cdkPageOf(shown, PLG.page);
  PLG.page = pg.at;
  plgDrawFilters(all);
  $('plgMsg').className = PLG.err || plgBookFailed(PLG) ? 'err' : 'muted';
  $('plgMsg').textContent = plgMessageText(PLG, all, shown);
  $('plgCards').innerHTML = plgCardsHtml(plgTotals(shown));
  $('plgTable').innerHTML = shown.length ? plgTableHtml(pg.rows, shown) : '';
  $('plgPager').innerHTML = shown.length ? plgPagerHtml(pg, shown.length) : '';
}
async function plgRefresh() {
  PLG.busy = true; PLG.err = '';
  plgDraw();
  try { PLG.entries = await Promise.all(plgPrinters().map(async printer => ({ printer, book: await plLoad(printer.code) }))); }
  catch (e) { PLG.err = String(e && e.message || e); console.warn('[Printer ledger] printers not read:', PLG.err); }
  PLG.busy = false;
  plgDraw();
}
function plgFilterChanged(el) {
  PLG.f[el.dataset.plgf] = el.type === 'checkbox' ? el.checked : el.value;
  PLG.page = 0;
  if (el.dataset.plgf !== 'q') return plgDraw();
  clearTimeout(PLG.timer);   // typing: draw once, when it stops
  PLG.timer = setTimeout(plgDraw, PLG_SEARCH_WAIT_MS);
}
function plgButton(name) {
  const shown = () => plgKeep(plgAllRows(PLG.entries || []), PLG.f);
  const actions = {
    clear: () => { PLG.f = plgNoFilter(); PLG.page = 0; document.querySelectorAll('#panePled [data-plgf]').forEach(el => { if (el.type === 'checkbox') el.checked = false; else el.value = ''; }); plgDraw(); },
    add: plgOpenAdd, refresh: plgRefresh,
    excel: () => { const bad = plgExcel(shown(), PLG.entries || []); if (bad) $('plgMsg').textContent = bad; },
    import: () => $('plgFile').click() };
  if (actions[name]) actions[name]();
}
function plgPaneClick(e) {
  const btn = e.target.closest('[data-plg]'), step = e.target.closest('[data-cdkpage]'), row = e.target.closest('[data-plgrow]');
  if (btn) return plgButton(btn.dataset.plg);
  if (step) { PLG.page += +step.dataset.cdkpage; return plgDraw(); }
  if (row) plgOpenHistory(row.dataset.plgrow);
}
/** Listens once: the pane and the shared pop-up keep their listeners when the tab is opened again. */
function plgWire(pane) {
  if (PLG.wired) return;
  PLG.wired = true;
  pane.addEventListener('click', plgPaneClick);
  pane.addEventListener('input', e => { if (e.target.dataset && e.target.dataset.plgf === 'q') plgFilterChanged(e.target); });
  pane.addEventListener('change', e => {
    if (e.target.id === 'plgFile' && e.target.files[0]) { plgReadOpening(e.target.files[0]); e.target.value = ''; }
    else if (e.target.dataset && e.target.dataset.plgf && e.target.dataset.plgf !== 'q') plgFilterChanged(e.target);
  });
  $('ptDlgBody').addEventListener('click', plgDialogClick);
}

/** The Printer Ledger tab was opened. With the switch off it draws nothing and reads nothing. */
function plgOpen() {
  const pane = $('panePled');
  if (!plgOn()) { pane.innerHTML = ''; return; }
  if (!flowMay('pled')) { pane.textContent = 'You do not have the right to see the Printer Ledger. Ask an admin to give you pled.'; return; }
  pane.innerHTML = plgSkeletonHtml(plgRights());
  plgWire(pane);
  plgRefresh();
}
