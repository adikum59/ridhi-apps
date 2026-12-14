/* THE PRINTER LEDGER SCREEN (Ravi, 3 Dec): Store -> Materials -> Printer Ledger.
 *   node tests/printer-ledger-screen-test.js
 *   PLG_FILE=<broken copy of printer-ledger.js> node tests/printer-ledger-screen-test.js     (must FAIL: the teeth)
 * Loads the real screen file together with the real core and import files (one scope, as in the page) and small fakes for the page,
 * the pop-up, Firebase (an in-memory book) and Excel. What must hold: the switch off draws nothing and reads nothing; the cards, filters,
 * only-available, search (after typing stops), pages and printer headings count the same rows; each button needs its right (Add: pledadd;
 * Void, Return, Adjust: pledfix; Load opening list: admin) and each action refuses without it; every return, correction and void
 * needs a reason; an entry saves once however often the button is pressed; Excel has Balances and Movements; typed words never become
 * markup. Made-up printers, fabrics and sizes only. */
const fs = require('fs'), vm = require('vm'), path = require('path');
const APP = path.join(__dirname, '..', 'src', 'app');
const read = rel => fs.readFileSync(path.join(APP, rel), 'utf8').replace(/\r\n/g, '\n');
const screenSrc = process.env.PLG_FILE ? fs.readFileSync(path.resolve(process.env.PLG_FILE), 'utf8').replace(/\r\n/g, '\n') : read('inventory/printer-ledger.js');
let pass = 0, fail = 0;
const ok = (name, cond, info) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (info ? ' -- ' + info : '')); } };
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setTimeout(r, 0)); };
const wait = ms => new Promise(r => setTimeout(r, ms));

/* the real paging helpers of the cutting desk, cut out of its file */
const cdkSrc = read('flow/flow-cutting-desk.js');
const cdkPart = name => { const at = cdkSrc.indexOf('function ' + name); return cdkSrc.slice(at, cdkSrc.indexOf('\n}\n', at) + 3); };
const pagingSrc = 'const CDK_PAGE = 50;\n' + cdkPart('cdkPageOf') + cdkPart('cdkPagerHtml');

const TODAY = '2026-12-03';
const move = (id, type, code, fabric, sizeKey, unit, qty, date, extra) => Object.assign({ id, no: id, type, date, vendor: { code, name: code === 'P1' ? 'Sanganer Prints' : 'Bagru Block' },
  fabric, fabKey: fabric.toUpperCase(), sizeKey, unit, qty, reason: '', note: '', ref: { challan: '', lineKey: '', orderNo: '', allocId: '' }, at: date + 'T08:00:00Z', by: 'store@x' }, extra);
function seed() {
  const p1 = [move('R1', 'receipt', 'P1', 'Cambric', '60×90', 'pcs', 100, '2026-12-01'), move('R2', 'receipt', 'P1', 'Cambric', '', 'm', 50, '2026-12-02'),
    move('A1', 'allocate', 'P1', 'Cambric', '60×90', 'pcs', 20, '2026-12-03', { ref: { challan: 'C1', lineKey: 'L1', orderNo: 'AMZ-1', allocId: '' } }),
    move('R3', 'receipt', 'P1', 'Voil 92"', '', 'm', 30, '2026-11-20'), move('R4', 'receipt', 'P1', 'Canvas', '60R', 'pcs', 10, '2026-11-25'),
    move('A2', 'allocate', 'P1', 'Canvas', '60R', 'pcs', 10, '2026-11-26', { ref: { challan: 'C2', lineKey: 'L2', orderNo: 'AMZ-2', allocId: '' } }),
    move('R5', 'receipt', 'P1', 'Cambric', '60×90', 'pcs', 7, '2026-12-01', { void: { at: '2026-12-02T08:00:00Z', by: 'acc@x', why: 'typed twice <b>' } })];
  const p2 = [move('R6', 'receipt', 'P2', 'Cambric', '60×90', 'pcs', 40, '2026-12-02'), move('R7', 'receipt', 'P2', 'Canvas', '60R', 'pcs', 10, '2026-12-03')];
  const branch = ms => ({ moves: Object.fromEntries(ms.map(m => [m.id, m])) });
  return { 'pt_printerLedger/byPrinter/P1': branch(p1), 'pt_printerLedger/byPrinter/P2': branch(p2), 'pt_vendorChallans/P1': {}, 'pt_vendorChallans/P2': {}, 'pt_printerLedger/sizes': { '60×90': { metresPerPc: 2.5 } } };
}

