/* OPENING CUT STOCK (Ravi, 3 Dec): the cut pieces on our shelf, loaded from the store's stock sheet into the Greige Desk's Cut to size column.
 *   - the sheet's "Stock" column of the width groups (62", 72" ...) is read; the printer columns (bagru, Ar Textile) are not
 *   - the fabric is "Sheeting " + the width, the size is the row's size; '-' and blank rows are skipped; the other groups (metres, Duck, Runner) are ignored
 *   - a round size (60-R) is NOT loaded and is counted on its own; a fabric not in Master data, a width wider than the cloth,
 *     an odd number or the same size twice is a problem and stops the load
 *   - loading puts the pieces in Cut to size and does NOT touch RFD on the shelf (the cloth was cut before counting began)
 *   - loading the same sheet twice adds nothing; only an admin may load
 *   - a later send of cut pieces to a printer takes these pieces, oldest lot first
 * Loads the real greige-desk.js and opening-cut-stock.js (with the Printer Ledger's sheet helpers) over a fake database. Made-up data only.
 *   node tests/opening-cut-stock-test.js
 *   GD_FILE=<broken greige-desk.js> OCS_FILE=<broken opening-cut-stock.js> node tests/opening-cut-stock-test.js   (must FAIL: the teeth runs) */
const fs = require('fs'), vm = require('vm'), path = require('path');
const APP = path.join(__dirname, '..', 'src', 'app');
const DESK = process.env.GD_FILE ? path.resolve(process.env.GD_FILE) : path.join(APP, 'flow', 'greige-desk.js');
const OCS = process.env.OCS_FILE ? path.resolve(process.env.OCS_FILE) : path.join(APP, 'inventory', 'opening-cut-stock.js');
let pass = 0, fail = 0;
const ok = (name, cond, info) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (info ? ' -- ' + info : '')); } };
const throwsLike = async (fn, re) => { try { await fn(); return false; } catch (e) { return re.test(e.message); } };

/* ---- a fake database that answers like the real one: reads, patches, and compare-and-set ---- */
const LOT = 'OPENING-2026-12-03';
const db = {};
const walk = (p, make) => p.split('/').reduce((n, k) => (n == null ? null : (n[k] == null && make ? (n[k] = {}) : n[k])), db);
const get = p => { const v = walk(p, false); return v === undefined ? null : JSON.parse(JSON.stringify(v)); };
const put = (p, v) => { const ks = p.split('/'), last = ks.pop(); const at = ks.length ? walk(ks.join('/'), true) : db; if (v === null) delete at[last]; else at[last] = JSON.parse(JSON.stringify(v)); };
let casWrites = 0;

/* ---- a fake page: every element the desk asks for is a stand-in ---- */
const stub = () => { const cls = new Set(); return { value: '', textContent: '', innerHTML: '', className: '', hidden: false, classList: { add: c => cls.add(c), remove: c => cls.delete(c), toggle: () => {}, has: c => cls.has(c) }, setAttribute() {}, getAttribute: () => null }; };
const els = {};
const root = { getElementById: id => els[id] || (els[id] = stub()), querySelector: () => null, querySelectorAll: () => [], addEventListener() {} };

