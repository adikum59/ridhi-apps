/* B2B PRINTER STOCK (Ravi, 3 Dec): the B2B order dialog says what printers hold for each line (show only), and a cancelled or
 * smaller line gives back what was set aside for it. Loads the real ledger core and the real orders/b2b-printer-stock.js with
 * small fakes (an in-memory database, made-up printers, orders and fabrics).
 *   node tests/b2b-printer-stock-test.js
 *   B2BPS_FILE=<broken b2b-printer-stock.js> node tests/b2b-printer-stock-test.js */
const fs = require('fs'), vm = require('vm'), path = require('path');
const APP = path.join(__dirname, '..', 'src', 'app');
const file = (env, rel) => (process.env[env] ? path.resolve(process.env[env]) : path.join(APP, rel));
let pass = 0, fail = 0;
const ok = (name, cond, info) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (info ? ' -- ' + info : '')); } };
const nf = n => (+n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const UC = s => String(s == null ? '' : s).trim().toUpperCase();

/* A fresh page: in-memory database, two printers, one B2B order (SKU S1, 30 pcs, size 60x90, fabric bagru). */
function world(opt) {
  opt = opt || {};
  const db = { pt_printerLedger: { byPrinter: {}, sizes: opt.avg ? { '60×90': { metresPerPc: 0.5 } } : {} }, pt_vendorChallans: {} };
  const reads = [], patches = [];
  const get = (p) => p.split('/').reduce((o, k) => (o == null ? o : o[k]), db);
  const set = (p, v) => { const ks = p.split('/'); let o = db; ks.slice(0, -1).forEach(k => { o = o[k] = o[k] || {}; }); o[ks[ks.length - 1]] = v; };
  const store = {};
  const order = { _id: 'B2B-1', channel: opt.channel || 'B2B', status: 'approved', lines: [{ sku: 'S1', qty: 30, size: '60x90' }] };
  const ctx = { console: { warn: () => {}, log: () => {} }, Date, Math, Object, Array, Promise, String, Number, JSON, Set, Map, Error, Number,
    ME: { admin: !!opt.admin, tabs: opt.tabs || [], email: 'store@x' },
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    nf, esc: s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])), obUC: UC,
    dToday: () => '2026-12-03',
    flowFabKey: UC, flowKey: (o, s) => (UC(o) + '__' + UC(s)).replace(/[.#$\[\]\/]/g, '_'),
    flowPrinters: () => [{ code: 'P1', name: 'Ar Textile' }, { code: 'P2', name: 'Other Prints' }],
    flowRows: () => [{ r: { orderNo: 'B2B-1', sku: 'S1' }, s: { plan: { fabric: { name: 'bagru' } } } }],
    cutSkuOf: () => ({ fabric: 'bagru', size: '60x90' }),
    soIsB2B: ch => UC(ch) === 'B2B', soDetailOf: () => ({ size: '60x90' }),
    SOX: { rows: [order] },
    ptGet: async p => { reads.push(p); if (opt.failRead && p.startsWith('pt_printerLedger')) throw new Error('permission denied'); return JSON.parse(JSON.stringify(get(p) === undefined ? null : get(p))); },
    ptCas: async (p, was, next) => { if (JSON.stringify(get(p) === undefined ? null : get(p)) !== JSON.stringify(was)) return true; set(p, JSON.parse(JSON.stringify(next))); return false; },
    ptPatch: async u => { if (opt.historyFails) throw new Error('no'); patches.push(u); Object.entries(u).forEach(([k, v]) => set(k, v)); },
    document: { querySelectorAll: () => opt.slots || [], getElementById: () => null } };
  const sz = t => { const m = String(t || '').match(/\d+(?:\.\d+)?/g); return m && m.length === 2 ? [parseFloat(m[0]), parseFloat(m[1])] : null; };
  const GDfake = { parseSize: sz, sizeKey: x => x.w + '×' + x.l, lineSize: x => String((x.r && x.r.size) || ''), master: () => ({}) };
  ctx.GD = GDfake; ctx.ctsParseSize = sz; ctx.ctsSizeKey = GDfake.sizeKey; ctx.ctsLineSize = GDfake.lineSize;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(APP, 'inventory/printer-ledger-core.js'), 'utf8'), ctx);
  vm.runInContext(`const plcReleaseMove = a => plMove('release', { id: plReleaseId(a.id), vendor: a.vendor, fabric: a.fabric, sizeKey: a.sizeKey, unit: a.unit, qty: a.qty, date: a.date, reason: 'challan not made', ref: { challan: a.ref.challan, lineKey: a.ref.lineKey, orderNo: a.ref.orderNo, allocId: a.id } });`, ctx);
  vm.runInContext(fs.readFileSync(file('B2BPS_FILE', 'orders/b2b-printer-stock.js'), 'utf8') + '\n;globalThis.__B = { b2bpsOn, b2bpsSaveFlag, b2bpsShows, b2bpsSlot, b2bpsFill, b2bpsReleaseOnChange, b2bpsLineText, b2bpsLoadBooks };', ctx);
  return { B: ctx.__B, ctx, db, reads, patches, order, store };
}
const move = (type, f) => Object.assign({ type, date: '2026-12-01', vendor: { code: 'P1', name: 'Ar Textile' }, fabric: 'bagru', fabKey: 'BAGRU', sizeKey: '60×90', unit: 'pcs', reason: '', note: '', ref: { challan: '', lineKey: '', orderNo: '', allocId: '' }, at: '2026-12-01T00:00:00Z', by: 't' }, f);
function put(w, code, m) { const b = w.db.pt_printerLedger.byPrinter[code] = w.db.pt_printerLedger.byPrinter[code] || { moves: {} }; b.moves[m.id] = m; }
const receipt = (w, id, qty, extra) => put(w, 'P1', move('receipt', Object.assign({ id, qty }, extra)));
const alloc = (w, id, qty, challan, extra) => put(w, 'P1', move('allocate', Object.assign({ id, qty, ref: { challan, lineKey: 'B2B-1__S1' + ((extra || {}).unit === 'm' ? '-m' : ''), orderNo: 'B2B-1', allocId: '' } }, extra)));
const slot = (qty) => { const el = { dataset: { b2bpsSku: 'S1', b2bpsQty: String(qty) }, textContent: '' }; return el; };
const on = w => { w.store.printerLedgerOrders = '1'; };
const live = (w, code) => Object.values(((w.db.pt_printerLedger.byPrinter[code] || {}).moves) || {});

