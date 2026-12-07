/* FABRIC ALREADY AT THE PRINTER, in the "Send to printers" window (Ravi, 3 Dec).
 *   - each line shows what its printer holds of that fabric and size ("At printer"), read once when the window opens
 *   - "Use fabric at printer": a line takes what the printer holds; holds 8, needs 10 -> 8 from printer, 2 from shelf
 *   - never more than is free is set aside, also when two lines share the same printer stock
 *   - Yes: the fabric is set aside first (AL-<challan>-<line>), then a HELD challan is made under that number; the rest goes the normal way
 *   - a challan that fails after the set-aside is released again (RL-..., "challan not made"), in words
 *   - pressing twice gives one result; with the switch OFF the window is as before
 *   - a held challan takes no shelf metres and is never in transit; its copy at the printer shows in the portal with Received
 * Loads the real flow-challan.js, flow-cutpiece.js, printer-ledger-core.js and printer-cloth.js with small fakes. Made-up printers only.
 *   node tests/printer-ledger-card-test.js
 *   PLC_FILE=<broken flow-challan.js> node tests/printer-ledger-card-test.js   (must FAIL: the teeth run) */
const fs = require('fs'), vm = require('vm'), path = require('path');
const APP = path.join(__dirname, '..', 'src', 'app');
const read = (env, rel) => fs.readFileSync(process.env[env] ? path.resolve(process.env[env]) : path.join(APP, rel), 'utf8');
let pass = 0, fail = 0;
const ok = (name, cond, info) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (info ? ' -- ' + info : '')); } };
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ---- the world: an in-memory Firebase (ptCas answers like the real one: '' written, 'changed' lost) and the flow's own helpers ---- */
function makeWorld(opts) {
  const db = {}, store = { flag: opts && opts.flag === false ? '0' : '1' };   // flag: false = this device says '0' (switch off)
  const walk = (p, make) => p.split('/').reduce((n, k) => (n == null ? null : (n[k] == null && make ? (n[k] = {}) : n[k])), db);
  const get = p => { const v = walk(p, false); return v === undefined ? null : JSON.parse(JSON.stringify(v)); };
  const put = (p, v) => { const ks = p.split('/'), last = ks.pop(), parent = ks.length ? walk(ks.join('/'), true) : db; parent[last] = JSON.parse(JSON.stringify(v)); };
  const world = { db, get, put, writes: [], failChallan: '', challans: [], hows: [], holds: [], store };
  const ctx = {
    console: { warn() {}, log() {}, error() {} }, ME: { email: 'store@test', admin: true },
    localStorage: { getItem: k => (k === 'printerLedgerCard' ? store.flag : null), setItem() {} },
    dToday: () => '2026-12-03', nf: n => String(+n || 0), esc, obUC: s => String(s || '').toUpperCase(),
    flowR2: n => Math.round(n * 100) / 100, flowFabKey: s => String(s || '').trim().toUpperCase(),
    flowKey: (o, s) => (String(o).toUpperCase() + '__' + String(s).toUpperCase()).replace(/[.#$\[\]\/]/g, '_'),
    GD: { parseSize: t => { const m = String(t).match(/\d+(?:\.\d+)?/g); return m && m.length === 2 ? [parseFloat(m[0]), parseFloat(m[1])] : null; },
      sizeKey: s => s.w + '×' + s.l, lineSize: x => x.r.size || '' },
    FLOW: { ch: {}, dem: {}, cloth: null }, flowMay: () => true, voAllVendors: () => [{ code: 'P1', name: 'Bagru Prints', category: 'Printer' }, { code: 'P2', name: 'Sanganer Prints', category: 'Printer' }],
    flowServerNo: async n => n, FLOW_COMPANY: 'Test Co',
    ptGet: async p => get(p), ptGetFresh: async p => { if (world.freshFails) throw new Error('read 503'); return get(p); },
    ptCas: async (p, expect, next) => { if (JSON.stringify(get(p)) !== JSON.stringify(expect == null ? null : expect)) return 'changed'; put(p, next); return ''; },
    setTimeout: () => 0, window: { document: {} }, document: undefined,
  };
  vm.createContext(ctx);
  vm.runInContext(read('PLC_FILE', 'flow/flow-challan.js') + '\n' + read('PL_FILE', 'inventory/printer-ledger-core.js') + '\n' + read('CP_FILE', 'flow/flow-cutpiece.js'), ctx);
  Object.assign(ctx, { flowRufflePrinter: () => null, flowPrintExtras: () => [], flowPoRemOf: () => 0, flowChallanPrint: () => '' });   // the flow's own, which need the whole app
  /* the challan write itself is the flow's own and tested elsewhere: here it only claims the number and records what it was asked */
  ctx.flowChallanWrite = async (ch, v, how) => {
    world.hows.push(how);
    if (world.failChallan) return world.failChallan;
    ch.no = how.reservedNo || 'RFD-202612-' + String(100 + world.challans.length);
    if (how.fromPrinterStock) ch.fromPrinterStock = true;
    world.challans.push(ch); ctx.FLOW.ch[ch.no] = ch;
    const copy = ctx.flowClothFor(ch, how);
    if (copy) put(`pt_vendorChallans/${v.code}/${ch.no}`, copy);
    return '';
  };
  ctx.flowAskBox = async () => true;
  ctx.flowCpResultOpen = () => {};
  ctx.flowCpAllot = async (fabric, lines) => { world.holds.push(lines.map(l => l.key + ':' + l.pcs)); return { no: 'cut-1', rows: lines.map(l => ({ key: l.key, sku: l.key })), said: '' }; };
  world.ctx = ctx;
  world.run = code => vm.runInContext(code, ctx);
  return world;
}

const FAB = 'Sheeting 62"', SIZE = '60×90';
const P1 = { code: 'P1', name: 'Bagru Prints' };
/** A line of the window, shaped like flowShLine's answer: a cut piece printed on its SKU, 0.25 m a piece. */
const line = (key, pcs, o) => Object.assign({ key, pcs, perPc: 0.25, metres: pcs * 0.25, printer: 'P1', printerName: 'Bagru Prints', priority: '', print: { kind: 'sku', code: key, label: 'x' }, printKey: key,
  x: { r: { orderNo: 'AMZ-1', sku: key, size: SIZE, qty: pcs }, s: { key, plan: { fabric: { name: FAB }, printer: { code: 'P1' } }, fabSent: 0, fabUnit: 'pcs' } } }, o);
/** The window's draft with these lines ticked and set to "Use fabric at printer". */
function openWindow(w, lines, o) {
  w.ctx.__lines = lines;
  w.run(`FLOW_SH = { fabric: ${JSON.stringify(FAB)}, lines: __lines, tick: new Set(__lines.map(l => l.key)), qty: {}, prn: {}, q: '', show: '', note: '', kind: 'run', plc: ${o && o.plc === false ? 'false' : 'true'}, use: new Set(${JSON.stringify((o && o.use) || lines.map(l => l.key))}), review: { note: 'n' } }; FLOW_SH`);
  return w.run('FLOW_SH');
}
/** The printer holds `pcs` pieces of the fabric and size: a receipt in its ledger. */
async function printerHolds(w, pcs, unit, sizeKey) {
  const m = w.ctx.plMove('receipt', { id: 'R-' + pcs + unit, vendor: P1, fabric: FAB, sizeKey: sizeKey === undefined ? SIZE : sizeKey, unit: unit || 'pcs', qty: pcs, date: '2026-12-02' });
  await w.ctx.plSave('P1', () => ({ add: [m] }));
}
const loadBooks = w => w.run('plcLoadBooks(' + JSON.stringify(FAB) + ')');
const moves = w => Object.values((w.get('pt_printerLedger/byPrinter/P1') || {}).moves || {});
const free = async w => w.ctx.plFreeFor(await w.ctx.plLoad('P1'), 'P1', FAB, SIZE);

(async () => {
  console.log('== At printer: what the line\'s printer holds, read once ==');
  {
    const w = makeWorld(); await printerHolds(w, 8);
    let reads = 0; const get = w.ctx.ptGet; w.ctx.ptGet = async p => { if (/printerLedger\/byPrinter/.test(p)) reads++; return get(p); };
    w.ctx.flowShLines = () => [line('A', 10), line('B', 4)];
    await loadBooks(w);
    ok('the ledger of the printer is read once for the window, not per line', reads === 1, String(reads));
    const S = openWindow(w, [line('A', 10), line('B', 4)], { use: [] });
    const html = w.run('flowShRowHtml(FLOW_SH, FLOW_SH.lines[0], [])');
    ok('the row says At printer and shows the 8 pieces held', /At printer/.test(html) && /<b>8 pcs<\/b>/.test(html), html.slice(0, 200));
    ok('the tick is labelled "Use fabric at printer" and is on', /data-pluse="A"/.test(html) && /Use fabric at printer/.test(html) && !/data-pluse="A"[^>]* disabled/.test(html));
    const none = w.run('flowShRowHtml(Object.assign({}, FLOW_SH, { lines: [] }), Object.assign({}, FLOW_SH.lines[0], { printer: "P2" }), [])');
    ok('a printer holding nothing shows "—" and the tick is off', /<b>—<\/b>/.test(none) && /data-pluse="A"[^>]* disabled/.test(none), none.slice(0, 300));
    ok('the line needing a test order cannot use it', /disabled title="A test order/.test(w.run('flowShRowHtml(FLOW_SH, Object.assign({}, FLOW_SH.lines[0], { x: Object.assign({}, FLOW_SH.lines[0].x, { r: Object.assign({}, FLOW_SH.lines[0].x.r, { __t: 1 }) }) }), [])')));
    const quiet = makeWorld(); quiet.ctx.ptGet = async () => { throw new Error('permission denied'); };
    const said = []; quiet.ctx.console = { warn: m => said.push(m), log() {}, error() {} };
    quiet.ctx.flowShLines = () => [line('A', 10)];
    await loadBooks(quiet);
    ok('the ledger cannot be read: the column falls back to "—" and the console says why', quiet.run('Object.keys(FLOW_SH_BOOKS).length') === 1 && /could not read P1/.test(said[0] || '')
      && /<b>—<\/b>/.test((openWindow(quiet, [line('A', 10)]), quiet.run('flowShRowHtml(FLOW_SH, FLOW_SH.lines[0], [])'))), said.join('|'));
  }

  console.log('\n== the split: the printer holds 8, the line needs 10 ==');
  {
    const w = makeWorld(); await printerHolds(w, 8); w.ctx.flowShLines = () => [line('A', 10)];
    await loadBooks(w); const S = openWindow(w, [line('A', 10)]);
    const c = w.run('plcCovers(FLOW_SH)').A;
    ok('8 from the printer, 2 from the shelf', c && c.printer === 8 && c.shelf === 2, JSON.stringify(c));
    ok('said in words: "8 from printer · 2 from shelf"', w.run('plcSplitText(plcCovers(FLOW_SH).A)') === '8 from printer · 2 from shelf');
    const html = w.run('(FLOW_SH.covers = plcCovers(FLOW_SH), flowShRowHtml(FLOW_SH, FLOW_SH.lines[0], []))');
    ok('the row shows the split and the shortfall in plain words', /8 from printer · 2 from shelf/.test(html) && /holds 8 of the 10 pcs needed; the other 2 come from the shelf/.test(html), html);
    const sum = w.run('(FLOW_SH.covers = plcCovers(FLOW_SH), flowShSumHtml(FLOW_SH))');
    ok('the totals bar says 8 pcs use fabric the printers hold and 2 come from the shelf', /8 pcs use fabric the printers already hold/.test(sum) && /2 pcs come from the shelf/.test(sum), sum);
    ok('the shelf metres are only for the 2 from the shelf (0.5 m, not 2.5 m)', w.run('plcShelfMetres(plcCovers(FLOW_SH), FLOW_SH.lines[0])') === 0.5);
    const parts = w.run('plcParts(plcCovers(FLOW_SH), flowShGoing(FLOW_SH))');
    ok('the line is cut in two: held 8 pcs 60×90, shelf 2 pcs', parts.held.length === 1 && parts.held[0].pcs === 8 && parts.held[0].sizeKey === SIZE && parts.shelf.length === 1 && parts.shelf[0].pcs === 2);
  }

  console.log('\n== never more than is free ==');
  {
    const w = makeWorld(); await printerHolds(w, 8); w.ctx.flowShLines = () => [line('A', 6), line('B', 6)];
    await loadBooks(w); openWindow(w, [line('A', 6), line('B', 6)]);
    const cv = w.run('plcCovers(FLOW_SH)');
    ok('two lines on the same 8 pieces: the first gets 6, the second only 2, never 12', cv.A.printer === 6 && cv.B.printer === 2 && cv.B.shelf === 4, JSON.stringify(cv));
    const w2 = makeWorld(); await printerHolds(w2, 30, 'm', ''); await w2.ctx.plSave('P1', () => ({ add: [] }));
    await w2.ctx.ptCas('pt_printerLedger/sizes/' + SIZE, null, { metresPerPc: 3, at: 'x', by: 'y' });
    w2.ctx.flowShLines = () => [line('A', 20)]; await loadBooks(w2); openWindow(w2, [line('A', 20)]);
    const m = w2.run('plcCovers(FLOW_SH)').A;
    ok('free metres count as pieces by the size\'s Average: 30 m at 3 m a piece = 10 pieces, using 30 m', m && m.viaMetres === 10 && m.metres === 30 && m.shelf === 10, JSON.stringify(m));
    const w3 = makeWorld(); await printerHolds(w3, 30, 'm', '');
    w3.ctx.flowShLines = () => [line('A', 20)]; await loadBooks(w3); openWindow(w3, [line('A', 20)]);
    const f3 = w3.run('plcCovers(FLOW_SH)').A;
    ok('metres with no size Average use the SKU master cloth per piece: 30 m at 0.25 m = 120 pieces, so 20 pieces take 5 m from the printer (Ravi, 7 Dec)', f3 && f3.printer === 20 && f3.viaMetres === 20 && f3.metres === 5 && f3.shelf === 0, JSON.stringify(f3));
    ok('and the tick is on for it', !/data-pluse="A"[^>]* disabled/.test(w3.run('flowShRowHtml(FLOW_SH, FLOW_SH.lines[0], [])')));
    const w4 = makeWorld(); await printerHolds(w4, 30, 'm', ''); w4.ctx.flowShLines = () => [line('A', 20, { perPc: 0, metres: 0 })]; await loadBooks(w4); openWindow(w4, [line('A', 20, { perPc: 0, metres: 0 })]);
    ok('no size Average and no cloth per piece on the master: metres stay metres, nothing is guessed, the tick stays off', JSON.stringify(w4.run('plcCovers(FLOW_SH)')) === '{}' && /disabled/.test(w4.run('flowShRowHtml(FLOW_SH, FLOW_SH.lines[0], [])')));
  }

  console.log('\n== running cloth (Duck, Wuffle, Voil): metres turn into pieces by the line\'s own cloth per piece ==');
  {
    /* a running line: printed on rolls (not on its SKU), counted in metres, 0.5 m a piece, and no size Average anywhere */
    const run = (key, pcs) => line(key, pcs, { perPc: 0.5, metres: pcs * 0.5, print: { kind: 'roll', code: key, label: 'x' },
      x: { r: { orderNo: 'AMZ-1', sku: key, size: '', qty: pcs }, s: { key, plan: { fabric: { name: FAB }, printer: { code: 'P1' } }, fabSent: 0, fabUnit: 'm' } } });
    const w = makeWorld(); await printerHolds(w, 500, 'm', ''); w.ctx.flowShLines = () => [run('A', 400)];
    await loadBooks(w); openWindow(w, [run('A', 400)]);
    ok('the line is running cloth, and the size has no Average', w.run('flowShKind(FLOW_SH.lines[0])') === 'run' && w.run('plAverageOf(FLOW_SH_BOOKS.P1.sizes, "")') === 0);
    ok('the tick is open although only "500 m" is held (not "holds none")', !/data-pluse="A"[^>]* disabled/.test(w.run('flowShRowHtml(FLOW_SH, FLOW_SH.lines[0], [])')));
    const c = w.run('plcCovers(FLOW_SH)').A;
    ok('400 pieces at 0.5 m need 200 m: all from the printer, 200 m set aside, none from the shelf', c && c.printer === 400 && c.shelf === 0 && c.metres === 200, JSON.stringify(c));
    const er = await w.ctx.flowShCommit();
    const al = moves(w).filter(m => m.type === 'allocate'), held = w.challans[0];
    ok('Yes: one held challan, and the metres set aside equal the challan\'s metres (200 m)', er === '' && w.challans.length === 1 && held.fromPrinterStock && al.length === 1 && al[0].unit === 'm' && al[0].qty === 200 && held.lines[0].metres === 200, er + JSON.stringify([al.map(m => m.qty), held && held.lines.map(l => l.metres)]));
    ok('300 m are still free', w.ctx.plFreeFor(await w.ctx.plLoad('P1'), 'P1', FAB, '', 0.5).metres === 300);
    const part = makeWorld(); await printerHolds(part, 50, 'm', ''); part.ctx.flowShLines = () => [run('A', 400)];
    await loadBooks(part); openWindow(part, [run('A', 400)]);
    const p = part.run('plcCovers(FLOW_SH)').A;
    ok('the printer holds only 50 m: 100 pieces from the printer, 300 from the shelf', p && p.printer === 100 && p.metres === 50 && p.shelf === 300, JSON.stringify(p));
    ok('the shelf metres are for the 300 pieces only (150 m)', part.run('plcShelfMetres(plcCovers(FLOW_SH), FLOW_SH.lines[0])') === 150);
    const cut = makeWorld(); await printerHolds(cut, 500, 'm', ''); cut.ctx.flowShLines = () => [run('A', 400)];
    await loadBooks(cut); openWindow(cut, [run('A', 400)]);
    const cc = cut.run('plcCovers(Object.assign({}, FLOW_SH, { lines: [Object.assign({}, FLOW_SH.lines[0], { print: { kind: "sku" } })] }))').A;
    ok('a cut-piece line of the same fabric with no size Average takes the SKU master 0.5 m a piece: 400 pieces = 200 m from the printer', cc && cc.printer === 400 && cc.metres === 200 && cc.shelf === 0, JSON.stringify(cc));
  }

  console.log('\n== Yes: set aside first, then the held challan ==');
  {
    const w = makeWorld(); await printerHolds(w, 8); w.ctx.flowShLines = () => [line('A', 10)];
    await loadBooks(w); openWindow(w, [line('A', 10)]);
    const er = await w.ctx.flowShCommit();
    ok('it saves', er === '', er);
    const [held, shelf] = w.challans;
    ok('two challans: the held one (8 pcs, fromPrinterStock) and the shelf one (2 pcs)', w.challans.length === 2 && held.fromPrinterStock === true && held.lines[0].pcs === 8 && !shelf.fromPrinterStock && shelf.lines[0].pcs === 2,
      JSON.stringify(w.challans.map(c => [c.no, c.fromPrinterStock, c.lines[0].pcs])));
    const al = moves(w).filter(m => m.type === 'allocate');
    ok('the set-aside is AL-<challan no>-<line key>, 8 pcs, saved before the challan', al.length === 1 && al[0].id === 'AL-' + held.no + '-A' && al[0].qty === 8 && w.hows[0].reservedNo === held.no, JSON.stringify(al));
    ok('the held copy at the printer: kind held, lines with the size, not in transit', (w.get(`pt_vendorChallans/P1/${held.no}`) || {}).kind === 'held' && w.get(`pt_vendorChallans/P1/${held.no}`).lines[0].sizeKey === SIZE);
    ok('only 0 pcs are free now (8 held, 8 set aside)', (await free(w)).total === 0);
    ok('the held challan carries the instruction on its print', /Use the fabric you already hold/.test(w.run('flowChallanHtml')(Object.assign({}, held, { vendor: { name: 'x' }, lines: [] }))));
    const again = await w.ctx.flowShCommit();
    ok('pressing again: the card is closed, nothing more is made or set aside', /closed/.test(again) && w.challans.length === 2 && moves(w).filter(m => m.type === 'allocate').length === 1, again);
  }
  console.log('\n== The held challan number: a number somebody already holds is never used ==');
  {   // 4 Dec, test site: this page's copy of the challans was behind, so the number it picked (RFD-202612-017) was already made
    const w = makeWorld(); await printerHolds(w, 8); w.ctx.flowShLines = () => [line('A', 10)];
    w.put('pt_flowChallans/RFD-202612-001', { no: 'RFD-202612-001' }); w.put('pt_flowChallans/RFD-202612-002', { no: 'RFD-202612-002' });   // made by others; FLOW.ch does not know them
    await loadBooks(w); openWindow(w, [line('A', 10)]);
    const er = await w.ctx.flowShCommit();
    const held = w.challans.find(c => c.fromPrinterStock), al = moves(w).filter(m => m.type === 'allocate');
    ok('it still saves', er === '', er);
    ok('the held challan takes the first free number (003), and the set-aside carries that same number', !!held && held.no === 'RFD-202612-003' && al.length === 1 && al[0].id === 'AL-RFD-202612-003-A', JSON.stringify([held && held.no, al.map(m => m.id)]));
  }
  {
    const w = makeWorld(); await printerHolds(w, 8); w.ctx.flowShLines = () => [line('A', 10)];
    for (let n = 1; n <= 15; n++) w.put('pt_flowChallans/RFD-202612-' + String(n).padStart(3, '0'), { no: 'x' });
    await loadBooks(w); openWindow(w, [line('A', 10)]);
    const er = await w.ctx.flowShCommit();
    ok('fifteen numbers all taken: it says so, sets nothing aside and makes nothing', /free challan number/.test(er) && w.challans.length === 0 && moves(w).filter(m => m.type === 'allocate').length === 0, er);
  }
  {
    const w = makeWorld(); await printerHolds(w, 8); w.ctx.flowShLines = () => [line('A', 10)];
    await loadBooks(w); openWindow(w, [line('A', 10)]); w.freshFails = true;
    const er = await w.ctx.flowShCommit();
    ok('the numbers cannot be read: nothing is set aside, no challan, the words say so', /no fabric was set aside/.test(er) && /read 503/.test(er) && w.challans.length === 0 && moves(w).filter(m => m.type === 'allocate').length === 0, er);
  }
  {
    const w = makeWorld(); await printerHolds(w, 8); w.ctx.flowShLines = () => [line('A', 10)];
    await loadBooks(w); const S = openWindow(w, [line('A', 10)]);
    const first = w.ctx.flowShCommit(), second = w.ctx.flowShCommit();
    const [a, b] = await Promise.all([first, second]);
    ok('two presses at the same moment: one saves, the other is told to wait; one set-aside only', a === '' && /Saving/.test(b) && moves(w).filter(m => m.type === 'allocate').length === 1, a + '|' + b);
    const al = moves(w).find(m => m.type === 'allocate');
    const replay = await w.ctx.plSave('P1', () => ({ add: [w.ctx.plMove('allocate', { id: al.id, vendor: P1, fabric: FAB, sizeKey: SIZE, unit: 'pcs', qty: 8, ref: { challan: al.ref.challan, lineKey: 'A' } })] }));
    ok('the same set-aside written again is skipped (stable id): nothing new', replay === 0 && moves(w).filter(m => m.type === 'allocate').length === 1);
  }
  {
    const w = makeWorld(); await printerHolds(w, 8); w.ctx.flowShLines = () => [line('A', 10)];
    await loadBooks(w); openWindow(w, [line('A', 10)]); w.failChallan = 'Could not save: network down';
    const er = await w.ctx.flowShCommit();
    ok('the challan fails after the set-aside: it is said in words, and the card stays', /held challan was not made \(Could not save: network down\)/.test(er) && /released again/.test(er), er);
    const mv = moves(w);
    ok('the fabric is released again: RL-<allocation>, reason "challan not made", and 8 are free again',
      mv.filter(m => m.type === 'release').length === 1 && /^RL-AL-/.test(mv.find(m => m.type === 'release').id) && mv.find(m => m.type === 'release').reason === 'challan not made' && (await free(w)).total === 8, JSON.stringify(mv.map(m => m.id)));
    ok('nothing was made for the shelf part either (the printer\'s lines wait together)', w.challans.length === 0);
  }
  {
    const w = makeWorld(); await printerHolds(w, 8); w.ctx.flowShLines = () => [line('A', 10)];
    await loadBooks(w); openWindow(w, [line('A', 10)]); w.failChallan = 'Could not save: network down';
    const real = w.ctx.plSave; let saves = 0;
    w.ctx.plSave = (code, build) => (++saves === 2 ? Promise.reject(new Error('busy')) : real(code, build));   // the set-aside saves, the release does not
    const er = await w.ctx.flowShCommit();
    ok('the release also fails: it says, in words, to void its Set aside lines in the Printer Ledger (needs the return/adjust/void right)',
      /could not be released \(busy\)/.test(er) && /void its 'Set aside' lines for challan RFD-\S+ in the Printer Ledger \(needs the return\/adjust\/void right\)/.test(er), er);
  }

  console.log('== a size written the other way round is the same size ==');
  {
    const w = makeWorld(); await printerHolds(w, 8);
    const turned = line('A', 10); turned.x.r.size = '90x60';
    w.ctx.flowShLines = () => [turned]; await loadBooks(w); openWindow(w, [turned]);
    const c = w.run('plcCovers(FLOW_SH)').A, parts = w.run('plcParts(plcCovers(FLOW_SH), flowShGoing(FLOW_SH))');
    ok('the printer holds 8 of 60×90; a line sized 90x60 takes them, and the held challan line says 60×90', c && c.printer === 8 && parts.held[0].sizeKey === SIZE, JSON.stringify([c, parts.held.map(l => l.sizeKey)]));
  }
  {
    const w = makeWorld(); await printerHolds(w, 5); w.ctx.flowShLines = () => [line('A', 10)];
    await loadBooks(w); openWindow(w, [line('A', 10)]);
    await w.ctx.plSave('P1', () => ({ add: [w.ctx.plMove('allocate', { id: 'AL-other-A', vendor: P1, fabric: FAB, sizeKey: SIZE, unit: 'pcs', qty: 4, ref: { challan: 'RFD-X', lineKey: 'Z' } })] }));
    const er = await w.ctx.flowShCommit();
    ok('somebody else set 4 aside meanwhile: the save is refused in words (only 1 free), nothing is made', /Only 1 pcs free/.test(er) && w.challans.length === 0, er);
  }

  console.log('\n== the Cut pieces tab: pieces at the printer are not cut again ==');
  {
    const w = makeWorld(); await printerHolds(w, 8); w.ctx.flowShLines = () => [line('A', 10), line('B', 3)];
    await loadBooks(w); openWindow(w, [line('A', 10), line('B', 3)], { use: ['A'] });
    const er = await w.ctx.flowCpCardSave(w.run('FLOW_SH'));
    ok('it saves', er === '', er);
    ok('A: 8 pcs held challan; the cutting list gets A 2 pcs and B 3 pcs only', w.challans.length === 1 && w.challans[0].fromPrinterStock && w.challans[0].lines[0].pcs === 8 && JSON.stringify(w.holds) === '[["A:2","B:3"]]', JSON.stringify(w.holds));
    const w2 = makeWorld(); await printerHolds(w2, 10); w2.ctx.flowShLines = () => [line('A', 10)];
    await loadBooks(w2); openWindow(w2, [line('A', 10)]);
    ok('all covered by the printer: a held challan only, no cutting list', await w2.ctx.flowCpCardSave(w2.run('FLOW_SH')) === '' && w2.challans.length === 1 && w2.holds.length === 0);
    const w3 = makeWorld(); await printerHolds(w3, 8); w3.ctx.flowShLines = () => [line('A', 10)];
    await loadBooks(w3); openWindow(w3, [line('A', 10)]); w3.failChallan = 'down';
    const e3 = await w3.ctx.flowCpCardSave(w3.run('FLOW_SH'));
    ok('the held challan fails: released, and the shelf part waits too (nothing goes on the cutting list, so the line is not left half cut)', JSON.stringify(w3.holds) === '[]' && (await free(w3)).total === 8 && /held challan was not made/.test(e3), JSON.stringify(w3.holds) + e3);
    /* two printers: one fails, the other still goes */
    const w4 = makeWorld(); await printerHolds(w4, 8); await w4.ctx.plSave('P2', () => ({ add: [w4.ctx.plMove('receipt', { id: 'R2', vendor: { code: 'P2', name: 'Sanganer Prints' }, fabric: FAB, sizeKey: SIZE, unit: 'pcs', qty: 8, date: '2026-12-02' })] }));
    const two = [line('A', 10), line('B', 10, { printer: 'P2', printerName: 'Sanganer Prints', x: { r: { orderNo: 'AMZ-1', sku: 'B', size: SIZE, qty: 10 }, s: { key: 'B', plan: { fabric: { name: FAB }, printer: { code: 'P2' } }, fabSent: 0, fabUnit: 'pcs' } } })];
    w4.ctx.flowShLines = () => two; await w4.run('plcLoadBooks(' + JSON.stringify(FAB) + ')'); openWindow(w4, two);
    const origWrite = w4.ctx.flowChallanWrite; w4.ctx.flowChallanWrite = async (ch, v, how) => (v.code === 'P1' ? 'P1 down' : origWrite(ch, v, how));
    const e4 = await w4.ctx.flowCpCardSave(w4.run('FLOW_SH'));
    ok("P1's held challan fails, P2's is made: only P2's shelf part (2 pcs of B) goes on the cutting list, P1's waits", JSON.stringify(w4.holds) === '[["B:2"]]' && w4.challans.length === 1, JSON.stringify(w4.holds) + w4.challans.length + e4);
  }

  console.log('\n== the words, the count, the printing, and a set-aside whose answer was lost (4 Dec review) ==');
  {
    /* a running line (printed on rolls, in metres) carrying a size: the bar draws its printer chips and challan count only for those */
    const rl = (key, pcs) => line(key, pcs, { print: { kind: 'roll', code: key, label: 'x' }, x: { r: { orderNo: 'AMZ-1', sku: key, size: SIZE, qty: pcs }, s: { key, plan: { fabric: { name: FAB }, printer: { code: 'P1' } }, fabSent: 0, fabUnit: 'm' } } });
    const w = makeWorld(); await printerHolds(w, 8); w.ctx.flowShLines = () => [rl('A', 10)];
    await loadBooks(w); openWindow(w, [rl('A', 10)]);
    w.run('FLOW_SH.covers = plcCovers(FLOW_SH)');
    const bar = w.run('flowShSumHtml(FLOW_SH)');
    ok('one printer, one line split in two: the bar says 2 challans, not "one per printer"', /2 challans/.test(bar) && !/one per printer/.test(bar) && !/One challan/.test(bar), bar);
    const w1 = makeWorld(); await printerHolds(w1, 10); w1.ctx.flowShLines = () => [rl('A', 10)]; await loadBooks(w1); openWindow(w1, [rl('A', 10)]); w1.run('FLOW_SH.covers = plcCovers(FLOW_SH)');
    ok('…all covered by the printer: One challan', /One challan/.test(w1.run('flowShSumHtml(FLOW_SH)')));
    const w0 = makeWorld(); w0.ctx.flowShLines = () => [rl('A', 10)]; await loadBooks(w0); openWindow(w0, [rl('A', 10)], { use: [] }); w0.run('FLOW_SH.covers = plcCovers(FLOW_SH)');
    ok('…nothing from a printer: One challan, as before the ledger', /One challan/.test(w0.run('flowShSumHtml(FLOW_SH)')));
    w.ctx.__none = { A: { printer: 0, shelf: 5, need: 5, pcs: 0, viaMetres: 0, metres: 0 } }; w.ctx.__go = w.run('flowShGoing(FLOW_SH)');
    ok('a line the printer covers none of is not counted in "0 pcs use fabric the printers hold" (bar and review)', w.run('plcSumHtml(Object.assign({}, FLOW_SH, { covers: __none }), __go)') === '' && w.run('plcReviewNote(__none)') === '');
  }
  {
    const quiet = makeWorld(); quiet.ctx.ptGet = async () => { throw new Error('permission denied'); };
    quiet.ctx.flowShLines = () => [line('A', 10)]; await loadBooks(quiet); openWindow(quiet, [line('A', 10)]);
    const why = quiet.run('plcUseWhy(FLOW_SH, FLOW_SH.lines[0])');
    ok("the printer's stock could not be read: the tick says so, not \"holds none\"", /could not be read/.test(why) && !/holds none/.test(why), why);
    const w = makeWorld(); w.ctx.flowShLines = () => [line('A', 10)]; await loadBooks(w); openWindow(w, [line('A', 10)]);
    ok('…read fine and empty: it still says the printer holds none', /holds none/.test(w.run('plcUseWhy(FLOW_SH, FLOW_SH.lines[0])')));
  }
  {
    const w = makeWorld(); await printerHolds(w, 10); w.ctx.flowShLines = () => [line('A', 10)];
    const printed = []; w.ctx.flowChallanPrint = no => { printed.push(no); return ''; };
    await loadBooks(w); openWindow(w, [line('A', 10)]);
    ok('Cut pieces tab: the held challan is printed, as on the Send window', await w.ctx.flowCpCardSave(w.run('FLOW_SH')) === '' && printed.length === 1 && printed[0] === w.challans[0].no, printed.join());
  }
  {
    /* the answer to the set-aside save is lost although it landed: the challan goes on (stable ids), and nothing says "no fabric was set aside" */
    const w = makeWorld(); await printerHolds(w, 8); w.ctx.flowShLines = () => [line('A', 10)];
    await loadBooks(w); openWindow(w, [line('A', 10)]);
    const real = w.ctx.plSave; let first = true;
    w.ctx.plSave = async (code, build) => { const r = await real(code, build); if (first) { first = false; throw new Error('connection dropped'); } return r; };
    const er = await w.ctx.flowShCommit();
    ok('the set-aside landed but its answer was lost: the held challan is still made, under the number the set-aside carries', er === '' && w.challans.some(c => c.fromPrinterStock) && moves(w).filter(m => m.type === 'allocate').length === 1, er);
    const w2 = makeWorld(); await printerHolds(w2, 8); w2.ctx.flowShLines = () => [line('A', 10)];
    await loadBooks(w2); openWindow(w2, [line('A', 10)]);
    w2.ctx.plSave = async () => { throw new Error('connection dropped'); };
    const e2 = await w2.ctx.flowShCommit();
    ok('it did not land and the ledger reads fine: "no fabric was set aside", nothing made', /no fabric was set aside, nothing was made — connection dropped/.test(e2) && w2.challans.length === 0, e2);
    const w3 = makeWorld(); await printerHolds(w3, 8); w3.ctx.flowShLines = () => [line('A', 10)];
    await loadBooks(w3); openWindow(w3, [line('A', 10)]);
    w3.ctx.plSave = async () => { throw new Error('connection dropped'); }; w3.ctx.plLoad = async () => ({ moves: [], copies: {}, sizes: {}, failed: true });
    const e3 = await w3.ctx.flowShCommit();
    ok('it cannot even be read again: it says it could not tell, and to look at the Printer Ledger — never "no fabric was set aside"', /could not tell whether the fabric was set aside/.test(e3) && !/no fabric was set aside/.test(e3) && w3.challans.length === 0, e3);
  }

  console.log('\n== the switch OFF: the window is as before ==');
  {
    const w = makeWorld({ flag: false }); await printerHolds(w, 8); w.ctx.flowShLines = () => [line('A', 10)];
    ok('this device says 0: the switch reads off', w.run('plcOn()') === false);
    await loadBooks(w);
    ok('nothing of the ledger is read', w.run('Object.keys(FLOW_SH_BOOKS).length') === 0);
    openWindow(w, [line('A', 10)], { plc: false });
    const html = w.run('flowShRowHtml(FLOW_SH, FLOW_SH.lines[0], [])');
    ok('the row has no At printer, no tick, no plc class', !/At printer|data-pluse|shc-row[^"]* plc/.test(html));
    ok('no split is made', JSON.stringify(w.run('plcCovers(FLOW_SH)')) === '{}' && w.run('plcSumHtml(FLOW_SH, flowShGoing(FLOW_SH))') === '');
    const er = await w.ctx.flowShCommit();
    ok('Yes makes the one ordinary challan for all 10 pcs; nothing is set aside', er === '' && w.challans.length === 1 && !w.challans[0].fromPrinterStock && w.challans[0].lines[0].pcs === 10 && moves(w).filter(m => m.type === 'allocate').length === 0 && w.hows[0].reservedNo === undefined);
    const off = makeWorld({ flag: false }); off.ctx.flowShLines = () => [line('A', 10)];
    await loadBooks(off); openWindow(off, [line('A', 10)], { plc: false });
    let opened = 0; off.ctx.setTimeout = fn => fn(); off.ctx.flowCpResultOpen = () => { opened++; };
    off.ctx.flowCpAllot = async () => ({ no: 'cut-1', rows: [], said: '' });   // a cutting list with no rows and no error
    ok('Send to Cut to size with the switch off still opens the result when the list has no rows, as before', await off.ctx.flowCpCardSave(off.run('FLOW_SH')) === '' && opened === 1, String(opened));
    const on = makeWorld(); await printerHolds(on, 10); on.ctx.flowShLines = () => [line('A', 10)];
    await loadBooks(on); openWindow(on, [line('A', 10)]);
    let openedOn = 0; on.ctx.setTimeout = fn => fn(); on.ctx.flowCpResultOpen = () => { openedOn++; };
    ok('…with it on and everything covered by the printer there is no cutting list to show', await on.ctx.flowCpCardSave(on.run('FLOW_SH')) === '' && openedOn === 0 && on.challans.length === 1, String(openedOn));
    const s2 = makeWorld({ flag: false }); s2.store.flag = '1';
    ok('localStorage printerLedgerCard = 1 turns it on for one device', s2.run('plcOn()') === true);
    const s3 = makeWorld(); s3.store.flag = null;
    ok('nothing kept on the device: the switch is ON by default (Ravi, 3 Dec)', s3.run('plcOn()') === true);
    const none = makeWorld(); none.store.flag = null; none.ctx.localStorage = { getItem() { throw new Error('no storage'); }, setItem() { throw new Error('no storage'); }, removeItem() { throw new Error('no storage'); } };
    ok('a browser with no storage: still ON, and saving the answer never throws', none.run('plcOn()') === true && (none.run('plcSaveFlag(false)'), true));
    const sv = makeWorld(), kept = {};
    sv.ctx.localStorage = { getItem: k => (k in kept ? kept[k] : null), setItem: (k, v) => { kept[k] = String(v); }, removeItem: k => { delete kept[k]; } };
    sv.run('plcSaveFlag(false)');
    ok('sign-in found the flag explicitly false: kept as off for the next page load', sv.run('plcOn()') === false && kept.printerLedgerCardOff === '1');
    kept.printerLedgerCard = '1';
    ok('&but this device saying 1 still wins', sv.run('plcOn()') === true);
    delete kept.printerLedgerCard; kept.printerLedgerCard = '0'; sv.run('plcSaveFlag(true)');
    ok('&and this device saying 0 beats a sign-in answer of on (the "device 0" teeth)', sv.run('plcOn()') === false && !('printerLedgerCardOff' in kept));
    delete kept.printerLedgerCard;
    ok('saving on takes the kept off away: back to on', sv.run('plcOn()') === true);
    /* the sign-in code in core/auth.js: the flag line must read "on unless explicitly false", and the failed-read branch must leave this switch alone */
    const auth = read('AUTH_FILE', 'core/auth.js');
    const authLines = auth.split(/\r?\n/);
    const thenLine = (authLines.find(l => l.includes('plcSaveFlag(!(')) || '').trim().replace("if (typeof plcSaveFlag === 'function') ", '').split('   //')[0];
    const sign = d => { let got = 'never'; vm.runInNewContext(thenLine, { d, plcSaveFlag: v => { got = v; } }); return got; };
    ok('auth.js: flag missing, true or odd -> on; only an explicit false -> off', thenLine !== '' && sign({}) === true && sign(null) === true && sign({ printerLedgerCard: true }) === true && sign({ printerLedgerCard: false }) === false, thenLine);
    const catchLine = authLines.find(l => l.includes('.catch(() => { dmSaveFlag')) || '';
    ok('auth.js: a failed flags read does not touch printerLedgerCard (the last answer stays)', catchLine !== '' && !catchLine.includes('plcSaveFlag'));
    const flagLine = (fn, key) => { const l = (authLines.find(x => x.includes(fn + '(!(')) || '').trim().replace("if (typeof " + fn + " === 'function') ", '').split('   //')[0]; const sign = d => { let got = 'never'; vm.runInNewContext(l, { d, [fn]: v => { got = v; } }); return got; }; return l !== '' && sign({}) === true && sign(null) === true && sign({ [key]: true }) === true && sign({ [key]: false }) === false; };
    ok('auth.js: Orders and Lines switches are on unless explicitly false (Ravi, 5 Dec)', flagLine('b2bpsSaveFlag', 'printerLedgerOrders') && flagLine('pslSaveFlag', 'printerLedgerLines'));
  }

  console.log('\n== a held challan is not cloth off the shelf, and is never in transit ==');
  {
    const w = makeWorld();
    const ch = { no: 'RFD-202612-009', date: '2026-12-03', orderNo: 'AMZ-1', orders: ['AMZ-1'], vendor: P1, at: '2026-12-03T10:00:00Z', by: 'store@test', fromPrinterStock: true,
      lines: [{ key: 'AMZ-1__A', sku: 'A', fabric: FAB, pcs: 8, metres: 2, sizeKey: SIZE }] };
    const copy = w.ctx.flowClothFor(ch, { isTest: false });
    ok('its printer copy is kind held, with the size, and no unit', copy.kind === 'held' && copy.lines[0].sizeKey === SIZE && copy.lines[0].unit === undefined, JSON.stringify(copy));
    const shelfCopy = w.ctx.flowClothFor(Object.assign({}, ch, { fromPrinterStock: false }), { isTest: false });
    ok('the same challan from the shelf is kind cloth', shelfCopy.kind === 'cloth');
    w.ctx.FLOW.cloth = { P1: { [ch.no]: copy } };
    ok('a held copy is never in transit', w.ctx.flowClothInTransit(FAB, '2026-12-01').length === 0);
    w.ctx.FLOW.cloth = { P1: { [ch.no]: shelfCopy } };
    ok('…while the shelf one is (2 m)', w.ctx.flowClothInTransit(FAB, '2026-12-01').length === 1);
    ok('flowChFromShelf is the one rule: false for a held challan, true otherwise', w.run('flowChFromShelf')({ fromPrinterStock: true }) === false && w.run('flowChFromShelf')({}) === true);
  }

  console.log('\n== the printer\'s portal shows a held copy with Received ==');
  {
    const src = read('PCL_FILE', 'vendors/portal/printer-cloth.js');
    const ctx = { console, esc, nf: n => String(+n || 0), VP: { code: 'P1' }, ME: { admin: true }, NAV_IS_VENDOR: true, toast() {}, renderVp() {}, ptList: o => Object.values(o || {}),
      flowKey: (o, s) => (String(o).toUpperCase() + '__' + String(s).toUpperCase()).replace(/[.#$\[\]\/]/g, '_'), ptGet: async () => ({}), ptPut: async () => {}, document: undefined };
    vm.createContext(ctx);
    let puts = 0; ctx.plCopyMark = async () => { puts++; return ''; };   // the real check-and-write is tested in printer-copy-race-test.js
    vm.runInContext(src + '\n;globalThis.__P = { pclCopies, pclForLine, pclLineHtml, pclReceive, pclRow, pclShown, pclSentTxt, PCL };', ctx);
    const held = { kind: 'held', no: 'RFD-202612-009', date: '2026-12-03', vendor: P1, lines: [{ orderNo: 'AMZ-1', sku: 'A', fabric: FAB, sizeKey: SIZE, pcs: 8, metres: 2 }] };
    const shelf = { kind: 'cloth', no: 'RFD-202612-010', date: '2026-12-03', vendor: P1, lines: [{ orderNo: 'AMZ-1', sku: 'A', fabric: FAB, pcs: 2, metres: 0.5, unit: 'pcs' }] };
    const daily = { no: 'DC-P1-1', date: '2026-12-03', lines: [] };
    const rows = ctx.__P.pclCopies({ a: held, b: shelf, c: daily });
    ok('the copies list holds the cloth and the held copy, not the printer\'s own daily challan', rows.length === 2);
    ctx.__P.PCL.rows = rows; ctx.__P.PCL.code = 'P1';
    const html = ctx.__P.pclLineHtml({}, { flowPart: 'AMZ-1__A|x' });
    ok('it says "You own 8 pcs 60×90 (2 m) of this fabric · <challan no>"', html.includes('You own 8 pcs 60×90 (2 m) of this fabric · RFD-202612-009'), html);
    ok('with the Received button, which is not "in transit"', /data-pclrecv="RFD-202612-009"/.test(html) && !/8 pcs 60×90[^<]*in transit/.test(html));
    const er = await ctx.__P.pclReceive('RFD-202612-009');
    const after = ctx.__P.pclLineHtml({}, { flowPart: 'AMZ-1__A|x' });
    ok('Received marks the copy, and the line then says it was used', er === '' && /Used the fabric you hold: 8 pcs 60×90 \(2 m\) · RFD-202612-009 · received/.test(after), er + after);
    /* Receive on a line whose cloth is the printer's own fabric first says so (4 Dec, Vishesh) */
    {
      const rsrc = read('PRC_FILE', 'vendors/portal/printer-receive.js'), at = rsrc.indexOf('function vprHeldOf'), fn = rsrc.slice(at, rsrc.indexOf('/* A typed figure comes back down'));
      const shown = [], done = [], line = { flowPart: 'AMZ-1__A|x' };
      const rctx = { esc, VP: { rows: [{ id: 'o1', lines: [line] }] }, voLines: o => o.lines, pclForLine: (o, l) => ctx.__P.pclForLine(o, l), pclIsHeld: c => c.kind === 'held',
        ptOpenDialog: cfg => shown.push(cfg), vprReceive: async (id, q) => { done.push([id, q]); return ''; }, renderVp() {}, vprSay() {} };
      vm.createContext(rctx); vm.runInContext(fn + '\n;globalThis.__R = { vprHeldOf, vprAskHeld };', rctx);
      ctx.__P.PCL.rows = rows;
      const heldTxt = rctx.__R.vprHeldOf('o1|0');
      ok('a line fed by a held copy not yet received is flagged, with what the printer owns and the challan', heldTxt.length === 1 && /8 pcs 60×90 \(2 m\) · RFD-202612-009/.test(heldTxt[0]), JSON.stringify(heldTxt));
      rctx.__R.vprAskHeld('o1|0', 5, heldTxt);
      ok('the pop-up says the fabric is what the printer already had from Ridhi Block Prints', shown.length === 1 && /already had from Ridhi Block Prints/.test(shown[0].html) && /RFD-202612-009/.test(shown[0].html), shown[0] && shown[0].html);
      ok('nothing is received until Yes', done.length === 0);
      await shown[0].onSave();
      ok('Yes receives the amount that was asked', done.length === 1 && done[0][0] === 'o1|0' && done[0][1] === 5);
      ctx.__P.PCL.rows = [shelf];
      ok('a line whose cloth was sent (not held) gets no pop-up', rctx.__R.vprHeldOf('o1|0').length === 0);
      ctx.__P.PCL.rows = rows;
    }
    /* a challan the store cancelled: its copy says so */
    const gone = Object.assign({}, held, { no: 'RFD-202612-011', cancelled: { at: 'x', why: 'wrong printer' } });
    const goneRow = ctx.__P.pclRow(gone, true);
    ok('a cancelled copy shows Cancelled, with no Cloth received button', /Cancelled/.test(goneRow) && !/data-pclrecv/.test(goneRow) && !/Use what you hold/.test(goneRow), goneRow);
    ok('a live held copy still shows its button and "Use what you hold"', /data-pclrecv="RFD-202612-009"/.test(ctx.__P.pclRow(held, true)) && /Use what you hold/.test(ctx.__P.pclRow(held, true)));
    ok('a cancelled copy is not on the default "still on its way" list', ctx.__P.pclShown([held, gone], '').map(c => c.no).join() === 'RFD-202612-009');
    ctx.__P.PCL.rows = [gone, shelf]; const putsBefore = puts;
    ok('pressing Received on a cancelled copy is refused in words and writes nothing', /was cancelled/.test(await ctx.__P.pclReceive('RFD-202612-011')) && puts === putsBefore && !ctx.__P.PCL.rows[0].received);
    ctx.__P.PCL.rows = [Object.assign({}, gone, { received: { at: 'y' } })];
    ok('…also when it was somehow marked received too', /was cancelled/.test(await ctx.__P.pclReceive('RFD-202612-011')) && puts === putsBefore);
    /* everything the printer's copy says reaches the page as text: a size written as HTML stays text */
    const evil = Object.assign({}, held, { no: 'RFD-202612-012', lines: [{ orderNo: 'AMZ-1', sku: 'A', fabric: FAB, sizeKey: '<img src=x onerror=alert(1)>', pcs: 8, metres: 2 }] });
    ctx.__P.PCL.rows = [evil]; const evilRow = ctx.__P.pclRow(evil, true), evilLine = ctx.__P.pclLineHtml({}, { flowPart: 'AMZ-1__A|x' });
    ok('a size written as <img onerror> is shown as text on the portal list row and on the order line', !/<img/.test(evilRow) && /&lt;img src=x onerror=alert\(1\)&gt;/.test(evilRow) && !/<img/.test(evilLine) && /&lt;img/.test(evilLine), evilRow + evilLine);
    const w = makeWorld();
    const book = { moves: [], copies: { 'RFD-202612-009': { received: { at: 'x' } } }, sizes: {} };
    const al = w.ctx.plMove('allocate', { id: 'AL-RFD-202612-009-A', vendor: P1, fabric: FAB, sizeKey: SIZE, unit: 'pcs', qty: 8, ref: { challan: 'RFD-202612-009', lineKey: 'A' } });
    ok('the ledger counts an allocation as dispatched once that copy carries received', w.ctx.plDispatched([al], book.copies).length === 1);
  }

  console.log('== the "Use fabric at printer" tick ticks its line too (4 Dec) ==');
  {
    const w = makeWorld(); await printerHolds(w, 8);
    w.ctx.flowShLines = () => [line('A', 10), line('B', 4)];
    await loadBooks(w);
    const S = openWindow(w, [line('A', 10), line('B', 4)], { use: [] });
    S.tick.clear();
    w.run('plcUseTick(FLOW_SH, "A", true)');
    ok('ticking Use fabric at printer on a line not ticked ticks the line, so it is sent and its split shows', S.use.has('A') && S.tick.has('A') && !S.tick.has('B'));
    ok('…and the printer then covers it', !!w.run('plcCovers(FLOW_SH)').A);
    w.run('plcUseTick(FLOW_SH, "A", false)');
    ok('unticking it leaves the line ticked: it goes from the shelf as before', !S.use.has('A') && S.tick.has('A') && !w.run('plcCovers(FLOW_SH)').A);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('  FAIL threw ' + (e.stack || e)); process.exit(1); });