const NAMES = ['ctsOf', 'ctsLotsLeft', 'ctsSentRows', 'invAll', 'invCutCell', 'renderLedger', 'fabLots', 'fabFlowRows', 'fabShelfLedger', 'gdRfdShelf', 'ctsWaiting', 'invDetail', 'dashAlerts', 'rrPending'];
function world(keepDatabase) {
  if (!keepDatabase) { Object.keys(db).forEach(k => delete db[k]); casWrites = 0; }
  const code = fs.readFileSync(DESK, 'utf8');
  const rootLine = '  var GD_ROOT = null;', anchor = '  return { open: open,';
  if (code.split(rootLine).length !== 2 || code.split(anchor).length !== 2) throw new Error('greige-desk.js: the GD_ROOT line or the closing "return { open" line moved; update this test');
  const exposed = NAMES.map(n => n + ': typeof ' + n + ' === "function" ? ' + n + ' : null').join(', ');
  const opened = code.replace(rootLine, '  var GD_ROOT = globalThis.__ROOT;').replace(anchor, '  globalThis.__GDT = { ' + exposed + ', getDB: function () { return DB; } };\n' + anchor);
  const ctx = { console, window: { document: {} }, __ROOT: root, setTimeout: () => 0, clearTimeout: () => {}, ME: { email: 'ravi@test', name: 'Ravi', admin: true },
    esc: s => String(s == null ? '' : s).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c])), nf: v => (v == null || v === '' ? '' : Number(v).toLocaleString('en-US')),
    ptGet: async p => get(p),
    ptPatch: async patch => { Object.keys(patch).forEach(k => put(k, patch[k])); },
    ptPut: async () => {},
    ptCas: async (p, expect, next) => { if (JSON.stringify(get(p)) !== JSON.stringify(expect == null ? null : expect)) return 'changed'; put(p, next); casWrites++; return ''; },
    pslSlot: () => '', pslFill: () => {}, flowSayBox: async () => true, ptOpenDialog: cfg => { ctx.__dialog = cfg; }, pkReadXlsx: async () => sheetOnTheTable };
  vm.createContext(ctx);
  vm.runInContext(opened, ctx);   // defines the real GD
  vm.runInContext([path.join(APP, 'inventory', 'printer-ledger-core.js'), path.join(APP, 'inventory', 'printer-ledger-import.js'), OCS].map(f => fs.readFileSync(f, 'utf8')).join('\n')
    + '\n;globalThis.__OCS = { ocsRowsFromGrid, ocsCheckLines, ocsDryRun, ocsSave, ocsDryRunHtml, ocsId, ocsRead };', ctx);
  ctx.__GDT.OCS = ctx.__OCS; ctx.__GDT.ctx = ctx; ctx.__GDT.GD = vm.runInContext('GD', ctx);
  return ctx.__GDT;
}

/* ---- the made-up sheet: same layout as the store's, invented numbers ---- */
const HEAD = [null, 'Fabric Name', 'Size', 'Average', 'Stock', 'bagru', 'Ar Textile', 'Total'];
const SHEET = () => [[null, null, null, null, null, null, null, null], HEAD.slice(),
  [null, '62"', '60*90', 2.36, 40, 200, 95, null],
  [null, null, '60*108', 2.9, '-', 7, 7, null],
  [null, null, '60-R', 1.6, 25, 120, '-', null],
  [null, null, '62*90', 2.4, 12, 999, null, null],
  [null, null, null, null, null, '-', '-', null],
  [null, '72"', '72*90', 2.7, 30, 5, 5, null],
  [null, 'Sheeting', '62"', '-', 7238, 150, 575, null],
  [null, null, '72"', '-', 5555, '-', '-', null],
  [null, 'Voil', '92"', '-', 13246, 1250, '-', null],
  [null, 'Duck', null, null, 1217, '-', '-', null],
  [null, 'Runner', '16*90', null, 5, null, 1, null]];