(async () => {
  console.log('== the indicator ==');
  {
    const w = world({ admin: true, slots: [] }); on(w); receipt(w, 'R1', 120); receipt(w, 'R2', 85, { sizeKey: '', unit: 'm' });
    const el = slot(30); w.ctx.document.querySelectorAll = () => [el];
    await w.B.b2bpsFill(w.order);
    ok('stock with no Average: pieces and metres shown, metres not counted', el.textContent === 'Held at printer: 120 pcs · 85 m (bagru, Ar Textile) · metres are not counted as pieces: this size has no Average', el.textContent);
  }
  {
    const w = world({ admin: true }); on(w); receipt(w, 'R1', 10);
    const el = slot(30); w.ctx.document.querySelectorAll = () => [el];
    await w.B.b2bpsFill(w.order);
    ok('less than the line needs: the shortfall is said', el.textContent === 'Held at printer: 10 pcs (bagru, Ar Textile) · short 20 pcs', el.textContent);
  }
  {
    const w = world({ admin: true }); on(w);
    const el = slot(30); w.ctx.document.querySelectorAll = () => [el];
    await w.B.b2bpsFill(w.order);
    ok('nothing held: "Not in printer ledger"', el.textContent === 'Not in printer ledger');
  }
  {
    const w = world({ admin: true, avg: true }); on(w); receipt(w, 'R2', 15, { sizeKey: '', unit: 'm' });
    const el = slot(40); w.ctx.document.querySelectorAll = () => [el];
    await w.B.b2bpsFill(w.order);
    ok('metres with an Average count as pieces: 15 m at 0.5 = 30 pcs, short 10', el.textContent === 'Held at printer: 15 m (bagru, Ar Textile) · short 10 pcs', el.textContent);
  }
  {
    const w = world({ admin: true }); on(w); receipt(w, 'R1', 100); alloc(w, 'AL-C1-B2B-1__S1', 40, 'C1');
    const el = slot(30); w.ctx.document.querySelectorAll = () => [el];
    await w.B.b2bpsFill(w.order);
    ok('stock set aside for a challan is not offered (free, not on hand)', el.textContent.startsWith('Held at printer: 60 pcs'), el.textContent);
  }
  {
    const w = world({ admin: true }); w.store.printerLedgerOrders = '0'; receipt(w, 'R1', 100);
    const el = slot(30); w.ctx.document.querySelectorAll = () => [el];
    await w.B.b2bpsFill(w.order);
    ok('switch off: nothing drawn, nothing read', el.textContent === '' && w.B.b2bpsSlot(w.order, { sku: 'S1', qty: 3 }) === '' && w.reads.length === 0);
  }
  {
    const w = world({ tabs: ['ord'] }); on(w); receipt(w, 'R1', 100);
    ok('no pled right: no indicator slot', w.B.b2bpsSlot(w.order, { sku: 'S1', qty: 3 }) === '');
    const w2 = world({ tabs: ['pled'] }); on(w2);
    ok('pled right: slot is drawn', w2.B.b2bpsSlot(w2.order, { sku: 'S1', qty: 3 }).includes('data-b2bps-sku="S1"'));
    const w3 = world({ admin: true, channel: 'Amazon' }); on(w3);
    ok('a non-B2B order has no slot', w3.B.b2bpsSlot(w3.order, { sku: 'S1', qty: 3 }) === '');
  }
  {
    const w = world({ admin: true, failRead: true }); on(w);
    const el = slot(30); w.ctx.document.querySelectorAll = () => [el];
    await w.B.b2bpsFill(w.order);
    ok('a failed ledger read leaves the line blank, never "Not in printer ledger"', el.textContent === '');
  }
  {
    const w = world({ admin: true }); on(w); receipt(w, 'R1', 100);
    const els = [slot(10), slot(20), slot(30)]; w.ctx.document.querySelectorAll = () => els;
    await w.B.b2bpsFill(w.order);
    ok('one ledger read per printer for the whole dialog, not per row (2 printers x 3 reads)', w.reads.filter(p => p.startsWith('pt_printerLedger/byPrinter/')).length === 2, JSON.stringify(w.reads));
    await w.B.b2bpsFill(w.order);
    ok('drawing the dialog again soon after does not read again', w.reads.filter(p => p.startsWith('pt_printerLedger/byPrinter/')).length === 2);
  }

  console.log('== giving stock back ==');
  const change = (from, to) => ({ orderNo: 'B2B-1', sku: 'S1', from, to });
  const booked = w => { receipt(w, 'R1', 100); alloc(w, 'AL-C1-B2B-1__S1', 10, 'C1', { date: '2026-12-01', at: '2026-12-01T01:00:00Z' }); alloc(w, 'AL-C2-B2B-1__S1', 8, 'C2', { date: '2026-12-02', at: '2026-12-02T01:00:00Z' }); alloc(w, 'AL-C3-B2B-1__S1', 12, 'C3', { date: '2026-12-03', at: '2026-12-03T01:00:00Z' }); };
  const released = w => live(w, 'P1').filter(m => m.type === 'release').map(m => m.ref.allocId).sort().join();
  {
    const w = world({ admin: true }); on(w); booked(w);
    await w.B.b2bpsReleaseOnChange(change(30, 18));
    ok('reduced 30 to 18 with 30 booked: only the newest allocation (12) goes back, the difference', released(w) === 'AL-C3-B2B-1__S1', released(w));
    const h = Object.values((w.db.pt_salesOrders || {})['B2B-1'] ? w.db.pt_salesOrders['B2B-1'].printerStock : {})[0];
    ok('the order gets a history line in words', h && h.ok && h.text === 'Released 12 pcs at bagru (Ar Textile): quantity reduced from 30 to 18', JSON.stringify(h));
    await w.B.b2bpsReleaseOnChange(change(30, 18));
    ok('the same change again gives the same result (no second release, one history line)', released(w) === 'AL-C3-B2B-1__S1' && Object.keys(w.db.pt_salesOrders['B2B-1'].printerStock).length === 1);
  }
  {
    const w = world({ admin: true }); on(w); booked(w);
    await w.B.b2bpsReleaseOnChange(change(30, 0));
    ok('a cancelled line gives back everything set aside for it', live(w, 'P1').filter(m => m.type === 'release').length === 3);
    const h = Object.values(w.db.pt_salesOrders['B2B-1'].printerStock)[0];
    ok('history says why: line cancelled', h.text === 'Released 30 pcs at bagru (Ar Textile): line cancelled', h.text);
  }
  {
    const w = world({ admin: true }); on(w); booked(w);
    await w.B.b2bpsReleaseOnChange(change(40, 35));
    ok('a reduce that still covers what is booked releases nothing and writes no history', released(w) === '' && !w.patches.length);
  }
  {
    const w = world({ admin: true }); on(w); booked(w);
    w.db.pt_vendorChallans.P1 = { C3: { kind: 'held', received: '2026-12-03' } };
    await w.B.b2bpsReleaseOnChange(change(30, 0));
    ok('cloth that already went to the printer is not released', released(w) === 'AL-C1-B2B-1__S1,AL-C2-B2B-1__S1', released(w));
  }
  console.log('== a quantity still on a live challan is never released from here ==');
  const stockOf = w => Object.values(((w.db.pt_salesOrders || {})['B2B-1'] || {}).printerStock || {});
  {
    const w = world({ admin: true }); on(w); booked(w);
    w.db.pt_vendorChallans.P1 = { C3: { kind: 'held', no: 'C3' } };
    await w.B.b2bpsReleaseOnChange(change(30, 0));
    ok('line cancelled, challan C3 (12 pcs) still stands: only C1 and C2 go back; the ledger is never asked to release C3', released(w) === 'AL-C1-B2B-1__S1,AL-C2-B2B-1__S1', released(w));
    const h = stockOf(w)[0];
    ok('the order says in red what is left for the store: Challan C3 still asks Ar Textile to use 12 pcs — cancel it to free them.',
      h && h.ok === false && h.text.includes('Challan C3 still asks Ar Textile to use 12 pcs — cancel it to free them.') && h.text.startsWith('Released 18 pcs at bagru'), JSON.stringify(h));
  }
  {
    const w = world({ admin: true }); on(w); booked(w);
    w.db.pt_vendorChallans.P1 = { C3: { kind: 'held', no: 'C3' } };
    await w.B.b2bpsReleaseOnChange(change(30, 18));
    const h = stockOf(w)[0];
    ok('reduced 30 to 18 and the 12 that would go back sit on a live challan: nothing is released, the note says so in red', released(w) === '' && h && h.ok === false && /Challan C3 still asks Ar Textile to use 12 pcs/.test(h.text), JSON.stringify(h));
  }
  {
    const w = world({ admin: true }); on(w); booked(w);
    w.db.pt_vendorChallans.P1 = { C3: { kind: 'held', no: 'C3', cancelled: { at: 'x', why: 'wrong printer' } } };
    await w.B.b2bpsReleaseOnChange(change(30, 18));
    ok('a cancelled challan has already set its pieces free: only 18 stay booked, so nothing is released and nothing is said', released(w) === '' && !stockOf(w).length, JSON.stringify(stockOf(w)));
  }
  console.log('== pieces the printer has already used are not still booked ==');
  {
    const w = world({ admin: true }); on(w); booked(w);
    w.db.pt_vendorChallans.P1 = { C3: { kind: 'held', no: 'C3', received: { at: '2026-12-03T05:00:00Z' } } };
    await w.B.b2bpsReleaseOnChange(change(30, 18));
    ok('reduced 30 to 18 with 12 already used: 18 - 12 = 6 may stay booked, so C2 and C1 (18) go back and C3 is left alone', released(w) === 'AL-C1-B2B-1__S1,AL-C2-B2B-1__S1', released(w));
    const w2 = world({ admin: true }); on(w2); booked(w2);
    w2.db.pt_vendorChallans.P1 = { C3: { kind: 'held', no: 'C3', received: { at: '2026-12-03T05:00:00Z' } } };
    await w2.B.b2bpsReleaseOnChange(change(30, 10));
    ok('reduced below what was already used: the allowance is 0, never negative: everything not used goes back', released(w2) === 'AL-C1-B2B-1__S1,AL-C2-B2B-1__S1', released(w2));
  }
  console.log('== the Average is read the way the import saved it ==');
  {
    const w = world({ admin: true }); on(w); w.ctx.soDetailOf = () => ({ size: '60.5x90' });
    w.db.pt_printerLedger.sizes = { '60_5×90': { metresPerPc: 0.5 } };   // saved under plKey(size key): no dot in a Firebase key
    receipt(w, 'R1', 50, { sizeKey: '', unit: 'm' }); alloc(w, 'AL-C1-B2B-1__S1-m', 10, 'C1', { unit: 'm', sizeKey: '', date: '2026-12-01' });
    await w.B.b2bpsReleaseOnChange(change(30, 0));
    const h = stockOf(w)[0];
    ok('metres set aside for a 60.5 x 90 line count as pieces (10 m at 0.5 = 20 pcs) and are given back', released(w) === 'AL-C1-B2B-1__S1-m' && h && h.text.startsWith('Released 20 pcs'), JSON.stringify(h));
  }
  {
    const w = world({ admin: true }); w.store.printerLedgerOrders = '0'; booked(w);
    await w.B.b2bpsReleaseOnChange(change(30, 0));
    ok('switch off: nothing released', released(w) === '' && !w.patches.length);
    const w2 = world({ admin: true }); on(w2); booked(w2); w2.ctx.SOX.rows[0].channel = 'Amazon';
    await w2.B.b2bpsReleaseOnChange(change(30, 0));
    ok('not a B2B order: nothing released', released(w2) === '');
  }
  {
    const w = world({ admin: true }); on(w); booked(w);
    w.ctx.plSave = async () => { throw new Error('ledger refused'); };
    let threw = false;
    try { await w.B.b2bpsReleaseOnChange(change(30, 0)); } catch (e) { threw = true; }
    const h = Object.values(w.db.pt_salesOrders['B2B-1'].printerStock)[0];
    ok('a refused release does not throw (the cancel stays saved)', !threw);
    ok('and leaves a visible note on the order: stock at printer not released, tell store', h && h.ok === false && /not released.*tell store/.test(h.text), JSON.stringify(h));
  }
  {
    /* the ledger of one printer cannot be read: that is not "nothing set aside" -- nothing is released, and the order says so in red */
    const w = world({ admin: true, failRead: true }); on(w); booked(w);
    let threw = false;
    try { await w.B.b2bpsReleaseOnChange(change(30, 0)); } catch (e) { threw = true; }
    const h = Object.values((w.db.pt_salesOrders || {})['B2B-1'] ? w.db.pt_salesOrders['B2B-1'].printerStock : {})[0];
    ok('a ledger that cannot be read releases nothing and does not throw', !threw && released(w) === '', released(w));
    ok('…and the order gets the red "not released, tell store" line (not silence)', h && h.ok === false && /not released.*tell store/.test(h.text), JSON.stringify(h));
  }
  {
    const w = world({ admin: true, historyFails: true }); on(w); booked(w);
    let threw = false;
    try { await w.B.b2bpsReleaseOnChange(change(30, 0)); } catch (e) { threw = true; }
    ok('a failed history write does not throw either; the ledger release still stands', !threw && live(w, 'P1').filter(m => m.type === 'release').length === 3);
  }
  {
    const w = world({}); w.B.b2bpsSaveFlag(true);
    ok('the switch is read from the saved flag', w.B.b2bpsOn() === true);
    w.store.printerLedgerOrders = '0';
    ok('a device override of 0 wins', w.B.b2bpsOn() === false);
    const d = world({});
    ok('ON by default: a browser that kept nothing is on', d.B.b2bpsOn() === true);
    d.B.b2bpsSaveFlag(false); ok('config/flags false (kept as printerLedgerOrdersOff) = off', d.B.b2bpsOn() === false);
    d.store.printerLedgerOrders = '1'; ok('a device override of 1 beats the kept off', d.B.b2bpsOn() === true);
    d.B.b2bpsSaveFlag(true); delete d.store.printerLedgerOrders; ok('saving on removes the kept off', d.B.b2bpsOn() === true && !('printerLedgerOrdersOff' in d.store));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
