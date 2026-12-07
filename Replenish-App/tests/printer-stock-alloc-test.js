/* CLOTH AT PRINTERS ON THE GREIGE DESK INVENTORY (Ravi, 7 Dec; switch printerStockAlloc, OFF by default).
 * With the switch on, the Inventory counts the free cloth the printers hold: Send to printer shows with an empty shelf, the PPC need bar
 * shows "X m at printers", and "short" and the Raise PO metres go down by it. The Send window starts with "Use fabric at printer" ticked
 * when the shelf is empty, once, when it opens. Real code, cut out of the source files and run with small fakes; every figure is made up.
 *   node tests/printer-stock-alloc-test.js
 *   PL_FILE=<broken printer-ledger.js> / GD_FILE=<broken greige-desk.js> / CH_FILE=<broken flow-challan.js> node tests/printer-stock-alloc-test.js   (the teeth check) */
const fs = require('fs'), vm = require('vm'), path = require('path');
const APP = path.join(__dirname, '..', 'src', 'app');
const file = (env, rel) => (process.env[env] ? path.resolve(process.env[env]) : path.join(APP, rel));
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
const ok = (name, cond, info) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (info ? ' -- ' + info : '')); } };
const UC = s => String(s == null ? '' : s).trim().toUpperCase();
const tick = () => new Promise(r => setTimeout(r, 5));

/* a piece of a source file: from the line that starts with `from` up to (not including) the line that starts with `to`, or the function's closing brace */
function piece(src, from, to) {
  const i = src.indexOf(from); if (i < 0) throw new Error('not found: ' + from);
  const j = to ? src.indexOf(to, i) : src.indexOf('\n}', i) + 2;
  if (j < i) throw new Error('end not found for: ' + from);
  return src.slice(i, j);
}
/* one line of a source file, from where `from` starts to the end of that line */
const oneLine = (src, from) => { const i = src.indexOf(from); if (i < 0) throw new Error('not found: ' + from); return src.slice(i, src.indexOf('\n', i)); };
const CORE = read(path.join(APP, 'inventory/printer-ledger-core.js'));
const PL = read(file('PL_FILE', 'inventory/printer-ledger.js'));
const GD = read(file('GD_FILE', 'flow/greige-desk.js'));
const CH = read(file('CH_FILE', 'flow/flow-challan.js'));

/* ---- the ledger side: plgFreeByFabric over made-up books ---- */
function ledgerWorld() {
  const store = {};
  const ctx = { console, Date, Math, Object, Array, Promise, String, Number, JSON, Set, Map, Error,
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    flowFabKey: UC, dToday: () => '2026-12-07', ptGet: async () => null };
  vm.createContext(ctx);
  vm.runInContext(CORE, ctx);
  vm.runInContext([piece(PL, 'const PSA_FLAG =', '/** Free cloth at the printers'), piece(PL, 'function plgRowOf(', 'function plgRowsOfPrinter'),
    piece(PL, 'function plgRowsOfPrinter('), piece(PL, 'function plgFreeByFabric(')].join('\n') + '\n;globalThis.__L = { plgFreeByFabric, psaOn, psaSaveFlag };', ctx);
  return { L: ctx.__L, ctx, store };
}
const mv = (type, f) => ({ id: f.id, type, date: '2026-12-01', vendor: { code: f.code || 'P1', name: 'x' }, fabric: f.fabric || 'Sheeting 82', fabKey: UC(f.fabric || 'Sheeting 82'),
  sizeKey: f.sizeKey || '', unit: f.unit || 'm', qty: f.qty, reason: '', note: '', ref: Object.assign({ challan: '', lineKey: '', orderNo: '', allocId: '' }, f.ref) });
const entry = (code, moves, sizes, copies) => ({ printer: { code, name: 'Printer ' + code }, book: { moves, copies: copies || {}, sizes: sizes || {}, failed: false } });

