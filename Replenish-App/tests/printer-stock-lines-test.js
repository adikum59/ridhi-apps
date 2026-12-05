/* PRINTER STOCK ON LINES (Ravi, 3 Dec): under a PPC line, a Shopify order's items and an Order Console line, one grey sentence says what
 * the printers hold for it (show only). Loads the real ledger core, the real orders/b2b-printer-stock.js (it owns the wording) and the real
 * orders/printer-stock-lines.js with small fakes (an in-memory database that records every write, made-up printers, SKUs and fabrics).
 *   node tests/printer-stock-lines-test.js
 *   PSL_FILE=<broken printer-stock-lines.js> node tests/printer-stock-lines-test.js
 *   B2BPS_FILE=<broken b2b-printer-stock.js> / GD_FILE=<broken greige-desk.js> node tests/printer-stock-lines-test.js */
const fs = require('fs'), vm = require('vm'), path = require('path');
const APP = path.join(__dirname, '..', 'src', 'app');
const file = (env, rel) => (process.env[env] ? path.resolve(process.env[env]) : path.join(APP, rel));
let pass = 0, fail = 0;
const ok = (name, cond, info) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (info ? ' -- ' + info : '')); } };
const nf = n => (+n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const UC = s => String(s == null ? '' : s).trim().toUpperCase();
const ESC = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"' };

/* A fresh page: in-memory database, two printers, fabric bagru, SKU S1 whose master size is 60x90. Every write is recorded in `writes`. */
function world(opt) {
  opt = opt || {};
  const db = { pt_printerLedger: { byPrinter: {}, sizes: opt.avg ? { '60×90': { metresPerPc: 0.5 } } : {} }, pt_vendorChallans: {} };
  const reads = [], writes = [], warns = [];
  const get = p => p.split('/').reduce((o, k) => (o == null ? o : o[k]), db);
  const set = (p, v) => { const ks = p.split('/'); let o = db; ks.slice(0, -1).forEach(k => { o = o[k] = o[k] || {}; }); o[ks[ks.length - 1]] = v; };
  const store = {};
  const master = { S1: { fabric: 'bagru', size: '60x90' } };
  const ctx = { console: { warn: (...a) => warns.push(a.join(' ')), log: () => {} }, Date, Math, Object, Array, Promise, String, Number, JSON, Set, Map, Error,
    ME: { admin: !!opt.admin, tabs: opt.tabs || [], email: 'store@x' },
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    nf, esc: s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])), obUC: UC,
    dToday: () => '2026-12-03',
    flowFabKey: UC, flowKey: (o, s) => (UC(o) + '__' + UC(s)).replace(/[.#$\[\]\/]/g, '_'),
    flowPrinters: () => [{ code: 'P1', name: 'Ar Textile' }, { code: 'P2', name: 'Other Prints' }],
    flowRows: () => [{ r: { orderNo: 'SO-1', sku: 'S1' }, s: { plan: { fabric: { name: 'bagru' } } } }],
    cutSkuOf: sku => master[UC(sku)] || null,
    ptGet: async p => { reads.push(p); if (opt.failRead && p.startsWith('pt_printerLedger')) throw new Error('permission denied'); return JSON.parse(JSON.stringify(get(p) === undefined ? null : get(p))); },
    ptCas: async (p, was, next) => { writes.push('ptCas ' + p); set(p, JSON.parse(JSON.stringify(next))); return false; },
    ptPatch: async u => { writes.push('ptPatch ' + Object.keys(u).join()); },
    ptPut: async p => { writes.push('ptPut ' + p); },
    saveShopMeta: () => { writes.push('saveShopMeta'); } };
  const sz = t => { const m = String(t || '').match(/\d+(?:\.\d+)?/g); return m && m.length === 2 ? [parseFloat(m[0]), parseFloat(m[1])] : null; };
  /* as the Greige Desk answers it: the line's own size, else the master row's */
  const lineSize = x => String((x.r && x.r.size) || '').trim() || String((master[UC(x.r && x.r.sku)] || {}).size || '');
  ctx.GD = { parseSize: sz, sizeKey: x => x.w + '×' + x.l, lineSize, master: () => ({}) };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(APP, 'inventory/printer-ledger-core.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(APP, 'shopify/orders-to-make.js'), 'utf8').split(/\r?\n/).find(l => l.startsWith('const shpOrderNo = ')), ctx);   // the real rule that names a Shopify order's production number
  vm.runInContext(fs.readFileSync(file('B2BPS_FILE', 'orders/b2b-printer-stock.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(file('PSL_FILE', 'orders/printer-stock-lines.js'), 'utf8') + '\n;globalThis.__P = { pslOn, pslSaveFlag, pslShows, pslSlot, pslOrderSlots, pslFill };', ctx);
  return { P: ctx.__P, ctx, db, reads, writes, warns, store };
}
const move = (type, f) => Object.assign({ type, date: '2026-12-01', vendor: { code: 'P1', name: 'Ar Textile' }, fabric: 'bagru', fabKey: 'BAGRU', sizeKey: '60×90', unit: 'pcs', reason: '', note: '', ref: { challan: '', lineKey: '', orderNo: '', allocId: '' }, at: '2026-12-01T00:00:00Z', by: 't' }, f);
function put(w, code, m) { const b = w.db.pt_printerLedger.byPrinter[code] = w.db.pt_printerLedger.byPrinter[code] || { moves: {} }; b.moves[m.id] = m; }
const receipt = (w, id, qty, extra) => put(w, 'P1', move('receipt', Object.assign({ id, qty }, extra)));
const setAside = (w, id, qty, challan, orderNo) => put(w, 'P1', move('allocate', { id, qty, ref: { challan, lineKey: (orderNo || 'SO-1') + '__S1', orderNo: orderNo || 'SO-1', allocId: '' } }));
const on = w => { w.store.printerLedgerLines = '1'; };

/* The empty sentences in a drawn html piece, as the page would find them: one fake element per slot, its dataset read from the attributes. */
function slotsIn(html) {
  return [...String(html).matchAll(/<span[^>]*data-psl-sku="[^"]*"[^>]*><\/span>/g)].map(m => {
    const dataset = {};
    [...m[0].matchAll(/data-psl-([a-z]+)="([^"]*)"/g)].forEach(a => { dataset['psl' + a[1][0].toUpperCase() + a[1].slice(1)] = a[2].replace(/&(amp|lt|gt|quot);/g, x => ESC[x]); });
    return { dataset, textContent: '', nextElementSibling: { textContent: '' } };   // the red note the screen draws right after the sentence
  });
}
const rootOf = els => ({ querySelectorAll: () => els });
const line = (qty, extra) => Object.assign({ orderNo: 'SO-1', sku: 'S1', size: '60x90', qty }, extra);
/* one PPC-style line, drawn and filled */
async function showLine(w, l) { const els = slotsIn(w.P.pslSlot(l)); await w.P.pslFill(rootOf(els)); return els.length ? els[0].textContent : null; }
const printerReads = w => w.reads.filter(p => p.startsWith('pt_printerLedger/byPrinter/')).length;
const openOrder = items => ({ no: 'SO-1', items });

(async () => {
  console.log('== the sentence ==');
  {
    const w = world({ admin: true }); on(w); receipt(w, 'R1', 120); receipt(w, 'R2', 85, { sizeKey: '', unit: 'm' });
    const t = await showLine(w, line(30));
    ok('stock with no Average: pieces and metres shown, metres not counted as pieces', t === 'Held at printer: 120 pcs · 85 m (bagru, Ar Textile) · metres are not counted as pieces: this size has no Average', t);
  }
  {
    const w = world({ admin: true }); on(w);
    const t = await showLine(w, line(30));
    ok('nothing held: "Not in printer ledger"', t === 'Not in printer ledger', t);
  }
  {
    const w = world({ admin: true }); on(w); receipt(w, 'R2', 85, { sizeKey: '', unit: 'm' });
    const t = await showLine(w, line(30));
    ok('metres only, no Average: metres stay metres and the whole need is short', t === 'Held at printer: 85 m (bagru, Ar Textile) · metres are not counted as pieces: this size has no Average · short 30 pcs', t);
  }
  {
    const w = world({ admin: true, avg: true }); on(w); receipt(w, 'R2', 15, { sizeKey: '', unit: 'm' });
    const t = await showLine(w, line(40));
    ok('metres with an Average count as pieces: 15 m at 0.5 = 30 pcs, short 10', t === 'Held at printer: 15 m (bagru, Ar Textile) · short 10 pcs', t);
  }
  {
    const w = world({ admin: true }); on(w); receipt(w, 'R1', 100); setAside(w, 'AL-C1-SO-1__S1', 40, 'C1');
    const t = await showLine(w, line(30));
    ok('stock set aside for a challan is not offered: free stock, not on hand (60, not 100)', t.startsWith('Held at printer: 60 pcs'), t);
  }
  {
    const w = world({ admin: true }); on(w); receipt(w, 'R1', 100);
    const t = await showLine(w, line(30, { size: '' }));
    ok('a line with no size of its own takes the master row\'s (60x90)', t.startsWith('Held at printer: 100 pcs'), t);
    const w2 = world({ admin: true }); on(w2); receipt(w2, 'R1', 100);
    const t2 = await showLine(w2, line(30, { size: '90x120' }));
    ok('a line with its own size looks for that size, not the master\'s', t2 === 'Not in printer ledger', t2);
  }
  {
    const w = world({ admin: true }); on(w);
    const html = w.P.pslSlot(line(5, { sku: 'A"<b>', orderNo: 'O&1' }));
    ok('the slot is text only: SKU and order are escaped, never raw markup', !/<b>/.test(html) && html.includes('A&quot;&lt;b&gt;') && html.includes('O&amp;1'), html);
  }

  console.log('== Shopify orders ==');
  {
    const w = world({ admin: true }); on(w); receipt(w, 'R1', 100);
    const els = slotsIn(w.P.pslOrderSlots(openOrder([{ sku: 'S1', qty: 30 }, { sku: 'S2', qty: 5 }])));
    await w.P.pslFill(rootOf(els));
    ok('an open order: one sentence per item, each starting with its SKU', els.length === 2 && els[0].textContent === 'S1: Held at printer: 100 pcs (bagru, Ar Textile)' && els[1].textContent === 'S2: Not in printer ledger', els.map(e => e.textContent).join(' | '));
    ok('one read of the ledger for both sentences (2 printers)', printerReads(w) === 2, JSON.stringify(w.reads));
  }
  {
    const w = world({ admin: true }); on(w);
    const items = [{ sku: 'S1', qty: 1 }];
    const flagged = k => Object.assign(openOrder(items), { [k]: k === 'shippedAt' ? '2026-12-02' : true });
    ok('a shipped or MCF-done order draws nothing at all', ['shippedAt', 'mcfDone'].every(k => w.P.pslOrderSlots(flagged(k)) === ''));
    ok('a cancelled or charged-back order draws only the note slot: never a sentence', ['cancelled', 'chargeback'].every(k => { const h = w.P.pslOrderSlots(flagged(k)); return slotsIn(h).length === 1 && h.includes('data-psl-closed="1"') && h.includes('display:none'); }));
    ok('an open order\'s slot is not marked closed', !w.P.pslOrderSlots(openOrder(items)).includes('data-psl-closed'));
    ok('an item with no SKU gets no sentence', w.P.pslOrderSlots(openOrder([{ sku: '', name: 'Loose cloth', qty: 2 }])) === '');
    ok('at most four items of an order get a sentence', slotsIn(w.P.pslOrderSlots(openOrder([1, 2, 3, 4, 5, 6].map(n => ({ sku: 'K' + n, qty: 1 }))))).length === 4);
  }

  console.log('== stock still set aside for a line that no longer needs it ==');
  const copy = (w, no, extra) => { const all = w.db.pt_vendorChallans.P1 = w.db.pt_vendorChallans.P1 || {}; all[no] = Object.assign({ kind: 'held' }, extra); };
  const NOTE = 'Stock still set aside at Ar Textile (40 pcs, challan C1) — tell store to cancel the challan.';
  /* 100 pcs on the shelf, 40 of them set aside for SO-1 / S1 on challan C1, whose copy at the printer stands */
  const standing = (opt, orderNo) => { const w = world(Object.assign({ admin: true }, opt)); on(w); receipt(w, 'R1', 100); setAside(w, 'AL-C1-' + (orderNo || 'SO-1') + '__S1', 40, 'C1', orderNo); copy(w, 'C1'); return w; };
  const SHOP_NO = 'SHP-1001';   // the production number of Shopify order #1001: what its set-asides carry
  async function drawn(w, l) { const els = slotsIn(w.P.pslSlot(l)); await w.P.pslFill(rootOf(els)); return els.length ? { sentence: els[0].textContent, note: els[0].nextElementSibling.textContent } : null; }
  {
    const w = standing();
    const d = await drawn(w, line(30));
    ok('a line made smaller (30) than the 40 set aside, challan standing: the red note names printer, pieces and challan', d.note === NOTE, d.note);
    ok('…and the grey sentence is still there beside it', d.sentence.startsWith('Held at printer: 60 pcs'), d.sentence);
    ok('a line that still needs what is set aside (40, 50) has no note', (await drawn(standing(), line(40))).note === '' && (await drawn(standing(), line(50))).note === '');
    ok('a line with no quantity is never judged: a missing figure is not a cancelled line', (await drawn(standing(), line(0))).note === '' && (await drawn(standing(), line(''))).note === '');
  }
  {
    const w = standing();
    const d = await drawn(w, line(30, { closed: true }));
    ok('a cancelled line: no sentence, only the red note', d.sentence === '' && d.note === NOTE, JSON.stringify(d));
    const w0 = world({ admin: true }); on(w0); receipt(w0, 'R1', 100);
    const d0 = await drawn(w0, line(30, { closed: true }));
    ok('a cancelled line with stock on the shelf but none set aside: nothing at all, not "Not in printer ledger"', d0.sentence === '' && d0.note === '', JSON.stringify(d0));
  }
  {
    const cancelled = standing(); copy(cancelled, 'C1', { cancelled: true });
    ok('challan cancelled: no note (the ledger frees that stock itself)', (await drawn(cancelled, line(30, { closed: true }))).note === '');
    const none = world({ admin: true }); on(none); receipt(none, 'R1', 100); setAside(none, 'AL-C1-SO-1__S1', 40, 'C1');
    ok('challan never made (no printer copy): no note', (await drawn(none, line(30, { closed: true }))).note === '');
    const used = standing(); copy(used, 'C1', { received: true });
    ok('the printer already received the challan: those pieces are used, no note', (await drawn(used, line(30, { closed: true }))).note === '');
    const byHand = standing(); put(byHand, 'P1', move('release', { id: 'RL-AL-C1-SO-1__S1', qty: 40, ref: { challan: 'C1', lineKey: 'SO-1__S1', orderNo: 'SO-1', allocId: 'AL-C1-SO-1__S1' } }));
    ok('already released by hand: no note', (await drawn(byHand, line(30, { closed: true }))).note === '');
    const other = standing();
    ok('stock set aside for another order is not this line\'s note', (await drawn(other, line(30, { closed: true, orderNo: 'SO-2' }))).note === '');
  }
  {
    const w = standing(); put(w, 'P2', move('allocate', { id: 'AL-C2-SO-1__S1', qty: 10, vendor: { code: 'P2', name: 'Other Prints' }, ref: { challan: 'C2', lineKey: 'SO-1__S1', orderNo: 'SO-1', allocId: '' } })); copy(w, 'C2'); w.db.pt_vendorChallans.P2 = { C2: { kind: 'held' } }; delete w.db.pt_vendorChallans.P1.C2;
    const d = await drawn(w, line(30, { closed: true }));
    ok('two printers hold stock for a cancelled line: both are named in one note', d.note === 'Stock still set aside at Ar Textile (40 pcs, challan C1), Other Prints (10 pcs, challan C2) — tell store to cancel the challan.', d.note);
  }
  console.log('== Shopify: cancelled and shipped orders ==');
  {
    const items = [{ sku: 'S1', qty: 40 }, { sku: 'S2', qty: 1 }], order = extra => Object.assign({ no: '#1001', items }, extra);
    const fillAll = async (w, o) => { const els = slotsIn(w.P.pslOrderSlots(o)); await w.P.pslFill(rootOf(els)); return els; };
    for (const k of ['cancelled', 'chargeback']) {
      const els = await fillAll(standing({}, SHOP_NO), order({ [k]: true }));
      ok('a ' + k + ' order with stock still set aside: its item says so (SKU first), and no sentence anywhere',
        els.length === 2 && els[0].nextElementSibling.textContent === 'S1: ' + NOTE && els[1].nextElementSibling.textContent === '' && els.every(e => e.textContent === ''), els.map(e => e.nextElementSibling.textContent).join(' | '));
    }
    const clean = await fillAll(standing({}, SHOP_NO), order({ cancelled: true, items: [{ sku: 'S2', qty: 1 }] }));
    ok('a cancelled order with nothing set aside: nothing shown (not "Not in printer ledger")', clean.length === 1 && clean[0].textContent === '' && clean[0].nextElementSibling.textContent === '');
    const w = standing({}, SHOP_NO);
    ok('the Shopify slot is keyed by the production number SHP-1001, not the shop number #1001', /data-psl-order="SHP-1001"/.test(w.P.pslOrderSlots(order({}))) && !/#1001/.test(w.P.pslOrderSlots(order({}))));
    ok('a shipped order, or one MCF-done, shows nothing even with stock still set aside', ['shippedAt', 'mcfDone', 'cancelled+shipped'].every(k => w.P.pslOrderSlots(k === 'cancelled+shipped' ? order({ cancelled: true, shippedAt: '2026-12-02' }) : order({ [k]: k === 'shippedAt' ? '2026-12-02' : true })) === ''));
    const open = await fillAll(standing({}, SHOP_NO), order({ items: [{ sku: 'S1', qty: 30 }] }));
    ok('an open order whose item was made smaller (30 of the 40 set aside): sentence and note, each starting with the SKU', open[0].textContent.startsWith('S1: Held at printer') && open[0].nextElementSibling.textContent === 'S1: ' + NOTE);
    const off = world({ admin: true }); off.store.printerLedgerLines = '0';
    ok('switch off: a cancelled order draws nothing', off.P.pslOrderSlots(order({ cancelled: true })) === '');
    const noRight = world({ tabs: ['ord'] }); on(noRight);
    ok('no pled right: a cancelled order draws nothing', noRight.P.pslOrderSlots(order({ cancelled: true })) === '');
  }

  console.log('== switch, rights, reads ==');
  {
    const w = world({ admin: true }); w.store.printerLedgerLines = '0'; receipt(w, 'R1', 100);
    ok('switch off: no slot', w.P.pslSlot(line(3)) === '' && w.P.pslOrderSlots(openOrder([{ sku: 'S1', qty: 3 }])) === '');
    const el = { dataset: { pslSku: 'S1', pslOrder: 'SO-1', pslSize: '60x90', pslQty: '3' }, textContent: '' };
    await w.P.pslFill(rootOf([el]));
    ok('switch off: nothing filled and nothing read', el.textContent === '' && w.reads.length === 0);
  }
  {
    const w = world({ tabs: ['ord'] }); on(w); receipt(w, 'R1', 100);
    ok('no pled right: no slot', w.P.pslSlot(line(3)) === '' && w.P.pslOrderSlots(openOrder([{ sku: 'S1', qty: 3 }])) === '');
    const el = { dataset: { pslSku: 'S1', pslOrder: 'SO-1', pslSize: '60x90', pslQty: '3' }, textContent: '' };
    await w.P.pslFill(rootOf([el]));
    ok('no pled right: nothing filled and nothing read', el.textContent === '' && w.reads.length === 0);
    const w2 = world({ tabs: ['pled'] }); on(w2);
    ok('a pled holder gets the slot', w2.P.pslSlot(line(3)).includes('data-psl-sku="S1"'));
    const w3 = world({ admin: true }); on(w3);
    ok('an admin gets the slot', w3.P.pslSlot(line(3)).includes('data-psl-sku="S1"'));
  }
  {
    const w = world({ admin: true }); on(w); receipt(w, 'R1', 100);
    const els = [10, 20, 30].map(q => slotsIn(w.P.pslSlot(line(q)))[0]);
    await w.P.pslFill(rootOf(els));
    ok('one ledger read per printer for the whole screen, not per row (2 printers x 3 rows)', printerReads(w) === 2, JSON.stringify(w.reads));
    await w.P.pslFill(rootOf(els));
    ok('drawing again soon after does not read again', printerReads(w) === 2);
  }
  {
    const w = world({ admin: true }); on(w); receipt(w, 'R1', 100);
    const a = slotsIn(w.P.pslSlot(line(10))), b = slotsIn(w.P.pslSlot(line(20)));
    await Promise.all([w.P.pslFill(rootOf(a)), w.P.pslFill(rootOf(b))]);
    ok('two draws at once share one read', printerReads(w) === 2 && a[0].textContent.startsWith('Held at') && b[0].textContent.startsWith('Held at'), JSON.stringify(w.reads));
  }
  {
    const w = world({ admin: true }); on(w);
    await w.P.pslFill(rootOf([]));
    ok('a screen with no lines reads nothing', w.reads.length === 0);
  }

  console.log('== a failed read ==');
  {
    const w = world({ admin: true, failRead: true }); on(w);
    const t = await showLine(w, line(30));
    ok('a failed read leaves the sentence blank, never "Not in printer ledger"', t === '', JSON.stringify(t));
    ok('and the console says why', w.warns.some(x => /could not be read/.test(x)), JSON.stringify(w.warns));
    const el = { dataset: { pslSku: 'S1', pslOrder: 'SO-1', pslSize: '60x90', pslQty: '3' }, textContent: '' };
    let threw = false;
    try { await w.P.pslFill(rootOf([el])); } catch (e) { threw = true; }
    ok('and nothing throws into the screen', !threw && el.textContent === '');
  }
  {
    const w = world({ admin: true }); on(w); receipt(w, 'R1', 100);
    w.ctx.flowPrinters = () => { throw new Error('printer list down'); };
    const t = await showLine(w, line(30));
    ok('any other failure while filling is quiet too: blank, a console line, no throw', t === '' && w.warns.some(x => /printer list down/.test(x)), JSON.stringify(w.warns));
  }

  console.log('== nothing is written ==');
  {
    const w = world({ admin: true }); on(w); receipt(w, 'R1', 100); setAside(w, 'AL-C1-SO-1__S1', 10, 'C1');
    const html = w.P.pslSlot(line(30)) + w.P.pslOrderSlots(openOrder([{ sku: 'S1', qty: 30 }, { sku: 'S2', qty: 2 }]));
    await w.P.pslFill(rootOf(slotsIn(html)));
    await w.P.pslFill(rootOf([]));
    ok('drawing and filling made no write of any kind (no saved Shopify mark, no ledger move)', w.writes.length === 0, JSON.stringify(w.writes));
    const s = standing();
    await s.P.pslFill(rootOf(slotsIn(s.P.pslSlot(line(30)) + s.P.pslSlot(line(30, { closed: true })) + s.P.pslOrderSlots({ no: 'SO-1', cancelled: true, items: [{ sku: 'S1', qty: 40 }] }))));
    ok('showing the red notes (reduced line, cancelled line, cancelled order) writes nothing and releases nothing', s.writes.length === 0, JSON.stringify(s.writes));
  }

  console.log('== the switch ==');
  {
    const w = world({});
    w.P.pslSaveFlag(true);
    ok('the switch is read from the saved flag', w.P.pslOn() === true);
    w.store.printerLedgerLines = '0';
    ok('a device override of 0 wins', w.P.pslOn() === false);
    delete w.store.printerLedgerLines; w.P.pslSaveFlag(false);
    ok('saving false puts it back to off', w.P.pslOn() === false);
    const d = world({});
    ok('ON by default: a browser that kept nothing is on', d.P.pslOn() === true);
    d.P.pslSaveFlag(true); ok('saving on removes the kept off', d.P.pslOn() === true && !('printerLedgerLinesOff' in d.store));
  }
  console.log('== the screens call the two hooks (the PPC one is also drawn in ppc-production-page-test) ==');
  {
    const count = (rel, needle) => fs.readFileSync(path.join(APP, rel), 'utf8').split(needle).length - 1;
    ok('Shopify Orders: the wide table, the one-page table and the phone cards each draw the items\' sentences and each fill them', count('shopify/shopify-orders.js', 'pslOrderSlots(r)') === 3 && count('shopify/shopify-orders.js', "pslFill($('soTable'))") === 3);
    ok('Order Console: an open line draws its sentence, and the table fills it after it is drawn', count('orders/order-console-table.js', 'pslSlot({ orderNo: r.orderNo') === 1 && count('orders/order-console-table.js', "pslFill($('odTable'))") === 1);
    ok('PPC: an order line draws its sentence, and the list fills it after it is drawn', count('core/ppc-one.js', 'pslSlot({ orderNo: l.x.r.orderNo') === 1 && count('core/ppc-one.js', 'pslFill(el)') === 1);
    ok('Order Console main table (Amazon and the other order-book lines): an open line draws its sentence, and the table fills it after it is drawn', count('shopify/bulk-entry.js', 'pslSlot({ orderNo: r.orderNo') === 1 && count('shopify/bulk-entry.js', "pslFill($('odTable'))") === 1);
    const gd = fs.readFileSync(file('GD_FILE', 'flow/greige-desk.js'), 'utf8'), gdCount = needle => gd.split(needle).length - 1;
    ok('Greige Desk Custom orders: each line draws its sentence, and the desk fills them once after the pane is drawn', gdCount('pslSlot({ orderNo: r.orderNo') === 1 && gdCount("pslFill($('lmPane'))") === 1);
    ok('the Greige Desk\'s closing "return { open" line is intact', gdCount('  return { open: open, cutFresh: cutFresh,') === 1 && gdCount('\n  return { open') === 1);
    ok('the Greige Desk fills right after it draws the pane', gd.indexOf("$('lmPane').innerHTML = body;\n  pslFill($('lmPane'));") > 0);
    const writers = ['shopify/shopify-orders.js', 'orders/order-console-table.js', 'core/ppc-one.js', 'shopify/bulk-entry.js', 'flow/greige-desk.js'].map(f => fs.readFileSync(f === 'flow/greige-desk.js' ? file('GD_FILE', f) : path.join(APP, f), 'utf8').split('\n').filter(l => /psl[A-Z]\w*\(/.test(l) && /saveShopMeta|ptPatch|ptPut|ptCas|ptPost/.test(l)));
    ok('no line that calls the printer-stock hooks also writes (the hook lines are display only)', writers.every(w => w.length === 0));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