/* a page with a pane, a pop-up, an in-memory Firebase and a fake Excel; `world` says who is signed in and what is switched on */
function load(world) {
  const w = Object.assign({ me: { admin: true, email: 'admin@x', tabs: [] }, on: '1', answer: true, nodes: seed() }, world);
  const els = {}, listeners = {}, dialogs = [], asked = [], reads = [], xlsx = [];
  const el = id => els[id] || (els[id] = { id, innerHTML: '', textContent: '', className: '', style: {}, value: '', files: [], clicks: 0, click() { this.clicks++; },
    addEventListener(t, f) { (listeners[id] = listeners[id] || []).push([t, f]); } });
  const store = { printerLedger: w.on, printerLedgerOff: w.off };
  const ctx = { console: { log() {}, warn() {}, error() {} }, Promise, Set, Map, Math, JSON, Object, Array, String, Number, Date, Error, Blob: function Blob() {}, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    setTimeout, clearTimeout, ME: w.me, $: el, localStorage: { getItem: k => (store[k] == null ? null : store[k]), setItem: (k, v) => { store[k] = v; }, removeItem: k => { delete store[k]; } },
    esc: s => String(s == null ? '' : s).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c])), nf: v => (v == null || v === '' ? '' : Number(v).toLocaleString('en-US')),
    dToday: () => TODAY, flowMay: tab => !!(ctxRef.ME.admin || (ctxRef.ME.tabs || []).includes(tab)),
    flowPrinters: () => [{ code: 'P1', desc: 'Sanganer Prints', category: 'Printer' }, { code: 'P2', name: 'Bagru Block', category: 'Printer' }],
    flowFabKey: n => String(n || '').trim().toUpperCase(), cutFabrics: () => ['Cambric', 'Voil 92"', 'Canvas'],
    GD: { master: n => ({ rfd: n }), ensure: async () => {}, state: () => 'ok',
      parseSize: t => { const m = String(t).match(/\d+(?:\.\d+)?/g); return m && m.length === 2 ? [parseFloat(m[0]), parseFloat(m[1])] : null; }, sizeKey: s => (+s.w) + '×' + (+s.l) },
    ptGet: async p => { reads.push(p); if (w.failReads) throw new Error('permission denied'); return w.nodes[p] == null ? null : JSON.parse(JSON.stringify(w.nodes[p])); },
    ptCas: async (p, expected, next) => { const now = w.nodes[p] == null ? null : w.nodes[p]; if (JSON.stringify(now) !== JSON.stringify(expected == null ? null : expected)) return true; w.nodes[p] = JSON.parse(JSON.stringify(next)); return false; },
    ptOpenDialog: cfg => { dialogs.push(cfg); }, flowAskBox: async text => { asked.push(text); return w.answer; }, flowSayBox: async text => { asked.push(text); },
    flowRepXlsx: sheets => { xlsx.push(sheets); return new Uint8Array(2); }, soColName: i => String.fromCharCode(65 + i), pkReadXlsx: async () => w.grid,
    document: { createElement: () => ({ click() { ctxRef.downloaded = this.download; } }), querySelectorAll: () => [] } };
  const ctxRef = ctx;
  vm.createContext(ctx);
  const exports = ';globalThis.__T = { plgOn, plgNavShow, plgOpen, plgRefresh, plgSkeletonHtml, plgTableHtml, plgAllRows, plgKeep, plgTotals, plgFilterChanged, plgPaneClick, plgHistoryHtml, plgDialogClick,'
    + ' plgOpenAdd, plgOpenVoid, plgOpenReturn, plgOpenAdjust, plgEntryFrom, plgExcelData, plgExcel, plgMovesOf, plgDryRunHtml, plgReadOpening, plgOpenHistory, plgRowOfKey, plgSaveFlag, plgMessageText, plgNoFilter,'
    + ' plgPagerHtml, plgRights, PLG: () => PLG, setF: f => { PLG.f = Object.assign(plgNoFilter(), f); PLG.page = 0; } };';
  vm.runInContext(pagingSrc + '\n' + read('inventory/printer-ledger-core.js') + '\n' + read('inventory/printer-ledger-import.js') + '\n' + screenSrc + exports, ctx);
  return { T: ctx.__T, ctx, w, els, listeners, dialogs, asked, reads, xlsx };
}
const rowsIn = html => (html.match(/<tr data-plgrow=/g) || []).length;
const textOf = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const forRow = (T, f) => { T.setF(f); return T.plgKeep(T.plgAllRows(T.PLG().entries), T.PLG().f); };