/* ---- the Greige Desk side: gdPpcMap and the Inventory's tests, with PPC's cover and the ledger faked ---- */
function deskWorld(o) {
  const warns = [], renders = [], store = {};
  let reads = 0, forgot = 0;
  const ctx = { console: { warn: (...a) => warns.push(a.join(' ')), log: () => {} }, Date, Math, Object, Array, Promise, String, Number, JSON, Set, Map, Error,
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    UI: { tab: 'inv' }, render: () => renders.push(1), nf: n => String(Math.round(n * 100) / 100), esc: s => String(s),
    gdFlowReady: () => true, prOn: () => false, ptHas: () => true,
    flowRfdCover: () => ({ fab: { 'SHEETING 82': { name: 'Sheeting 82', need: 1000, lines: 74, free: 0, short: 1000 } } }),
    gdPipeline: () => ({ order: 0, greige: 0, proc: 0 }), gdRfdShelf: () => 0, fabGreigeOf: () => 'Sheeting 82 greige',
    flowFabKey: UC, flowRows: () => o.rows || [{ s: { key: 'a', route: 'print', plan: { fabric: { name: 'Sheeting 82' }, printer: { code: 'P1' } } } }, { s: { key: 'b', route: 'print', plan: { fabric: { name: 'Sheeting 82' }, printer: { code: 'P2' } } } }],
    flowInView: () => true, flowCpActive: () => null, flowPlanPrinter: s => (s.plan && s.plan.printer && s.plan.printer.code) || '',
    b2bpsBooks: async () => { reads++; if (o.readFails) throw new Error('permission denied'); return (o.entries || []).map(e => ({ code: e.printer.code, name: e.printer.name, book: e.book })); } };
  const l = ledgerWorld();
  Object.assign(ctx, { plgFreeByFabric: l.L.plgFreeByFabric, psaOn: o.real ? l.L.psaOn : () => (o.on === undefined ? true : o.on), b2bpsForget: () => { forgot++; } });
  vm.createContext(ctx);
  const code = [oneLine(GD, 'var r2 = '), oneLine(GD, 'var GD_LOSS'), piece(GD, 'var GD_PS =', 'function gdPpcMap()'), piece(GD, 'function gdPpcMap('),
    piece(CH, 'function flowWaitingPrinters('), piece(GD, 'function invNeedState('), piece(GD, 'function invNeeds('), piece(GD, 'function invAtPrinters('), piece(GD, 'function invAtPrintersText('),
    piece(GD, 'function invCoverPct(')].map(s => s.trimEnd()).join('\n');
  vm.runInContext(code + '\n;globalThis.__D = { gdPpcMap, invNeeds, invAtPrinters, invAtPrintersText, invCoverPct, invNeedState, gdPrinterStockForget, GD_PS };', ctx);
  return { D: ctx.__D, ctx, warns, renders, reads: () => reads, forgot: () => forgot, ledger: l };
}
const SIZES = { '80×120': { metresPerPc: 1.2 } };   // the 80x120 size has an Average, 60x90 has none
const sheeting = () => [
  entry('P1', [mv('receipt', { id: 'R1', qty: 603 }), mv('receipt', { id: 'R2', qty: 50, unit: 'pcs', sizeKey: '80×120' })], SIZES),
  entry('P2', [mv('receipt', { id: 'R3', qty: 50, unit: 'pcs', sizeKey: '60×90', code: 'P2' })], SIZES)];
/* the Inventory draws, the read lands, it draws again */
async function twoDraws(w) { const first = w.D.gdPpcMap(); await tick(); await tick(); return { first, second: w.D.gdPpcMap() }; }