const MASTER = [{ rfd: 'Sheeting 62"', greige: 'Greige Sheeting 70', rfdWidth: 62, active: true }, { rfd: 'Sheeting 72"', greige: 'Greige Sheeting 80', rfdWidth: 72, active: true }];
const F62 = 'Sheeting 62"';
const text = html => String(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const shelfRow = { id: 'o1', date: '2026-11-01', lot: 'LOT-001', fabricType: F62, txnType: 'OPENING_RFD', qty: 1000, party: '', bill: '', orderNo: '', done: false };
const stored = fab => { const o = {}; fab.forEach(r => { o[r.id] = r; }); return o; };
/** A desk of the made-up masters, with RFD on the shelf, read through the real loader. */
async function openDesk(admin, master) {
  const G = world();
  put('pt_gdTest', { mst: master || MASTER, ven: [], co: { name: 'Test' }, fab: stored([shelfRow]) });
  G.ctx.ME = admin === false ? { email: 'store@test', name: 'Store', admin: false, tabs: ['gdesk', 'gdledit'] } : { email: 'ravi@test', name: 'Ravi', admin: true };
  await G.GD.ensure();
  return G;
}
let sheetOnTheTable = null;   // the fake pkReadXlsx hands back the grid of the file last picked
const sheetFile = grid => { sheetOnTheTable = grid; return { name: 'new_2.xlsx', arrayBuffer: async () => new ArrayBuffer(0) }; };
const row = (G, fabric) => G.invAll().filter(r => r.fabric === fabric)[0];

(async () => {
  console.log('== reading the sheet ==');
  let G = await openDesk(); const O = G.OCS;
  const sheet = O.ocsRowsFromGrid(SHEET());
  ok('no problems on a good sheet', sheet.problems.length === 0, sheet.problems.join(' | '));
  ok('3 cut sizes: 60x90 (40) and 62x90 (12) of Sheeting 62", 72x90 (30) of Sheeting 72"', sheet.rows.length === 3
    && sheet.rows.map(r => `${r.fabric}|${r.w}|${r.l}|${r.pcs}`).join() === 'Sheeting 62"|60|90|40,Sheeting 62"|62|90|12,Sheeting 72"|72|90|30', JSON.stringify(sheet.rows));
  ok('the group name carries down to the rows under it (60*108 and 62*90 are 62")', sheet.rows.filter(r => r.fabric === F62).length === 2);
  ok('the printer columns are not read: none of 200, 95, 999, 120 turns up as pieces', !sheet.rows.some(r => [200, 95, 999, 120, 5, 7].includes(r.pcs)));
  ok('a row with "-" in Stock is skipped (60*108), counted once', sheet.skipped === 1, String(sheet.skipped));
  ok('the width-only rows and the other groups are ignored: 7238, 5555, 13246, 1217 and the Runner 5 are nowhere', !sheet.rows.some(r => [7238, 5555, 13246, 1217].includes(r.pcs)) && sheet.rounds.length === 1);
  ok('the round size 60-R is set aside with its pieces, not loaded', sheet.rounds[0].size === '60-R' && sheet.rounds[0].pcs === 25 && !sheet.rows.some(r => r.pcs === 25));

  console.log('== problems stop the load ==');
  const bad = (change, re) => { const g = SHEET(); change(g); const r = O.ocsRowsFromGrid(g); return r.problems.some(p => re.test(p)); };
  ok('Stock that is not a number is a problem naming the row', bad(g => { g[2][4] = 'abc'; }, /Row 3 .*"abc" under Stock is not a number/));
  ok('half a piece is a problem', bad(g => { g[2][4] = 2.5; }, /not a whole number/));
  ok('pieces with no size is a problem', bad(g => { g[3][2] = null; g[3][4] = 5; }, /pieces in Stock but no size/));
  ok('a size it cannot read is a problem', bad(g => { g[2][2] = 'big'; }, /size "big" cannot be read/));
  ok('no heading row is a problem', O.ocsRowsFromGrid([[null, 'x']]).problems[0] === 'The sheet has no "Fabric Name | Size" heading row.');
  ok('no Stock column is a problem', O.ocsRowsFromGrid([[null, 'Fabric Name', 'Size']]).problems[0] === 'The sheet has no "Stock" column.');
  const look = { rfdName: n => (n === 'Sheeting 58"' ? '' : n.replace(/^sheeting/, 'Sheeting')), widthOf: n => (n === 'Sheeting 72"' ? 72 : 62) };
  const checked = O.ocsCheckLines([{ rowNo: 3, fabric: 'Sheeting 58"', w: 55, l: 90, pcs: 1 }, { rowNo: 4, fabric: F62, w: 70, l: 90, pcs: 1 }, { rowNo: 5, fabric: F62, w: 90, l: 60, pcs: 4 },
    { rowNo: 6, fabric: F62, w: 60, l: 90, pcs: 2 }, { rowNo: 7, fabric: F62, w: 60, l: 90, pcs: 3 }], look);
  ok('a fabric not in Master data is a problem', checked.problems.some(p => /Row 3 .*"Sheeting 58"" is not in the Master data/.test(p)));
  ok('a piece wider than the cloth is a problem', checked.problems.some(p => /Row 4 .*62" wide, a 70" piece is wider than the cloth/.test(p)));
  ok('90*60 on 62" cloth is read as 60 wide, 90 long', checked.rows.some(r => r.rowNo === 5 && r.w === 60 && r.l === 90));
  ok('the same fabric and size twice is a problem (rows 5 and 6 are both 60x90 on 62")', checked.problems.some(p => /Row 6 .*appears twice/.test(p)) && checked.problems.some(p => /Row 7 .*appears twice/.test(p)));
  ok('ids are stable and path-safe, and the inch mark of the Master spelling is not in them: OPEN-CUT-SHEETING-62-60X90', O.ocsId({ fabric: F62, w: 60, l: 90 }) === 'OPEN-CUT-SHEETING-62-60X90', O.ocsId({ fabric: F62, w: 60, l: 90 }));
  ok('Sheeting 58 and Sheeting 58" (Master adds the inch mark later) are one id, so a reload cannot load the stock twice', O.ocsId({ fabric: 'Sheeting 58', w: 55, l: 90 }) === O.ocsId({ fabric: 'Sheeting 58"', w: 55, l: 90 }) && O.ocsId({ fabric: 'sheeting  58', w: 55, l: 90 }) === O.ocsId({ fabric: 'Sheeting 58', w: 55, l: 90 }));

  console.log('== the dry run writes nothing ==');
  const dry = await O.ocsDryRun(SHEET());
  ok('3 sizes, 82 pcs, all new; 1 round (25 pcs) not loaded; 1 skipped', dry.counts.rows === 3 && dry.counts.pcs === 82 && dry.counts.fresh === 3 && dry.counts.rounds === 1 && dry.counts.roundPcs === 25 && dry.skipped === 1 && dry.problems.length === 0, JSON.stringify(dry.counts));
  ok('nothing was written', casWrites === 0 && Object.keys(get('pt_gdTest/fab')).length === 1);
  const html = text(O.ocsDryRunHtml(dry));
  ok('the dialog says the counts, the lot, the round sizes set aside, and that nothing is saved yet', /3 cut sizes with 82 pcs/.test(html) && /OPENING-2026-12-03/.test(html) && /Not loaded: round sizes \(1 rows, 25 pcs\)/.test(html) && /Nothing is saved yet/.test(html), html);
  const hostile = SHEET(); hostile[2][2] = '<img src=x onerror=alert(1)>';
  const hot = O.ocsDryRunHtml(await O.ocsDryRun(hostile));
  ok('a hostile text from the sheet is shown as text: no tag survives into the dialog', !/<img/i.test(hot) && /&lt;img src=x/.test(hot), hot.slice(0, 200));
  const wide = await O.ocsDryRun(SHEET().concat([[null, '58"', '58*90', 2, 4, null, null, null]]));
  ok('a fabric Master does not list but that ends in its width (Sheeting 58) loads as written, without the inch mark', wide.problems.length === 0 && wide.rows.some(r => r.fabric === 'Sheeting 58' && r.pcs === 4), wide.problems.join('|'));
  ok('a piece wider than that cloth is still refused (width 58 from the name)', (await O.ocsDryRun(SHEET().concat([[null, '58"', '70*90', 2, 4, null, null, null]]))).problems.some(p => /58" wide/.test(p)));
  const unknown = await O.ocsDryRun(SHEET().concat([[null, '58"', '58*90', 2, 'four', null, null, null]]));   // a Stock that is not a number blocks the whole load
  ok('a Stock that is not a number is shown as a problem, with the whole load blocked', unknown.problems.some(p => /not a number/.test(p)), unknown.problems.join('|'));
  ok('with a problem standing, saving is refused and nothing is written', await throwsLike(() => O.ocsSave(unknown), /problem\(s\); nothing was saved/) && casWrites === 0);
  ok('only an admin may read the sheet for loading', await (async () => { const g = await openDesk(false); return throwsLike(() => g.OCS.ocsDryRun(SHEET()), /Only an admin/); })());
  ok('…and only an admin may save through the desk', await (async () => { const g = await openDesk(false); return throwsLike(() => g.GD.openingCutSave([]), /Only an admin/); })());

  console.log('== loading: pieces appear, RFD on the shelf does not move ==');
  G = await openDesk(); const before = row(G, F62), shelfBefore = G.gdRfdShelf(F62);
  ok('before: RFD on shelf 1,000, no cut pieces', before.inStoreRfd === 1000 && before.cut.leftPcs === 0 && shelfBefore === 1000);
  const added = await G.OCS.ocsSave(await G.OCS.ocsDryRun(SHEET()));
  ok('3 lines are added, each one compare-and-set write', added.added === 3 && added.already === 0 && casWrites === 3);
  const saved = Object.values(get('pt_gdTest/fab')).filter(r => r.txnType === 'OPENING_CUT');
  const one = saved.find(r => r.size.l === 90 && r.size.w === 60);
  ok('a ledger row: OPENING_CUT, cut to size, in the opening lot, dated 3 Dec, approved by the admin, metres = pcs × length × 0.0254',
    saved.length === 3 && one.txnType === 'OPENING_CUT' && one.cutToSize === true && one.lot === LOT && one.date === '2026-12-03' && one.fabricType === F62 && one.pcs === 40
    && one.qty === 91.44 && one.approval.status === 'approved' && one.approval.by === 'Ravi' && /^\d{4}-\d\d-\d\dT/.test(one.approval.at) && one.by === 'Ravi', JSON.stringify(one));
  const after = row(G, F62);
  ok('RFD on shelf is UNCHANGED: 1,000 m', after.inStoreRfd === 1000 && G.gdRfdShelf(F62) === 1000 && G.fabFlowRows(G.getDB().fab).filter(e => e.fabricType === F62)[0].rfdOut === 0, JSON.stringify([after.inStoreRfd, G.gdRfdShelf(F62)]));
  const cell = text(G.invCutCell(after));
  ok('the Cut to size cell shows 52 pcs and 118.87 m for Sheeting 62"', after.cut.leftPcs === 52 && /52 pcs/.test(cell) && /118\.87 m/.test(cell), cell);
  ok('Sheeting 72" has a line of its own with 30 pcs (72 × 90 → 58.52 m), though it holds no cloth', row(G, 'Sheeting 72"').cut.leftPcs === 30 && /30 pcs/.test(text(G.invCutCell(row(G, 'Sheeting 72"')))));
  ok('the Total is the shelf plus the cut metres (1,000 + 118.87)', Math.abs(after.owned - 1118.87) < 1e-6, String(after.owned));
  ok('nothing waits for approval and nothing is in the approval lists', G.ctsWaiting().length === 0 && G.rrPending().length === 0 && after.cut.waiting === 0 && !G.dashAlerts().some(a => a.tag === 'Approve'));
  ok('the opening lot is not a lot of cloth: no lot of that name in the lots', !G.fabLots(G.getDB().fab).some(l => l.lot === LOT));
  ok('the RFD stock history closes on the same 1,000 and has no opening-cut line', (p => p.closing === 1000 && p.lines.length === 1)(G.fabShelfLedger(G.getDB().fab, F62, 'rfd', '', '')));
  const ledger = text(G.renderLedger());
  ok('the movement cell reads "Opening cut stock" (the label, not just the remark); pieces and size, no approval wait', />Opening cut stock<\/span>/.test(G.renderLedger()) && /40 pcs of 60 × 90/.test(ledger) && /approved by Ravi/.test(ledger) && !/Waiting for approval ·/.test(ledger));
  ok('the ledger row cannot be edited (its size and approval would be lost)', !/data-edit="OPEN-CUT-/.test(G.renderLedger()));
  ok('the drop-down lists the size, what was cut and what is left, with a Send to printer button', (h => /60 × 90/.test(h) && /40 pcs/.test(h) && /data-ctssend/.test(h))(G.invDetail(after, 'cut')));

  console.log('== loading the same sheet again adds nothing ==');
  const again = await G.OCS.ocsDryRun(SHEET());
  ok('the dry run says all 3 are already loaded: 0 new', again.counts.fresh === 0 && again.counts.rows === 3, JSON.stringify(again.counts));
  {
    /* the 14 lines loaded on 3 Dec carry the old id (…-62IN-…): the new id must still find them */
    const fab = get('pt_gdTest/fab'), old = {};
    Object.keys(fab).forEach(k => { const id = /^OPEN-CUT-/.test(k) ? k.replace(/-(\d+)-/, '-$1IN-') : k; old[id] = Object.assign({}, fab[k], { id }); });
    put('pt_gdTest/fab', old);
    const g = world(true); await g.GD.ensure();
    const legacy = await g.OCS.ocsDryRun(SHEET());
    ok('lines already loaded under the old inch-mark id are still found: 0 new, nothing loaded twice', Object.keys(old).some(k => /62IN/.test(k)) && legacy.counts.fresh === 0 && legacy.counts.rows === 3, JSON.stringify(legacy.counts) + Object.keys(old).join());
  }
  ok('pressing Save on it adds 0 and writes nothing', (await G.OCS.ocsSave(again)).added === 0 && casWrites === 3 && Object.values(get('pt_gdTest/fab')).filter(r => r.txnType === 'OPENING_CUT').length === 3);
  ok('a second screen holding an old copy of the dry run adds nothing either (ids already there)', (await G.OCS.ocsSave(dry)).added === 0 && casWrites === 3 && G.getDB().fab.filter(r => r.txnType === 'OPENING_CUT').length === 3);
  ok('the rows come back from the database for another PC (a fresh read finds the 3)', await (async () => { const g = world(true); g.ctx.ME = { name: 'Ravi', email: 'r@t', admin: true }; await g.GD.ensure(); return g.GD.openingCutHeld().length === 3; })());

  console.log('== sending cut pieces to a printer takes these pieces, oldest lot first ==');
  G = await openDesk(); await G.OCS.ocsSave(await G.OCS.ocsDryRun(SHEET()));
  G.getDB().fab.push({ id: 'cut2', date: '2026-12-05', lot: 'LOT-001', fabricType: F62, txnType: 'ISSUE_TO_CUTTING', qty: 22.86, party: 'Cutting', bill: '', orderNo: '', size: { w: 60, l: 90 }, pcs: 10, cutToSize: true,
    approval: { status: 'approved', by: 'Neha', at: '2026-12-05T05:00:00.000Z' } });
  ok('two lots hold 60 × 90 now: the opening lot (40, older) then LOT-001 (10)', JSON.stringify(G.ctsLotsLeft(F62, '60×90')) === JSON.stringify([{ lot: LOT, left: 40 }, { lot: 'LOT-001', left: 10 }]), JSON.stringify(G.ctsLotsLeft(F62, '60×90')));
  const z = G.ctsOf(F62).sizes.filter(s => s.key === '60×90')[0];
  const sent = G.ctsSentRows(F62, z, 45, 'Printer One', 'CH-1');
  ok('45 pieces go: 40 from the opening lot, then 5 from LOT-001', sent.length === 2 && sent[0].lot === LOT && sent[0].pcs === 40 && sent[1].lot === 'LOT-001' && sent[1].pcs === 5 && sent.every(r => r.txnType === 'CUT_TO_PRINTER'));
  sent.forEach(r => G.getDB().fab.push(r));
  ok('afterwards the opening pieces are used up and 5 remain in LOT-001; 60 × 90 left = 5', JSON.stringify(G.ctsLotsLeft(F62, '60×90')) === JSON.stringify([{ lot: 'LOT-001', left: 5 }]) && G.ctsOf(F62).sizes.filter(s => s.key === '60×90')[0].left === 5);
  ok('the pieces sent make no lot, and RFD on the shelf is still 1,000 − 22.86', G.fabLots(G.getDB().fab).every(l => l.lot !== LOT) && Math.abs(G.gdRfdShelf(F62) - 977.14) < 1e-6, String(G.gdRfdShelf(F62)));

  console.log('== a save that stops half way, and the Master spelling ==');
  await (async () => {
    const g = await openDesk(), res = await g.OCS.ocsDryRun(SHEET()); let n = 0; const real = g.ctx.ptCas;
    g.ctx.ptCas = async (...a) => { if (++n === 2) throw new Error('network down'); return real(...a); };
    const msg = await g.OCS.ocsSave(res).then(() => '', e => e.message);
    ok('the failure says how many were saved, and to press Load again', msg === '1 of 3 lines were saved before the database stopped (network down). Press Load again to save the rest; lines already saved are skipped.', msg);
    ok('the one line saved before the stop is in the desk and the database', g.GD.openingCutHeld().length === 1 && Object.keys(get('pt_gdTest/fab')).filter(k => k.startsWith('OPEN-CUT-')).length === 1);
    g.ctx.ptCas = real; const again = await g.OCS.ocsDryRun(SHEET());
    ok('the dry run now counts 2 new and 1 already there', again.counts.fresh === 2 && again.counts.rows === 3);
    const done = await g.OCS.ocsSave(again);
    ok('pressing Load again writes only the rest: 2 more, 3 in all', done.added === 2 && Object.keys(get('pt_gdTest/fab')).filter(k => k.startsWith('OPEN-CUT-')).length === 3);
    const rival = await openDesk(); const res2 = await rival.OCS.ocsDryRun(SHEET());
    put('pt_gdTest/fab/' + res2.fresh[0].id, { id: res2.fresh[0].id, txnType: 'OPENING_CUT' });   // another PC got there between the dry run and the save
    const d2 = await rival.OCS.ocsSave(res2);
    ok('a line another PC wrote first is counted as already there, not added', d2.added === 2 && d2.already === 1, JSON.stringify(d2));
    const plain = await (await openDesk()).OCS.ocsDryRun(SHEET());
    const sp = await openDesk(true, [{ rfd: 'SHEETING 62"', greige: 'G', rfdWidth: 62, active: true }, MASTER[1]]), spelt = await sp.OCS.ocsDryRun(SHEET());
    ok('lines are saved under the Master spelling (SHEETING 62"), and the ids are the same for the same file', spelt.rows[0].fabric === 'SHEETING 62"' && spelt.rows[0].id === plain.rows[0].id && spelt.rows.length === 3, JSON.stringify(spelt.rows[0]));
  })();

  console.log('== the screen: the dialog and the Save button ==');
  await (async () => {
    const full = await openDesk(); await full.OCS.ocsSave(await full.OCS.ocsDryRun(SHEET()));
    await full.OCS.ocsRead(sheetFile(SHEET()));
    const none = full.ctx.__dialog, g = await openDesk(); await g.OCS.ocsRead(sheetFile(SHEET()));
    ok('the dialog offers no Load button when nothing is new, and "Load 3 rows" when there is', none.onSave === null && g.ctx.__dialog.saveLabel === 'Load 3 rows' && typeof g.ctx.__dialog.onSave === 'function');
    const res = await g.OCS.ocsDryRun(SHEET()), first = g.OCS.ocsSave(res);
    const refused = await throwsLike(() => g.OCS.ocsSave(res), /Still saving/); await first;
    ok('two presses at once: the second is refused while the first is saving', refused && casWrites === 3);
  })();

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