(async () => {
  console.log('== the switch: off draws nothing and reads nothing ==');
  {
    const off = load({ on: '0' });
    ok('a device-own 0 switches it off', off.T.plgOn() === false);
    ok('with nothing stored the page is on (default)', load({ on: undefined }).T.plgOn() === true);
    off.T.plgNavShow(); ok('off: the menu link is hidden, even for an admin', off.els.tabPled.style.display === 'none');
    off.T.plgOpen(); await settle();
    ok('off: the pane stays empty and no ledger path is read', off.els.panePled.innerHTML === '' && off.reads.length === 0, JSON.stringify(off.reads));
    ok('an explicit false read at sign-in switches it off for the next load', load({ on: undefined, off: '1' }).T.plgOn() === false);
    ok('a device-own 0 beats everything; a device-own 1 beats a stored off', load({ on: '0' }).T.plgOn() === false && load({ on: '1', off: '1' }).T.plgOn() === true);
    const sv = load({ on: undefined }); sv.T.plgSaveFlag(false); const offNow = sv.T.plgOn() === false; sv.T.plgSaveFlag(true);
    ok('plgSaveFlag(false) keeps the off for the next load; plgSaveFlag(true) (flag missing or on) clears it', offNow && sv.T.plgOn() === true);
    const authLines = read('core/auth.js').split('\n'), ledgerLine = authLines.find(l => /plgSaveFlag/.test(l) && /d\.printerLedger/.test(l)) || '';
    ok('sign-in passes on unless config/flags.printerLedger is explicitly false', /plgSaveFlag\(!\(d && d\.printerLedger === false\)\)/.test(ledgerLine), ledgerLine);
    const catchLine = authLines.find(l => /\.catch\(\(\) => \{ dmSaveFlag/.test(l)) || '';
    ok('a failed flags read leaves the last known answer alone (the catch does not call plgSaveFlag)', catchLine.length > 0 && !/plgSaveFlag/.test(catchLine));
    const other = load({ on: undefined }).ctx;
    ok('the Orders and Lines switches default ON (5 Dec); a device 0 turns one off', ['printerLedgerOrders', 'printerLedgerLines'].every(n => other.plFlagOnDefault(n) === true));
    const on = load({ on: '1' }); on.T.plgNavShow(); ok('on, with the right (admin): the link shows', on.els.tabPled.style.display === '');
    const plain = load({ on: '1', me: { admin: false, email: 's@x', tabs: ['fab'] } }); plain.T.plgNavShow(); ok('on, without the pled right: no link', plain.els.tabPled.style.display === 'none');
    plain.T.plgOpen(); await settle();
    ok('without the pled right the pane says so in words and nothing is read', /do not have the right/.test(plain.els.panePled.textContent) && plain.reads.length === 0);
  }

  console.log('\n== buttons need their right ==');
  {
    const html = (me) => load({ me }).T.plgSkeletonHtml(load({ me }).T.plgRights());
    const admin = html({ admin: true, tabs: [] }), store = html({ admin: false, tabs: ['pled'] }), adder = html({ admin: false, tabs: ['pled', 'pledadd'] });
    ok('Add entry is hidden without pledadd', !/data-plg="add"/.test(store) && /data-plg="add"/.test(adder) && /data-plg="add"/.test(admin));
    ok('Load opening list is for admins only (a view-only user and a pledadd user do not get it)', /data-plg="import"/.test(admin) && !/data-plg="import"/.test(store) && !/data-plg="import"/.test(adder));
    ok('Excel and Refresh are there for everybody who can see the page', /data-plg="excel"/.test(store) && /data-plg="refresh"/.test(store));
    const g = load({ me: { admin: false, tabs: ['pled'] } }); g.T.plgOpen(); await settle();
    const row = g.T.plgAllRows(g.T.PLG().entries)[0], moves = g.T.PLG().entries[0].book.moves.filter(m => m.fabKey === 'CAMBRIC' && m.sizeKey === '60×90');
    const view = g.T.plgHistoryHtml(row, moves, g.T.plgRights());
    ok('Void, Return to store and Adjust are hidden without pledfix', !/data-plgact/.test(view), view.slice(0, 200));
    const fixer = load({ me: { admin: false, tabs: ['pled', 'pledfix'] } });
    const fview = fixer.T.plgHistoryHtml(row, moves, fixer.T.plgRights());
    ok('with pledfix: Return, Adjust and one Void per live entry (the voided one has none)', /data-plgact="return"/.test(fview) && /data-plgact="adjust"/.test(fview) && (fview.match(/data-plgact="void"/g) || []).length === 2, (fview.match(/data-plgact="void"/g) || []).length);
    ok('a Greige-store user (pled, pledadd) is still not offered Void', !/data-plgact="void"/.test(load({ me: { admin: false, tabs: ['pled', 'pledadd'] } }).T.plgHistoryHtml(row, moves, load({ me: { admin: false, tabs: ['pled', 'pledadd'] } }).T.plgRights())));
  }

  console.log('\n== the page: cards, filters, search, pages ==');
  const A = load({}); A.T.plgOpen(); await settle();
  {
    const all = A.T.plgAllRows(A.T.PLG().entries);
    ok('six rows: one per printer, fabric and size (voided entries do not count)', all.length === 6, all.map(r => r.printer + r.fabric + r.sizeKey).join());
    const cam = all.find(r => r.code === 'P1' && r.fabric === 'Cambric' && r.sizeKey === '60×90');
    ok('Sanganer Cambric 60×90: 100 sent, 20 set aside, 80 available, last moved 2026-12-03 (the voided 7 pcs are out)', cam.sent === 100 && cam.reserved === 20 && cam.available === 80 && cam.last === '2026-12-03', JSON.stringify(cam));
    const t = A.T.plgTotals(all);
    ok('cards: 2 printers hold stock; 130 pieces and 80 metres available; 30 pieces reserved', t.printers === 2 && t.pcsAvailable === 130 && t.mAvailable === 80 && t.pcsReserved === 30 && t.mReserved === 0, JSON.stringify(t));
    ok('the cards are drawn on the page', /Printers holding stock/.test(A.els.plgCards.innerHTML) && />130</.test(A.els.plgCards.innerHTML));
    ok('the table is grouped under each printer\'s name, once', (A.els.plgTable.innerHTML.match(/class="plg-grp"/g) || []).length === 2 && /Bagru Block/.test(A.els.plgTable.innerHTML));
    ok('printer filter keeps only that printer', forRow(A.T, { printer: 'P2' }).map(r => r.code).join() === 'P2,P2');
    ok('fabric filter', forRow(A.T, { fabric: 'Cambric' }).length === 3);
    ok('size filter 60×90 (cut pieces)', forRow(A.T, { size: '60×90' }).length === 2);
    ok('size filter "running" keeps the rows with no size', forRow(A.T, { size: 'running' }).map(r => r.fabric).sort().join() === 'Cambric,Voil 92"');
    ok('date range: last moved from 3 Dec keeps only the rows moved that day', forRow(A.T, { from: '2026-12-03' }).map(r => r.printer + r.fabric).sort().join() === 'Bagru BlockCanvas,Sanganer PrintsCambric');
    ok('date range: last moved up to 30 Nov keeps the old ones', forRow(A.T, { to: '2026-11-30' }).map(r => r.fabric).sort().join() === 'Canvas,Voil 92"');
    ok('date range: from and to together (inclusive both ends)', forRow(A.T, { from: '2026-12-02', to: '2026-12-02' }).length === 2);
    ok('only available drops the row whose cloth is all set aside (Sanganer Canvas, 10 of 10)', forRow(A.T, {}).length === 6 && forRow(A.T, { avail: true }).length === 5 && !forRow(A.T, { avail: true }).some(r => r.available === 0));
    ok('search finds a printer by name, any case', forRow(A.T, { q: 'BAGRU' }).length === 2);
    ok('search finds a fabric, and a size', forRow(A.T, { q: 'canvas' }).length === 2 && forRow(A.T, { q: '60r' }).length === 2);
    ok('search with no match gives nothing', forRow(A.T, { q: 'zzz' }).length === 0);
    ok('filters join: Cambric AND only available AND Bagru Block = one row', forRow(A.T, { fabric: 'Cambric', avail: true, printer: 'P2' }).length === 1);
    const msg = A.T.plgMessageText({ busy: false, err: '', note: '' }, A.T.plgAllRows(A.T.PLG().entries), []);
    ok('nothing matching says so in words', /No stock matches these filters/.test(msg));
    ok('an empty book says nothing was entered; a failed read says it could not be read', /Nothing has been entered/.test(A.T.plgMessageText({ busy: false, err: '' }, [], [])) && /Could not read the printer ledger: boom/.test(A.T.plgMessageText({ busy: false, err: 'boom' }, [], [])) && /Reading/.test(A.T.plgMessageText({ busy: true }, [], [])));
    const failedState = { busy: false, err: '', entries: [{ printer: { code: 'P1' }, book: { moves: [], copies: {}, sizes: {}, failed: true } }] };
    ok('a book marked failed says in plain words to press Refresh, not "nothing entered"', A.T.plgMessageText(failedState, [], []) === 'The printer ledger could not be read — press Refresh');
    ok('a book that read fine shows no such line', !/could not be read/.test(A.T.plgMessageText({ busy: false, err: '', entries: [{ book: { moves: [], failed: false } }] }, [], [])));
    const down = load({ failReads: true }); down.T.plgOpen(); await settle();
    ok('opening the screen when the ledger cannot be read: a red line says so, no empty table passes for "nothing entered"', down.els.plgMsg.textContent === 'The printer ledger could not be read — press Refresh' && down.els.plgMsg.className === 'err', down.els.plgMsg.className + ' / ' + down.els.plgMsg.textContent);
  }
  {
    A.T.setF({}); A.T.plgFilterChanged({ dataset: { plgf: 'q' }, type: 'search', value: 'bagru' });
    ok('typing in the search box does not redraw at once', rowsIn(A.els.plgTable.innerHTML) === 6);
    await wait(320);
    ok('…the table is redrawn once typing has stopped', rowsIn(A.els.plgTable.innerHTML) === 2);
    A.T.setF({});
  }
  {
    const many = Array.from({ length: 120 }, (_, i) => ({ key: 'k' + i, code: 'P' + (i < 70 ? 1 : 2), printer: i < 70 ? 'Sanganer Prints' : 'Bagru Block', fabric: 'Cambric', sizeKey: String(i), unit: 'pcs', sent: 5, reserved: 0, available: 5, last: '2026-12-01' }));
    const pg = (n) => A.ctx.cdkPageOf(many, n);
    ok('page 1 holds 50 rows; page 3 the last 20', rowsIn(A.T.plgTableHtml(pg(0).rows, many)) === 50 && rowsIn(A.T.plgTableHtml(pg(2).rows, many)) === 20 && pg(5).at === 2);
    ok('a printer\'s heading is repeated at the top of the next page', (A.T.plgTableHtml(pg(1).rows, many).match(/class="plg-grp"/g) || []).length === 2 && /70 line\(s\) in view/.test(A.T.plgTableHtml(pg(1).rows, many)));
    const pager = A.T.plgPagerHtml(pg(2), 120);
    ok('the pager says Showing 101 to 120 of 120, without the cutting desk\'s "oldest order first"', /Showing 101 to 120 of 120/.test(pager) && !/oldest order/.test(pager));
    const big = seed();
    big['pt_printerLedger/byPrinter/P1'].moves = Object.fromEntries(Array.from({ length: 120 }, (_, i) => { const m = move('B' + i, 'receipt', 'P1', 'Fabric ' + String(i).padStart(3, '0'), '', 'm', 5, '2026-12-01'); return [m.id, m]; }));
    big['pt_printerLedger/byPrinter/P2'] = null;   // Bagru Block holds nothing here: exactly 120 rows in all
    const B = load({ nodes: big }); B.T.plgOpen(); await settle();
    const next = { target: { closest: s => (s === '[data-cdkpage]' ? { dataset: { cdkpage: '1' } } : null) } };
    ok('on the page: 120 rows show 50 first, Next shows the next 50, then the last 20, and never runs past', rowsIn(B.els.plgTable.innerHTML) === 50
      && (B.T.plgPaneClick(next), rowsIn(B.els.plgTable.innerHTML) === 50) && (B.T.plgPaneClick(next), rowsIn(B.els.plgTable.innerHTML) === 20) && (B.T.plgPaneClick(next), B.T.PLG().page === 2));
    ok('the pager under the table says where you are', /Showing 101 to 120 of 120/.test(B.els.plgPager.innerHTML));
  }

  console.log('\n== movements, Excel, the opening list ==');
  {
    const key = A.T.plgAllRows(A.T.PLG().entries).find(r => r.code === 'P1' && r.fabric === 'Cambric' && r.sizeKey === '60×90').key;
    A.T.plgPaneClick({ target: { closest: s => (s === '[data-plgrow]' ? { dataset: { plgrow: key } } : null) } });
    const d = A.dialogs.pop(), body = d.html;
    ok('clicking a row opens its movements: the three moves with their kinds, voided one struck through with the reason as text',
      /Sanganer Prints/.test(d.title) && /Received/.test(body) && /Set aside/.test(body) && /Voided: typed twice &lt;b&gt;/.test(body) && /line-through/.test(body) && (body.match(/<tr/g) || []).length === 4);
    const none = A.T.plgHistoryHtml({ sent: 0, reserved: 0, available: 0, unit: 'pcs' }, [], { fix: false });
    ok('no movements says so', /No movements/.test(none));
    const data = A.T.plgExcelData(A.T.plgKeep(A.T.plgAllRows(A.T.PLG().entries), A.T.PLG().f), A.T.PLG().entries);
    ok('Excel Balances: header + one line per row in view', data.balances.length === 7 && data.balances[0].join() === 'Printer,Fabric,Size,Unit,Sent,Reserved,Available,Last movement');
    ok('Excel Size columns use the article form, never the ledger key (no × and no 90R)', ![...data.balances.slice(1).map(r => r[2]), ...data.movements.map(r => r[4])].some(v => /×|^\d+R$/.test(String(v))), JSON.stringify(data.balances.slice(1).map(r => r[2])));
    ok('Excel Movements: every move of those rows, the voided one marked', data.movements.length === 10 && data.movements.some(r => r[0] === '2026-12-01' && /Voided: typed twice/.test(r[12])), data.movements.length);
    const onlyP2 = A.T.plgExcelData(forRow(A.T, { printer: 'P2' }), A.T.PLG().entries);
    ok('Excel follows the filters: one printer = its 2 balances and 2 movements', onlyP2.balances.length === 3 && onlyP2.movements.length === 3);
    A.T.setF({}); const said = A.T.plgExcel(A.T.plgKeep(A.T.plgAllRows(A.T.PLG().entries), A.T.PLG().f), A.T.PLG().entries);
    ok('the file is made with two sheets, Balances then Movements', said === '' && A.xlsx[0].map(s => s.name).join() === 'Balances,Movements' && A.xlsx[0][0].filter === 'A1:H7' && /^printer-ledger-2026-12-03\.xlsx$/.test(A.ctx.downloaded));
    A.ctx.flowRepXlsx = () => { throw new Error('no zip'); };
    ok('Excel failing says so in words and does not throw', /could not be made/.test(A.T.plgExcel([], A.T.PLG().entries)));
  }
  {
    const html = A.T.plgDryRunHtml({ counts: { receipts: 3, pcs: 120, metres: 40.5, sizes: 2, skipped: 4 }, problems: ['Row 5: size "x<i>" cannot be read'] });
    ok('the opening list dialog shows counts and the problems, as text', /<b>3<\/b> opening lines/.test(html) && /120/.test(html) && /40\.5/.test(html) && /problem\(s\) to fix/.test(html) && /x&lt;i&gt;/.test(html));
    const grid = [['Fabric Name', 'Size', 'Average', 'Stock', 'Sanganer Prints'], ['Cambric', '60*90', '2.5', '5', '12']];
    const clean = load({ grid }); clean.T.plgOpen(); await settle();
    await clean.T.plgReadOpening({ name: 'open.xlsx', arrayBuffer: async () => new ArrayBuffer(1) });
    const dlg = clean.dialogs.pop();
    ok('reading the sheet shows the dry run and WRITES NOTHING (the book is as it was)', typeof dlg.onSave === 'function' && /Nothing is saved yet/.test(dlg.html) && !clean.w.nodes['pt_printerLedger/byPrinter/P1'].moves['OPEN-P1-CAMBRIC-60×90-pcs'], dlg.html.slice(0, 160));
    clean.w.answer = false; const noSave = await dlg.onSave();
    ok('pressing Save, then "Go back" in the confirm box, still writes nothing', /Not saved/.test(noSave) && !clean.w.nodes['pt_printerLedger/byPrinter/P1'].moves['OPEN-P1-CAMBRIC-60×90-pcs']);
    clean.w.answer = true; const saved = await dlg.onSave();
    ok('after a clear yes the opening line is saved, and the page reads again', saved === '' && !!clean.w.nodes['pt_printerLedger/byPrinter/P1'].moves['OPEN-P1-CAMBRIC-60×90-pcs'] && /Opening list saved: 1 new line/.test(clean.T.PLG().note));
    const bad = load({ grid: [['Fabric Name', 'Size', 'Average', 'Stock', 'Nobody Prints'], ['Cambric', '60*90', '2.5', '5', '12']] }); bad.T.plgOpen(); await settle();
    await bad.T.plgReadOpening({ name: 'bad.xlsx', arrayBuffer: async () => new ArrayBuffer(1) });
    const bdlg = bad.dialogs.pop();
    ok('a sheet with problems has no Save button at all', !bdlg.onSave && /not in the Vendor master/.test(bdlg.html));
    const nonAdmin = load({ me: { admin: false, tabs: ['pled', 'pledfix'] }, grid }); nonAdmin.T.plgOpen(); await settle();
    await nonAdmin.T.plgReadOpening({ name: 'o.xlsx', arrayBuffer: async () => new ArrayBuffer(1) });
    ok('a non-admin cannot read the opening list even by calling it: a notice, no dialog', nonAdmin.dialogs.length === 0 && /Only an admin/.test(nonAdmin.asked.join()));
  }

  console.log('\n== saving: add, return, correct, void ==');
  {
    const S = load({}); S.T.plgOpen(); await settle();
    const printers = [{ code: 'P1', name: 'Sanganer Prints' }, { code: 'P2', name: 'Bagru Block' }];
    const good = { date: TODAY, printer: 'P1', fabric: 'Cambric', size: '60*90', pieces: '12', metres: '', note: 'hand entry' };
    ok('printer missing is refused in words', S.T.plgEntryFrom(Object.assign({}, good, { printer: '' }), printers).error === 'Choose the printer.');
    ok('fabric missing is refused', /fabric name/.test(S.T.plgEntryFrom(Object.assign({}, good, { fabric: ' ' }), printers).error));
    ok('a size nobody can read is refused', /cannot be read/.test(S.T.plgEntryFrom(Object.assign({}, good, { size: 'big' }), printers).error));
    ok('pieces AND metres together are refused', /clear the Metres box/.test(S.T.plgEntryFrom(Object.assign({}, good, { metres: '3' }), printers).error));
    ok('running cloth with pieces typed is refused', /clear the Pieces box/.test(S.T.plgEntryFrom(Object.assign({}, good, { size: '', pieces: '4', metres: '' }), printers).error));
    ok('zero pieces, half a piece and a bad date are refused', /more than zero/.test(S.T.plgEntryFrom(Object.assign({}, good, { pieces: '0' }), printers).error) && /whole numbers/.test(S.T.plgEntryFrom(Object.assign({}, good, { pieces: '2.5' }), printers).error) && /Enter the date/.test(S.T.plgEntryFrom(Object.assign({}, good, { date: '' }), printers).error));
    const okEntry = S.T.plgEntryFrom(good, printers).entry;
    ok('a good entry becomes 12 pcs of Cambric 60×90 for Sanganer', okEntry.unit === 'pcs' && okEntry.qty === 12 && okEntry.sizeKey === '60×90' && okEntry.printer.code === 'P1');
    ok('running cloth is metres: 3.456 becomes 3.46', S.T.plgEntryFrom({ date: TODAY, printer: 'P2', fabric: 'Voil', size: '', pieces: '', metres: '3.456' }, printers).entry.qty === 3.46);

    S.w.answer = false; S.T.plgOpenAdd(); const add = S.dialogs.pop();
    const refusedAsk = await add.onSave(good);
    ok('the confirm box asks first, with the entry in words; "Go back" saves nothing', /Add to the ledger: Sanganer Prints/.test(S.asked[0]) && /12 pcs on 2026-12-03/.test(S.asked[0]) && /Not saved/.test(refusedAsk) && !S.w.nodes['pt_printerLedger/seq/2026']);
    S.w.answer = true;
    const [r1, r2] = await Promise.all([add.onSave(good), add.onSave(good)]);
    ok('pressing Save twice at once saves ONE entry; the second press is told to wait', [r1, r2].filter(r => r === '').length === 1 && [r1, r2].some(r => /Still saving/.test(r)));
    const moves = Object.values(S.w.nodes['pt_printerLedger/byPrinter/P1'].moves).filter(m => m.no === 'PL-2026-0001');
    ok('the entry is in the book under PL-2026-0001 and the page shows 112 sent', moves.length === 1 && S.T.plgAllRows(S.T.PLG().entries).find(r => r.code === 'P1' && r.sizeKey === '60×90' && r.fabric === 'Cambric').sent === 112);
    ok('a fabric that is in the Master data list is not flagged', !/not in the Master data list/.test(S.asked.join(' | ')));
    await add.onSave(Object.assign({}, good, { fabric: 'Cambrik' })); ok('a misspelt fabric is flagged in the confirm text', /not in the Master data list/.test(S.asked[S.asked.length - 1]));

    const row = S.T.plgAllRows(S.T.PLG().entries).find(r => r.code === 'P2' && r.fabric === 'Cambric');
    S.T.plgOpenReturn(row); const ret = S.dialogs.pop();
    ok('Return to store: no reason = refused, nothing saved', /Say why the cloth/.test(await ret.onSave({ date: TODAY, qty: '5', reason: '  ' })) && S.T.plgRowOfKey(row.key).sent === 40);
    ok('Return to store: more than is free is refused with the core\'s sentence', /Only 40 pcs free/.test(await ret.onSave({ date: TODAY, qty: '90', reason: 'defect' })));
    ok('Return to store: 5 pcs with a reason is saved; 35 left', (await ret.onSave({ date: TODAY, qty: '5', reason: 'defect' })) === '' && S.T.plgRowOfKey(row.key).sent === 35);
    ok('its dialog goes back to the movements when cancelled', typeof ret.onCancel === 'function');
    S.T.plgOpenAdjust(S.T.plgRowOfKey(row.key)); const adj = S.dialogs.pop();
    ok('Correction: no reason = refused', /Say why the count/.test(await adj.onSave({ date: TODAY, qty: '2', reason: '' })));
    ok('Correction: 0 is refused; +3 with a reason is saved (38 sent)', /more than zero/.test(await adj.onSave({ date: TODAY, qty: '0', reason: 'recount' })) && (await adj.onSave({ date: TODAY, qty: '3', reason: 'recount' })) === '' && S.T.plgRowOfKey(row.key).sent === 38);
    const fix = Object.values(S.w.nodes['pt_printerLedger/byPrinter/P2'].moves).find(m => m.type === 'adjustment');
    S.T.plgOpenVoid(S.T.plgRowOfKey(row.key), fix); const vd = S.dialogs.pop();
    ok('Void: no reason = refused, the entry stays', /Say why this entry is voided/.test(await vd.onSave({ why: ' ' })) && !S.w.nodes['pt_printerLedger/byPrinter/P2'].moves[fix.id].void);
    ok('Void: with a reason it is voided and 35 are left', (await vd.onSave({ why: 'counted wrong' })) === '' && S.w.nodes['pt_printerLedger/byPrinter/P2'].moves[fix.id].void.why === 'counted wrong' && S.T.plgRowOfKey(row.key).sent === 35);
    const recv = Object.values(S.w.nodes['pt_printerLedger/byPrinter/P1'].moves).find(m => m.id === 'R1');
    S.T.plgOpenVoid(S.T.plgRowOfKey(S.T.plgAllRows(S.T.PLG().entries).find(r => r.code === 'P1' && r.sizeKey === '60×90').key), recv);
    ok('Void of a receipt that a challan rests on is refused in words, nothing changes', /cannot be voided while challans/.test(await S.dialogs.pop().onSave({ why: 'oops' })) && !S.w.nodes['pt_printerLedger/byPrinter/P1'].moves.R1.void);

    const viewer = load({ me: { admin: false, email: 'v@x', tabs: ['pled'] } }); viewer.T.plgOpen(); await settle();
    const vrow = viewer.T.plgAllRows(viewer.T.PLG().entries).find(r => r.code === 'P2');
    viewer.T.plgOpenReturn(vrow); const vret = viewer.dialogs.pop();
    ok('a view-only user who calls Return anyway is refused by the action itself', /do not have the right/.test(await vret.onSave({ date: TODAY, qty: '1', reason: 'x' })) && viewer.asked.length === 0);
    viewer.T.plgOpenAdd(); ok('…and Add entry refuses too', /do not have the right/.test(await viewer.dialogs.pop().onSave(good)));
    viewer.T.plgOpenVoid(vrow, Object.values(viewer.w.nodes['pt_printerLedger/byPrinter/P2'].moves)[0]); ok('…and Void', /do not have the right/.test(await viewer.dialogs.pop().onSave({ why: 'x' })));
    ok('nothing of that reached the book', Object.keys(viewer.w.nodes['pt_printerLedger/byPrinter/P2'].moves).length === 2);
  }
  console.log('== what became of a set-aside, shown in the pop-up and in Excel (4 Dec review) ==');
  {
    const g = load({}); g.w.nodes['pt_vendorChallans/P1'] = { C1: { kind: 'held', no: 'C1', received: { at: '2026-12-04T09:00:00Z', by: 'p1@x' } }, C2: { kind: 'held', no: 'C2', cancelled: { at: 'x', why: 'wrong printer' } } };
    g.T.plgOpen(); await settle();
    const status = (id) => g.T.plgExcelData(g.T.plgAllRows(g.T.PLG().entries), g.T.PLG().entries).movements.find(r => r[1] === id)[12];
    ok('a set-aside whose copy says Received shows "Received by the printer on <day>"', status('A1') === 'Received by the printer on 2026-12-04', status('A1'));
    ok('a set-aside on a cancelled challan shows it is set free', status('A2') === 'Challan cancelled — set free', status('A2'));
    ok('a receipt shows nothing in Status, a voided one still says Voided', status('R1') === '' && /Voided/.test(status('R5')));
    g.w.nodes['pt_vendorChallans/P1'].C2.received = { at: '2026-12-04T10:00:00Z' }; await g.T.plgRefresh();
    ok('a copy received AND cancelled shows as a conflict, never as quietly freed', /^Conflict: received AND cancelled/.test(status('A2')), status('A2'));
    g.w.nodes['pt_vendorChallans/P1'] = {}; await g.T.plgRefresh();
    ok('no copy at the printer: "Challan not at the printer"', status('A1') === 'Challan not at the printer');
    g.w.nodes['pt_vendorChallans/P1'] = { C1: { kind: 'held', no: 'C1' } }; await g.T.plgRefresh();
    ok('a copy nobody has pressed yet: "Waiting for the printer to press Received"', status('A1') === 'Waiting for the printer to press Received');
    const row = g.T.plgAllRows(g.T.PLG().entries).find(r => r.code === 'P1' && r.fabric === 'Cambric' && r.sizeKey === '60×90');
    g.T.plgOpenHistory(row.key);
    ok('the movements pop-up says it too', /Waiting for the printer to press Received/.test(g.dialogs.pop().html));
  }
  console.log('\n== hand entries say they write the ledger only (4 Dec review) ==');
  {
    const S = load({}); S.T.plgOpen(); await settle();
    S.T.plgOpenAdd(); const add = S.dialogs.pop();
    ok('Add entry: no Greige Desk or Store entry is made, and the dialog says so', /Printer Ledger/.test(add.note) && /No Greige Desk or Store entry is made/.test(add.note), add.note);
    const row = S.T.plgAllRows(S.T.PLG().entries).find(r => r.code === 'P2' && r.fabric === 'Cambric');
    S.T.plgOpenReturn(row); const ret = S.dialogs.pop();
    ok('Return to store: says the shelf is not put back by this, to do it there', /put the cloth back on the shelf there yourself/.test(ret.note), ret.note);
    S.T.plgOpenAdjust(row); const adj = S.dialogs.pop();
    ok('Adjust: says only the ledger count changes', /only corrects the count in the Printer Ledger/.test(adj.note), adj.note);
    await ret.onSave({ date: TODAY, qty: '1', reason: 'defect' });
    ok('the confirm box before saving says it too', /No Greige Desk or Store entry is made/.test(S.asked[S.asked.length - 1]), S.asked[S.asked.length - 1]);
    ok('the page header and RULES-FOR-RAVI.md say plainly that the rules do not enforce pledadd / pledfix', /are kept by THIS PAGE/.test(screenSrc) && /do \*\*not\*\* enforce/.test(fs.readFileSync(path.join(APP, '..', '..', 'docs', 'printer-ledger', 'RULES-FOR-RAVI.md'), 'utf8')));
  }
  console.log('\n== an opening list saved only in part says how far it got (4 Dec review) ==');
  {
    const grid = [['Fabric Name', 'Size', 'Average', 'Stock', 'Sanganer Prints', 'Bagru Block'], ['Cambric', '60*90', '2.5', '5', '12', '7']];
    const g = load({ grid }); g.T.plgOpen(); await settle();
    await g.T.plgReadOpening({ name: 'open.xlsx', arrayBuffer: async () => new ArrayBuffer(1) });
    const dlg = g.dialogs.pop(), cas = g.ctx.ptCas;
    g.ctx.ptCas = async (p, e, n) => { if (/byPrinter\/P2/.test(p)) throw new Error('network down'); return cas(p, e, n); };
    const said = await dlg.onSave();
    ok('Sanganer saved, Bagru did not: the words say 1 of 2 printers saved, not "Not saved"', /^1 of 2 printers saved before it stopped/.test(said) && !/^Not saved/.test(said), said);
    ok('…and the page shows what did get saved', !!g.w.nodes['pt_printerLedger/byPrinter/P1'].moves['OPEN-P1-CAMBRIC-60×90-pcs']);
    const other = load({ grid }); other.T.plgOpen(); await settle();
    await other.T.plgReadOpening({ name: 'open.xlsx', arrayBuffer: async () => new ArrayBuffer(1) });
    const d2 = other.dialogs.pop(), cas2 = other.ctx.ptCas;
    other.ctx.ptCas = async (p, e, n) => { if (/byPrinter\/P1/.test(p)) throw new Error('rule refused'); return cas2(p, e, n); };
    ok('a failure on the very first printer says 0 of 2 printers saved', /^0 of 2 printers saved/.test(await d2.onSave()));
  }
  console.log('== the three rights are listed wherever a right is listed, and no fourth one that nothing checks ==');
  {
    const lists = ['core/access-design.js', 'core/access-host.js', 'core/auth.js', 'core/setup.js', 'core/friendly.js'];
    ok('pled, pledadd and pledfix are in all five lists', lists.every(f => ['pled', 'pledadd', 'pledfix'].every(r => read(f).includes(r))));
    ok('pledalloc (a right nothing ever checked) is in none of them, nor in the notes of the ledger files', lists.concat('inventory/printer-ledger.js', 'inventory/printer-ledger-core.js').every(f => !read(f).includes('pledalloc')));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('  FAIL threw ' + (e.stack || e)); process.exit(1); });