(async () => {
  console.log('== the free cloth at printers (plgFreeByFabric) ==');
  {
    const { L } = ledgerWorld();
    const all = new Set(['P1', 'P2']), want = { 'SHEETING 82': all };
    const f = L.plgFreeByFabric(sheeting(), want)['SHEETING 82'];
    ok('running metres count in full', f.m === 603, JSON.stringify(f));
    ok('pieces of a size with an Average become metres (50 x 1.2 = 60)', f.pcsM === 60, JSON.stringify(f));
    ok('pieces of a size with no Average stay pieces, never guessed into metres', f.loosePcs === 50 && f.pcs === 100, JSON.stringify(f));
    const held = [mv('receipt', { id: 'R1', qty: 603 }), mv('allocate', { id: 'AL-1', qty: 200, ref: { challan: 'RFD-1', lineKey: 'k' } })];
    ok('what is already set aside for a challan is not free', L.plgFreeByFabric([entry('P1', held)], want)['SHEETING 82'].m === 403);
    ok('a printer with no waiting line for the fabric does not count', !L.plgFreeByFabric([entry('P3', [mv('receipt', { id: 'R9', qty: 100, code: 'P3' })])], want)['SHEETING 82']);
    ok('a printer holding another fabric adds nothing to this one', !L.plgFreeByFabric([entry('P1', [mv('receipt', { id: 'R8', qty: 90, fabric: 'Poplin' })])], want)['SHEETING 82']);
    ok('with no printer list every printer counts', L.plgFreeByFabric([entry('P3', [mv('receipt', { id: 'R9', qty: 100, code: 'P3' })])])['SHEETING 82'].m === 100);
    ok('nothing held is an empty answer', Object.keys(L.plgFreeByFabric([], want)).length === 0);
  }

  console.log('== the switch, and the first draw ==');
  {
    const off = deskWorld({ on: false, entries: sheeting() });
    const r = await twoDraws(off), p = r.second['SHEETING 82'];
    ok('switch off: nothing is read from the ledger', off.reads() === 0);
    ok('switch off: short and Raise PO are exactly as without the feature', p.short === 1000 && p.greigeM === Math.ceil(1000 / 0.95) && p.atPrinters === 0, JSON.stringify(p));
    ok('switch off: no Send to printer on an empty shelf', !off.D.invNeeds({ inStoreRfd: 0, ppc: p }, 'send'));
    const w = deskWorld({ entries: sheeting() });
    const d = await twoDraws(w);
    ok('first draw (before the read lands) shows today\'s figures', d.first['SHEETING 82'].short === 1000 && d.first['SHEETING 82'].atPrinters === 0);
    ok('the Inventory is drawn again when the read lands', w.renders.length === 1 && w.reads() === 1, 'renders ' + w.renders.length + ', reads ' + w.reads());
    w.D.gdPpcMap(); await tick();
    ok('a third draw inside the minute reads nothing new', w.reads() === 1);
  }

  console.log('== Sheeting 82: empty shelf, cloth at the printers ==');
  {
    const w = deskWorld({ entries: sheeting() });
    const p = (await twoDraws(w)).second['SHEETING 82'];
    ok('cloth at printers = 603 m + 60 m from the sized pieces', p.atPrinters === 663, JSON.stringify(p));
    ok('short goes down by it (1000 -> 337)', p.short === 337);
    ok('Raise PO metres go down with it (337 / 0.95, rounded up)', p.greigeM === Math.ceil(337 / 0.95), 'got ' + p.greigeM);
    ok('the pieces with no Average are told apart, not counted as metres', p.atPrintersLoosePcs === 50 && p.atPrintersPcs === 100);
    ok('Send to printer shows although the shelf holds 0 m', w.D.invNeeds({ inStoreRfd: 0, ppc: p }, 'send') === true);
    ok('the bar counts the cloth at printers (66%)', w.D.invCoverPct(p) === 66, 'got ' + w.D.invCoverPct(p));
    const words = w.D.invAtPrintersText(p);
    ok('the words say "663 m at printers" and name the loose pieces', /663 m at printers/.test(words) && /50 pcs/.test(words) && /no Average/.test(words), words);
    ok('no PPC lines waiting: still no Send to printer', !w.D.invNeeds({ inStoreRfd: 0, ppc: Object.assign({}, p, { lines: 0 }) }, 'send'));
    ok('shelf cloth alone still shows it, as before', w.D.invNeeds({ inStoreRfd: 12, ppc: { lines: 3 } }, 'send') === true);
    ok('nothing on the shelf and nothing at printers: no button', !w.D.invNeeds({ inStoreRfd: 0, ppc: { lines: 3 } }, 'send'));
  }
  {
    const w = deskWorld({ entries: [entry('P1', [mv('receipt', { id: 'R1', qty: 5000 })])] });
    const p = (await twoDraws(w)).second['SHEETING 82'];
    ok('more at printers than short: short stops at 0 and no PO is raised', p.short === 0 && p.greigeM === 0 && w.D.invNeedState({ ppc: p }) === 'ok');
  }
  {
    const w = deskWorld({ entries: [entry('P3', [mv('receipt', { id: 'R9', qty: 700, code: 'P3' })])] });
    const p = (await twoDraws(w)).second['SHEETING 82'];
    ok('cloth at a printer PPC has no waiting line for does not shrink the PO', p.short === 1000 && p.atPrinters === 0);
  }

  console.log('== a failed ledger read falls back quietly ==');
  {
    const w = deskWorld({ readFails: true, entries: sheeting() });
    const p = (await twoDraws(w)).second['SHEETING 82'];
    ok('read refused: figures and button are as without the feature', p.short === 1000 && p.atPrinters === 0 && !w.D.invNeeds({ inStoreRfd: 0, ppc: p }, 'send'));
    ok('the console says why, naming the screen', w.warns.some(x => /Inventory printer stock/.test(x) && /permission denied/.test(x)), w.warns.join(' | '));
    const bad = sheeting(); bad[1].book.failed = true;
    const w2 = deskWorld({ entries: bad });
    const p2 = (await twoDraws(w2)).second['SHEETING 82'];
    ok('one printer\'s book unreadable: nothing is counted (an empty book is not "nothing held")', p2.short === 1000 && p2.atPrinters === 0);
    ok('and the console says it once', w2.warns.filter(x => /could not be read/.test(x)).length === 1, w2.warns.join(' | '));
  }

  console.log('== the Send window opens with the printer\'s cloth ticked, once ==');
  {
    const pre = piece(CH, 'function plcPreUseOnEmptyShelf(');
    const tickFn = piece(CH, 'function plcUseTick(');
    const build = o => {
      const used = new Set(), ticked = new Set();
      const ctx = { Set, Object, FLOW_CH_COVER: { fab: { 'SHEETING 82': { free: o.shelf } } }, flowFabKey: UC, psaOn: () => o.on !== false,
        flowShWhyNot: (S, l) => (l.blocked ? 'blocked' : ''), plcUseWhy: (S, l) => (l.noPrinterCloth ? 'none' : '') };
      vm.createContext(ctx);
      vm.runInContext(pre + '\n' + tickFn + '\n;globalThis.__P = { plcPreUseOnEmptyShelf };', ctx);
      const S = { plc: o.plc !== false, fabric: 'Sheeting 82', use: used, tick: ticked, lines: [{ key: 'a' }, { key: 'b', noPrinterCloth: true }, { key: 'c', blocked: true }] };
      ctx.__P.plcPreUseOnEmptyShelf(S);
      return S;
    };
    const S = build({ shelf: 0 });
    ok('empty shelf: the line whose printer holds cloth is ticked "Use fabric at printer" and itself', S.use.has('a') && S.tick.has('a'));
    ok('a line whose printer holds none stays as it is', !S.use.has('b') && !S.tick.has('b'));
    ok('a line that cannot go at all stays as it is', !S.use.has('c') && !S.tick.has('c'));
    ok('cloth on the shelf: nothing is pre-ticked (the store chooses)', build({ shelf: 40 }).use.size === 0);
    ok('switch off: nothing is pre-ticked', build({ shelf: 0, on: false }).use.size === 0);
    ok('Printer ledger card off in this window: nothing is pre-ticked', build({ shelf: 0, plc: false }).use.size === 0);
    const show = piece(CH, 'function flowShelfChallanShow(');
    ok('only a freshly opened window is pre-ticked, never a redraw that keeps the person\'s own untick', /if \(!keep\) plcPreUseOnEmptyShelf\(S\);/.test(show));
  }

  console.log('== OFF when this device says 0 (the real switch code); ON when it has kept nothing ==');
  {
    const w = deskWorld({ real: true, entries: sheeting() });   // psaOn is the real one
    ok('on for a device that has kept nothing (Ravi, 7 Dec: on for everybody)', w.ledger.L.psaOn() === true);
    w.ledger.store.printerStockAlloc = '0';   // this device switches it off
    const r = await twoDraws(w), p = r.second['SHEETING 82'];
    ok('the real switch is off on a device that says 0', w.ledger.L.psaOn() === false);
    ok('the Inventory reads no ledger at all', w.reads() === 0, 'reads ' + w.reads());
    ok('and is not drawn again for a read that never happened', w.renders.length === 0);
    ok("figures are today's: short 1,000, Raise PO 1,053, nothing at printers", p.short === 1000 && p.greigeM === Math.ceil(1000 / 0.95) && p.atPrinters === 0 && p.atPrintersPcs === 0 && p.atPrintersLoosePcs === 0, JSON.stringify(p));
    ok('no Send to printer on an empty shelf, no "at printers" words', !w.D.invNeeds({ inStoreRfd: 0, ppc: p }, 'send') && w.D.invAtPrintersText(p) === '');
    ok('the cover bar is the shelf alone (0%)', w.D.invCoverPct(p) === 0);
    const sameAsNoLedger = deskWorld({ real: true, entries: [] });
    sameAsNoLedger.ledger.store.printerStockAlloc = '0';
    const q = (await twoDraws(sameAsNoLedger)).second['SHEETING 82'];
    ok('identical to a desk with no printer cloth anywhere', JSON.stringify(p) === JSON.stringify(q));
  }

  console.log('== after a challan sets cloth aside, the next draw reads again ==');
  {
    const w = deskWorld({ entries: sheeting() });
    await twoDraws(w);
    ok('first read', w.reads() === 1 && w.D.gdPpcMap()['SHEETING 82'].atPrinters === 663);
    w.D.gdPrinterStockForget();
    ok('forgetting clears the figures at once (nothing stale is shown) and the shared cache', w.D.gdPpcMap()['SHEETING 82'].atPrinters === 0 && w.forgot() === 1);
    await tick(); await tick();
    ok('the draw after it reads the ledgers again', w.reads() === 2, 'reads ' + w.reads());
    const send = piece(GD, 'function gdSendToPrinter(');
    ok('Send to printer forgets before it redraws', /flowShelfChallanOpen\(fabric, function \(no, said\) \{\s+gdPrinterStockForget\(\);/.test(send));
  }

  console.log('== the switch itself ==');
  {
    const { L, store } = ledgerWorld();
    ok('on for a device that has kept nothing', L.psaOn() === true);
    L.psaSaveFlag(false); ok('off after sign-in found config/flags.printerStockAlloc false', L.psaOn() === false);
    L.psaSaveFlag(true); ok('on again when the flag is taken away', L.psaOn() === true);
    store.printerStockAlloc = '1'; ok('this device\'s own 1 wins', L.psaOn() === true);
    store.printerStockAlloc = '0'; L.psaSaveFlag(true); ok('this device\'s own 0 wins', L.psaOn() === false);
    const auth = read(path.join(APP, 'core/auth.js'));
    ok('sign-in switches it off only when the flag is explicitly false', /psaSaveFlag\(!\(d && d\.printerStockAlloc === false\)\)/.test(auth));
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('TEST CRASHED', e); process.exit(2); });
