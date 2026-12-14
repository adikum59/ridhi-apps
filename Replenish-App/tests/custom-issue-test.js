/* Issuing a Custom order from the Custom pieces box on Finished Goods (src/app/inventory/fg-custom-issue.js).
 * Ravi, 2 Dec: "if the product is available in the finished goods and alloted for the custom product it can be issued from there only".
 * The box gets an Issue button per order; the store has no save of its own — Shopify / Online orders go through the SHP board's
 * "From stock" write, every other order through the Order Console's. Cases are made up.
 *   node tests/custom-issue-test.js      (STOCK_APP=<folder like src/app> tests another copy) */
const fs = require('fs'), path = require('path'), vm = require('vm');
const APP = process.env.STOCK_APP || path.join(__dirname, '..', 'src', 'app');
/* CUSTOM_MUT_FILE / CUSTOM_MUT_SRC: the teeth test swaps one file for a deliberately broken copy */
const src = f => fs.readFileSync(process.env.CUSTOM_MUT_FILE === f ? process.env.CUSTOM_MUT_SRC : path.join(APP, f), 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? ' - ' + extra : '')); } };

/** One function, cut out of a file as it stands: from its first line to the closing brace at the margin. */
function cutFn(file, name) {
  const s = src(file), i = s.search(new RegExp('^(async )?function ' + name + '\\(', 'm'));
  if (i < 0) throw new Error(name + ' not found in ' + file);
  return s.slice(i, s.indexOf('\n}', i) + 2);
}

const SKU = 'MADE-UP-1';
const UC0 = s => String(s || '').trim().toUpperCase();
/** The screen: who is signed in, which lines are open, and what the two writes were asked. */
/** The screen: who is signed in, which lines are open, what the floor has done on them, and what the two writes were asked.
 *  A line not made yet owes its pieces (pendingMake); cloth: the fabricReady mark of each order's demand; down: the check cannot be read. */
function screen(over) {
  const w = Object.assign({ canEntry: true, admin: false, cloth: {}, down: false,
    lines: [{ orderNo: 'B2B-1', sku: SKU, qty: 6, pendingMake: 6 }, { orderNo: 'SHP-1', sku: SKU, qty: 2, pendingMake: 2 }], refuse: '' }, over);
  const seen = { dialogs: [], shp: [], console: [], redraws: 0, reads: [], patches: [] };
  const ctx = {
    console: { warn() {}, log: console.log }, nf: String, esc: s => String(s), obUC: s => String(s || '').trim().toUpperCase(), shpHoldKey: s => String(s).toUpperCase(),
    fgiCanEntry: () => w.canEntry, FGI_NO_ENTRY: 'no right', fgaIsOpen: l => !l.handedAt && !l.shopDoneAt, ordLines: () => w.lines, ordIsMto: no => /^(SHP|ONL)-/.test(no),
    fgiMaster: () => ({ subtype: 'Quilt', color: 'Blue', size: 'King' }), ptOpenDialog: cfg => seen.dialogs.push(cfg), renderFgi: () => { seen.redraws++; },
    shpbStockWrite: async (l, v) => { seen.shp.push([l.orderNo, v]); return w.refuse; },
    ordStockWrite: async (l, v) => { seen.console.push([l.orderNo, v]); return w.refuse; },
    ME: { get admin() { return w.admin; }, email: 'store@test' }, setTimeout: f => f(), flowKey: (no, sku) => no + '__' + sku,
    ptGetFresh: async p => { seen.reads.push(p); if (w.down) throw new Error('offline'); return w.cloth[p.split('/')[1].split('__')[0]] || null; },
    ptReadReg: async r => { seen.reads.push(r); },
    fgiStockReread: async () => w.unread || '',
    /* with the guard on, the "ledger without this issue" is judged by what it holds: another PC's issue leaves nothing */
    fgiOutCheck: () => w.short || (w.lateLedger && ctx.FGI.rows.length && ctx.FGI.rows.reduce((n, r) => n + (r.txnType === 'OPENING' ? r.qty : -r.qty), 0) < 3 ? "You don't have enough stock" : ''),
    ptGet: async () => w.lateLedger || [], ptList: v => v, fgiRowId: r => r._id, shpHoldPartsOf: r => [{ orderNo: r.shpOrderNo, qty: r.qty }],
    fgaIssueRefusal: wants => { seen.asked = wants; return w.kept || ''; },
    document: { addEventListener: (type, f) => { seen.click = f; } },
    fgiNewId: p => p + '-new', FGI: { rows: [] }, ptPatch: async u => { if (w.patchDown) throw new Error('offline'); seen.patches.push(u); },
    lineHoldOn: () => !!w.guardOn,   // the issue guard (fg-issue-guard.js) is exercised by its own suite
  };
  vm.createContext(ctx); vm.runInContext(src('inventory/fg-issue-guard.js') + src('inventory/fg-custom-issue.js'), ctx);
  vm.runInContext(cutFn('orders/complete-from-stock.js', 'ordFromStockWrite'), ctx);
  return { ctx, seen, w };
}
const run = (s, code) => vm.runInContext(code, s.ctx);
const row = (no, counted) => ({ no, counted });

(async () => {
  console.log('== the Issue button ==');
  {
    const s = screen();
    const b = run(s, `fgcIssueButton("${SKU}", { no: "B2B-1", counted: 4 })`);
    ok('an order with pieces counted for it gets a button', /data-fgcissue="MADE-UP-1"/.test(b) && /data-fgcorder="B2B-1"/.test(b) && /data-fgcpcs="4"/.test(b), b);
    ok('the button says how many', /Issue 4</.test(b), b);
    ok('nothing counted for the order: no button', run(s, `fgcIssueButton("${SKU}", { no: "B2B-1", counted: 0 })`) === '');
    ok('a website order with no details (no line of its own): no button', run(s, `fgcIssueButton("${SKU}", { no: "Website orders (details after Shopify Orders is opened again)", counted: 3 })`) === '');
    ok('a line closed since: no button', run(screen({ lines: [{ orderNo: 'B2B-1', sku: SKU, qty: 6, handedAt: 'x' }] }), `fgcIssueButton("${SKU}", { no: "B2B-1", counted: 4 })`) === '');
    ok('no right to enter stock: no button', run(screen({ canEntry: false }), `fgcIssueButton("${SKU}", { no: "B2B-1", counted: 4 })`) === '');
    ok('an old Shopify order (before the board began) still gets one', /Issue 1</.test(run(screen({ lines: [{ orderNo: 'SHP-8123', sku: SKU, qty: 1 }] }), `fgcIssueButton("${SKU}", { no: "SHP-8123", counted: 1 })`)));
  }

  console.log('== the box that opens ==');
  {
    const s = screen();
    await run(s, `fgcIssueOpen("${SKU}", "SHP-1", 2)`);
    const d = s.seen.dialogs[0];
    ok('it names the order and the article', d.title === 'Issue for SHP-1' && d.subtitle === `${SKU} · Quilt · Blue · King`, JSON.stringify(d));
    ok('the pieces start at what is counted for the order', d.fields[0].key === 'pcs' && d.fields[0].value === 2, JSON.stringify(d.fields));
    ok('a Shopify order says shipping is handed the pieces', /shipping is handed/.test(d.note), d.note);
    await run(s, `fgcIssueOpen("${SKU}", "B2B-1", 4)`);
    ok('any other order says the Order Console counts them as made', /Order Console counts/.test(s.seen.dialogs[1].note) && !/shipping/.test(s.seen.dialogs[1].note), s.seen.dialogs[1].note);
    await run(s, `fgcIssueOpen("${SKU}", "GONE-9", 1)`);
    ok('an order with no open line says so and offers no save', /no open line/.test(s.seen.dialogs[2].subtitle) && !s.seen.dialogs[2].onSave, JSON.stringify(s.seen.dialogs[2]));
  }

  console.log('== the save ==');
  {
    const s = screen(), l = s.w.lines[1];
    s.ctx.l = l;
    const said = await run(s, 'fgcIssueSave(l, { pcs: "2", note: "n" }, { most: 2, inProduction: false })');
    ok('a Shopify order is issued through the SHP board write', said === '' && s.seen.shp.length === 1 && s.seen.console.length === 0, JSON.stringify(s.seen));
    ok('with its pieces, note and the Finished Goods reason', s.seen.shp[0][1].pcs === 2 && s.seen.shp[0][1].note === 'n' && s.seen.shp[0][1].reason === 'Finished Goods — issued for a Custom order', JSON.stringify(s.seen.shp[0]));
    ok('the stock list is drawn again', s.seen.redraws === 1);
  }
  {
    const s = screen(); s.ctx.l = s.w.lines[0];
    const said = await run(s, 'fgcIssueSave(l, { pcs: "4" }, { most: 4, inProduction: false })');
    ok('any other order goes through the Order Console write', said === '' && s.seen.console.length === 1 && s.seen.shp.length === 0, JSON.stringify(s.seen));
  }
  {
    const s = screen(); s.ctx.l = s.w.lines[0];
    const said = await run(s, 'fgcIssueSave(l, { pcs: "5" }, { most: 4, inProduction: false })');
    ok('more than is counted for the order is refused, nothing written', /Only 4 piece/.test(said) && !s.seen.console.length && !s.seen.shp.length && !s.seen.redraws, said);
  }
  {
    const s = screen({ canEntry: false }); s.ctx.l = s.w.lines[0];
    const said = await run(s, 'fgcIssueSave(l, { pcs: "1" }, { most: 4, inProduction: false })');
    ok('without the right nothing is written', said === 'no right' && !s.seen.console.length && !s.seen.shp.length, said);
  }
  {
    const s = screen({ refuse: 'No pieces left in the store' }); s.ctx.l = s.w.lines[0];
    const said = await run(s, 'fgcIssueSave(l, { pcs: "1" }, { most: 4, inProduction: false })');
    ok('a refusal of the write is shown as it is, and the list is not redrawn', said === 'No pieces left in the store' && s.seen.redraws === 0, said);
  }

  console.log('== an order already in production (Ravi, 3 Dec) ==');
  const started = (extra, over) => screen(Object.assign({ lines: [Object.assign({ orderNo: 'B2B-1', sku: SKU, qty: 6, pendingMake: 6 }, extra)] }, over));
  const press = async s => { await run(s, `fgcIssueOpen("${SKU}", "B2B-1", 4)`); return s.seen.dialogs[0]; };
  {
    const s = screen(), d = await press(s);
    ok('nothing started: straight to the Issue window', d.title === 'Issue for B2B-1' && !!d.onSave, JSON.stringify(d));
    ok('the check reads the floor fresh: the cloth mark and the four registers', s.seen.reads.includes('pt_flowDemand/B2B-1__MADE-UP-1/fabricReady')
      && ['ob', 'cut', 'base', 'press'].every(r => s.seen.reads.includes(r)), JSON.stringify(s.seen.reads));
  }
  {
    const s = started({ cut: 3 }, { admin: true }), d = await press(s);
    ok('cut pieces: the question comes first, in Ravi\'s words', d.title === 'B2B-1 is in production' && /currently in production \(not yet completed\).*Do you want to continue\?/.test(d.note), JSON.stringify(d));
    ok('it says what the floor has done', /Done so far: 3 cut\./.test(d.note), d.note);
    ok('an admin gets Continue', d.saveLabel === 'Continue' && !!d.onSave);
    ok('Continue opens the Issue window, marked as gone on', d.onSave() === '' && s.seen.dialogs[1].title === 'Issue for B2B-1', JSON.stringify(s.seen.dialogs[1]));
  }
  {
    const s = started({ cut: 3 }), d = await press(s);
    ok('store staff see the question with no Continue', d.title === 'B2B-1 is in production' && !d.onSave && /Only an admin/.test(d.msg), JSON.stringify(d));
    ok('…and no Issue window opens', s.seen.dialogs.length === 1);
  }
  {
    const cases = [['cloth given to a printer', {}, { cloth: { 'B2B-1': { vendor: 'Printer A' } } }, /cloth given out to Printer A/],
      ['printed', { printed: 2 }, {}, /2 printed/], ['with a karigar', { issued: 4 }, {}, /4 with karigars/],
      ['back from the karigar', { received: 1 }, {}, /1 back from karigars/], ['pressed', { pressed: 2 }, {}, /2 pressed/]];
    for (const [name, extra, over, says] of cases) {
      const d = await press(started(extra, Object.assign({ admin: true }, over)));
      ok(name + ' counts as in production', d.title === 'B2B-1 is in production' && says.test(d.note), d.note);
    }
  }
  {
    const d = await press(started({ pressed: 6, fromStock: 6 }, { admin: true }));
    ok('pieces pressed only because they came from stock are no production', d.title === 'Issue for B2B-1', JSON.stringify(d));
    const done = await press(started({ cut: 6, received: 6, pendingMake: 0 }, { admin: true }));
    ok('made in full is completed, not in production', done.title === 'Issue for B2B-1', JSON.stringify(done));
  }
  {
    const s = screen({ down: true }), d = await press(s);
    ok('the check cannot be read: said, and nothing opens to save', /Could not check whether B2B-1 is in production/.test(d.subtitle) && !d.onSave, JSON.stringify(d));
  }
  {
    const s = started({ cut: 3 }, { admin: true }); s.ctx.l = s.w.lines[0];
    const said = await run(s, 'fgcIssueSave(l, { pcs: "2" }, { most: 4, inProduction: true })');
    ok('an admin who went on: issued, the reason says it was in production', said === '' && /while it was in production \(an admin went on\)/.test((s.seen.console[0] || [])[1].reason), JSON.stringify(s.seen.console));
  }
  {
    const s = started({ cut: 3 }, { admin: true }); s.ctx.l = s.w.lines[0];
    const said = await run(s, 'fgcIssueSave(l, { pcs: "2" }, { most: 4, inProduction: false })');
    ok('work started after the window opened: refused at the save, nothing written', /went into production since/.test(said) && !s.seen.console.length, said);
  }
  {
    const s = started({ cut: 3 }); s.ctx.l = s.w.lines[0];
    const said = await run(s, 'fgcIssueSave(l, { pcs: "2" }, { most: 4, inProduction: true })');
    ok('not an admin: refused at the save even when marked as gone on', /Only an admin/.test(said) && !s.seen.console.length, said);
  }
  {
    const s = screen({ down: true }); s.ctx.l = s.w.lines[0];
    const said = await run(s, 'fgcIssueSave(l, { pcs: "2" }, { most: 4, inProduction: false })');
    ok('the check cannot be read at the save: nothing written', /Could not check/.test(said) && !s.seen.console.length, said);
  }
  {
    const s = screen(); s.ctx.l = s.w.lines[0];
    await run(s, 'fgcIssueSave(l, { pcs: "2" }, { most: 4, inProduction: false })');
    ok('not in production: the plain Finished Goods reason', s.seen.console[0][1].reason === 'Finished Goods — issued for a Custom order', JSON.stringify(s.seen.console));
  }

  console.log('== a Shopify website order with no order-book line (Ravi, 3 Dec) ==');
  const web = { no: 'SHP-8123', counted: 1, web: true };
  {
    const s = screen({ lines: [] });
    const b = run(s, `fgcIssueButton("${SKU}", ${JSON.stringify(web)})`);
    ok('a website order the held figure counts gets a button, marked as one', /Issue 1</.test(b) && /data-fgcweb="1"/.test(b) && /data-fgcorder="SHP-8123"/.test(b), b);
    ok('…but not without the right to enter stock', run(screen({ lines: [], canEntry: false }), `fgcIssueButton("${SKU}", ${JSON.stringify(web)})`) === '');
    ok('…and not with nothing counted for it', run(s, `fgcIssueButton("${SKU}", ${JSON.stringify(Object.assign({}, web, { counted: 0 }))})`) === '');
    ok('the box line with no order details still gets none', run(s, `fgcIssueButton("${SKU}", { no: "Website orders (details)", counted: 3 })`) === '');
  }
  {
    const s = screen({ lines: [] });
    await run(s, `fgcIssueOpen("${SKU}", "SHP-8123", 1, true)`);
    const d = s.seen.dialogs[0];
    ok('Issue opens its window at once: nothing in production to ask about, nothing read', d.title === 'Issue for SHP-8123' && !!d.onSave && !s.seen.reads.length, JSON.stringify([d.title, s.seen.reads]));
    ok('it says the store gives the pieces up and shipping keeps dispatch', /Shopify order/.test(d.note) && /Packing and dispatch stay with shipping/.test(d.note) && !/Order Console counts/.test(d.note), d.note);
  }
  {
    const s = screen({ lines: [{ orderNo: 'SHP-8123', sku: SKU, qty: 1, pendingMake: 1, cut: 1 }], admin: true });
    await run(s, `fgcIssueOpen("${SKU}", "SHP-8123", 1, true)`);
    ok('a website order that has a line after all is asked about like any order in production', s.seen.dialogs[0].title === 'SHP-8123 is in production', s.seen.dialogs[0].title);
  }
  const webSave = (over, pcs = '1', most = 1) => { const s = screen(Object.assign({ lines: [] }, over)); s.ctx.l = { orderNo: 'SHP-8123', sku: SKU, web: true }; return run(s, `fgcIssueSave(l, { pcs: "${pcs}", note: " hold " }, { most: ${most}, inProduction: false })`).then(said => ({ s, said })); };
  {
    const { s, said } = await webSave();
    const row = (s.seen.patches[0] || {})['pt_fgiLedger/ISS-new'] || {};
    ok('saved as ONE issue row in the ledger, no order-book or SHP-board write', said === '' && s.seen.patches.length === 1 && Object.keys(s.seen.patches[0]).length === 1 && !s.seen.shp.length && !s.seen.console.length, JSON.stringify(s.seen.patches));
    ok('the row names the Shopify order the way the held figure reads it', row.shpOrderNo === 'SHP-8123' && row.issuedFor === 'Shopify order SHP-8123' && row.txnType === 'ISSUE' && row.qty === 1 && row.sku === SKU, JSON.stringify(row));
    ok('with the reason, the typed note trimmed, who and when', row.reason === 'Finished Goods — issued for a Custom order' && row.remarks === 'hold' && row.createdBy === 'store@test' && /^\d{2}\/\d{2}\/\d{4}$/.test(row.date), JSON.stringify(row));
    ok('the store is asked with the order named, so its own pieces count', JSON.stringify(s.seen.asked) === JSON.stringify([{ sku: SKU, qty: 1, orders: [{ orderNo: 'SHP-8123', qty: 1 }] }]), JSON.stringify(s.seen.asked));
    ok('the stock list is drawn again, and the row is kept for the next press', s.seen.redraws === 1 && s.ctx.FGI.rows.length === 1, JSON.stringify(s.ctx.FGI.rows));
    ok('no production check is read for a website order', !s.seen.reads.length, JSON.stringify(s.seen.reads));
  }
  {
    const s = screen({ lines: [] }), btn = { getAttribute: a => ({ 'data-fgcissue': SKU, 'data-fgcorder': 'SHP-8123', 'data-fgcpcs': '1' })[a], hasAttribute: a => a === 'data-fgcweb' };
    s.seen.click({ target: { closest: () => btn }, preventDefault() {} }); await new Promise(r => setTimeout(r, 0));
    ok("pressing a website order's button opens its Issue window (the mark travels with the click)", s.seen.dialogs.length === 1 && s.seen.dialogs[0].title === 'Issue for SHP-8123' && !!s.seen.dialogs[0].onSave, JSON.stringify(s.seen.dialogs));
  }
  {
    const { s, said } = await webSave({ unread: 'could not read' });
    ok('stock that cannot be read: nothing saved', said === 'could not read' && !s.seen.patches.length, said);
  }
  {
    const { s, said } = await webSave({ short: "You don't have enough stock" });
    ok('not enough in the store: refused, nothing saved', /enough stock/.test(said) && !s.seen.patches.length, said);
  }
  {
    const { s, said } = await webSave({ kept: 'kept for others' });
    ok("pieces kept for other orders: refused as the store's own check says, nothing saved", said === 'kept for others' && !s.seen.patches.length, said);
  }
  {
    const { s, said } = await webSave({ patchDown: true });
    ok('a save that fails says which order, and the list is not drawn', /Not saved: SHP-8123/.test(said) && !s.seen.redraws, said);
  }
  {
    const { s, said } = await webSave({}, '3', 1);
    ok('more than counted for the order: refused', /Only 1 piece/.test(said) && !s.seen.patches.length, said);
    const none = await webSave({}, '0', 1);
    ok('no pieces typed: refused, nothing saved', /how many pieces/.test(none.said) && !none.s.seen.patches.length, none.said);
    const half = await webSave({}, '2.5', 3), junk = await webSave({}, '3abc', 3);
    ok('2.5 or 3abc pieces are refused with a clear message, not read as 2 or 3', /whole number/.test(half.said) && /whole number/.test(junk.said) && !half.s.seen.patches.length && !junk.s.seen.patches.length, half.said + ' | ' + junk.said);
  }
  {
    const wrote = [], other = { _id: 'X', txnType: 'ISSUE', sku: SKU, qty: 3 };
    const { s, said } = await webSave({ guardOn: true, lateLedger: [{ _id: 'O', txnType: 'OPENING', sku: SKU, qty: 3 }, other] }, '3', 3);
    ok('another PC issued the same pieces of this website order first: told so, only this row taken away again',
      /Another PC issued the same pieces first/.test(said) && s.seen.patches.length === 2 && Object.values(s.seen.patches[1]).every(v => v === null) && !s.seen.redraws, JSON.stringify([said, s.seen.patches]));
  }
  {
    const s = screen({ lines: [], canEntry: false }); s.ctx.l = { orderNo: 'SHP-8123', sku: SKU, web: true };
    const said = await run(s, 'fgcIssueSave(l, { pcs: "1" }, { most: 1, inProduction: false })');
    ok('without the right nothing is written', said === 'no right' && !s.seen.patches.length, said);
  }

  console.log('== Shopify website orders in the store check ==');
  const HOLD = at => ({ CPC: { at, skus: { [SKU]: 2 }, orders: { [SKU]: [{ no: 'SHP-8123', pcs: 1, on: '2026-10-26' }, { no: 'SHP-8744', pcs: 1, on: '2026-11-15' }] } } });
  const store = (hold, rows) => {
    const ctx = { nf: String, obUC: UC0, soAcctName: x => x, SHP_HOLD_STORES: ['SP', 'CPC'], shpHoldKey: x => String(x).toUpperCase(), FGA_NO_DETAIL: 'no detail',
      FGI: { rows: rows || [] }, fgiHoldNode: () => hold, fgiNum: x => Number(x) || 0, shpHoldPartsOf: r => (r.shpOrderNo ? [{ orderNo: r.shpOrderNo, qty: r.qty }] : []) };
    vm.createContext(ctx);
    vm.runInContext(cutFn('inventory/fg-shop-hold.js', 'shpHoldIssued'), ctx);
    ['fgaWebOrders', 'fgaPendingOf'].forEach(f => vm.runInContext(cutFn('inventory/fg-store-alloc.js', f), ctx));
    vm.runInContext("const fgaSum = (orders, field) => orders.reduce((n, o) => n + o[field], 0);", ctx);
    vm.runInContext(src('inventory/fg-store-alloc.js').match(/const fgaWebPendingOf = [\s\S]*?, 0\);/)[0], ctx);
    return ctx;
  };
  {
    const c = store(HOLD(1000)), rows = vm.runInContext(`fgaWebOrders("${SKU}", "CPC", fgiHoldNode())`, c);
    ok('each noted website order is a row, marked as one', rows.length === 2 && rows.every(r => r.web === true) && rows[0].pending === 1, JSON.stringify(rows));
    ok('an order the held figure does not detail is no website order', !vm.runInContext(`fgaWebOrders("${SKU}", "SP", { SP: { skus: { "${SKU}": 2 }, orders: {} } })`, c)[0].web);
    ok('a website order no order-book line has: its pending pieces are what the figure says', vm.runInContext(`fgaPendingOf("SHP-8123", "${SKU}", { open: [], rows: [] })`, c) === 1);
    ok('an order on neither: nothing pending', vm.runInContext(`fgaPendingOf("SHP-1", "${SKU}", { open: [], rows: [] })`, c) === 0);
  }
  {
    const issued = [{ txnType: 'ISSUE', sku: SKU, qty: 1, shpOrderNo: 'SHP-8123', createdAt: new Date(2000).toISOString() }];
    const c = store(HOLD(1000), issued), rows = vm.runInContext(`fgaWebOrders("${SKU}", "CPC", fgiHoldNode())`, c);
    ok('pieces issued AFTER the figure was noted are taken off at once: the order leaves the box', rows.length === 1 && rows[0].no === 'SHP-8744', JSON.stringify(rows));
    ok('…so a second Issue for it has nothing to give', vm.runInContext(`fgaPendingOf("SHP-8123", "${SKU}", { open: [], rows: [] })`, c) === 0);
    const before = store(HOLD(5000), issued);
    ok('pieces issued BEFORE the figure was noted are already in it, not taken off twice', vm.runInContext(`fgaWebOrders("${SKU}", "CPC", fgiHoldNode())`, before).length === 2);
  }

  console.log('== the write the Order Console and Finished Goods share ==');
  const world = over => {
    const w = Object.assign({ owed: 2, row: { id: 'k1', orderNo: 'B2B-1', sku: SKU, stockDone: 1, stockLog: [] }, unread: '', casAnswers: [] }, over), patches = [], cas = [];
    const ctx = { console: { warn() {} }, nf: String, obUC: s => String(s).toUpperCase(), ME: { email: 'store@test', admin: true }, spIsVendor: () => false,
      ordIsMto: no => /^(SHP|ONL)-/.test(no), fgiStockReread: async () => w.unread, fgiOutCheck: () => '', fgaIssueRefusal: () => '', fgiNewId: p => p + '-new',
      PTG: { ob: [w.row] }, ptPatch: async u => { patches.push(u); }, FGI: { rows: [] }, renderOrd: () => {}, lineHoldOn: () => false,
      /* the line's own count in the database, and the compare-and-set that adds to it (answers: '' = written, 'changed' = somebody else added) */
      ptGetFresh: async p => (/stockDone$/.test(p) ? w.row.stockDone : null), ptCas: async (p, expect, next) => { cas.push([p, expect, next]); return w.casAnswers.shift() || ''; } };
    vm.createContext(ctx); vm.runInContext(src('inventory/fg-issue-guard.js') + src('orders/complete-from-stock.js'), ctx);
    return { ctx, patches, cas, w, line: (no = 'B2B-1') => ({ orderNo: no, sku: SKU, qty: w.owed + 1, made: 1, pressed: 0 }) };   // owes qty - made = w.owed
  };
  {
    const W = world({ owed: 2 });
    const said = await W.ctx.ordStockWrite(W.line(), { pcs: 5, reason: 'why' });
    const issue = (W.patches[0] || {})['pt_fgiLedger/ISS-new'] || {};
    ok('the issue row carries every piece given', said === '' && issue.qty === 5 && issue.reason === 'why', JSON.stringify(W.patches));
    ok('the line is credited only with what it still owed, added where its count lives', same(W.cas, [['pt_orderBook/k1/stockDone', 1, 3]]), JSON.stringify(W.cas));
    ok('the issue row is one write of its own', !!W.patches[0]['pt_fgiLedger/ISS-new'] && Object.keys(W.patches[0]).length === 1);
  }
  {
    const W = world({ owed: 2, casAnswers: ['changed'] });
    const said = await W.ctx.ordStockWrite(W.line(), { pcs: 2 });
    ok('another PC added to the line at the same moment: the count is read again and added to, not overwritten', said === '' && W.cas.length === 2, JSON.stringify(W.cas));
  }
  {
    const W = world({ owed: 2, casAnswers: ['changed', 'changed', 'changed', 'changed'] });
    const said = await W.ctx.ordStockWrite(W.line(), { pcs: 2 });
    ok('a line that keeps changing: the issue row is taken away again and the person told', /try again/.test(said) && /Nothing was issued/.test(said)
      && W.patches.some(p => p['pt_fgiLedger/ISS-new'] === null), said);
  }
  {
    const W = world({ owed: 0 });
    const said = await W.ctx.ordStockWrite(W.line(), { pcs: 3 });
    ok('a line that owes nothing: the pieces still leave, the order book is not touched', said === '' && Object.keys(W.patches[0]).length === 1 && !!W.patches[0]['pt_fgiLedger/ISS-new'] && !W.cas.length, JSON.stringify(W.patches));
  }
  {
    const W = world({ owed: 2 });
    const said = await W.ctx.ordStockSave(W.line(), { pcs: 3 });
    ok("the Order Console's own button still refuses more than the line owes", /Only 2 piece/.test(said) && !W.patches.length, said);
    const none = await W.ctx.ordStockWrite(W.line('SHP-1'), { pcs: 1 });
    ok('a Shopify line is never completed through the Order Console write', /SHP board/.test(none) && !W.patches.length, none);
    const unread = await (u => u.ctx.ordStockWrite(u.line(), { pcs: 1 }))(world({ unread: 'could not read' }));
    ok('stock that cannot be read again: nothing is saved', unread === 'could not read');
  }

  console.log('== the write the SHP board and Finished Goods share ==');
  const board = over => {
    const w = Object.assign({ fresh: { stockQty: 2 }, down: false, handOver: '', stale: { stockQty: 0 } }, over), patches = [], failed = [];
    const ctx = { console: { warn() {} }, nf: String, obUC: s => String(s).toUpperCase(), ME: { email: 'store@test' }, fgiNewId: p => p + '-new', FGI: { rows: [] },
      fgiStockReread: async () => '', fgiOutCheck: () => '', fgaIssueRefusal: () => '', ptPatch: async u => { patches.push(u); }, lineHoldOn: () => false,
      shpCanReceive: () => true, shpbAfter: () => {},
      SHPB: { ready: { k: w.stale } }, SHPB_NODE: 'pt_board', shpbKey: () => 'k', spOf: () => null,
      ptGetFresh: async () => { if (w.down) throw new Error('offline'); return w.fresh; },
      shpbStages: () => ({ stk: (ctx.SHPB.ready.k || {}).stockQty || 0, prsD: w.pressed || 0 }),   // what the board has counted from stock so far
      shpReceiveWrite: async () => w.handOver, shpbHandOverFailed: (n, why) => failed.push([n, why]) };
    vm.createContext(ctx);
    vm.runInContext(src('inventory/fg-issue-guard.js') + ['shpbStockSave', 'shpbStockLine', 'shpbStockWrite', 'shpbStockUndo'].map(f => cutFn('orders/shp-board.js', f)).join(''), ctx);
    return { ctx, patches, failed, r: { orderNo: 'SHP-1', sku: SKU, qty: 9 } };
  };
  {
    const B = board(), said = await B.ctx.shpbStockWrite(B.r, { pcs: 3, note: 'n', reason: 'why' });
    const w = B.patches[0] || {};
    ok('saved: the issue row and the board record go in ONE write', said === '' && B.patches.length === 1 && !!w['pt_fgiLedger/ISS-new'] && !!w['pt_board/k'], JSON.stringify(B.patches));
    ok('the issue row names the order and carries the reason given', (w['pt_fgiLedger/ISS-new'] || {}).shpOrderNo === 'SHP-1' && (w['pt_fgiLedger/ISS-new'] || {}).reason === 'why', JSON.stringify(w));
    ok("the line's count of pieces from stock is added to what the board holds NOW, not what this screen last saw", (w['pt_board/k'] || {}).stockQty === 5, JSON.stringify(w['pt_board/k']));
  }
  {
    const B = board({ down: true }), said = await B.ctx.shpbStockWrite(B.r, { pcs: 3 });
    ok("the board's record cannot be read: nothing written, says so", /board record could not be read/.test(said) && B.patches.length === 0, said);
  }
  {
    const B = board({ fresh: null }), said = await B.ctx.shpbStockWrite(B.r, { pcs: 3 });
    ok('no board record yet: the first pieces from stock are saved', said === '' && (B.patches[0]['pt_board/k'] || {}).stockQty === 3, JSON.stringify(B.patches));
  }
  {
    const B = board({ handOver: 'shipping refused' }), said = await B.ctx.shpbStockWrite(B.r, { pcs: 3 });
    ok('shipping refuses the hand-over after the pieces left: still saved, said aloud, so the dialog closes and nobody presses twice',
      said === '' && B.patches.length === 1 && B.failed.length === 1 && B.failed[0][0] === 3 && B.failed[0][1] === 'shipping refused', JSON.stringify([said, B.failed]));
  }
  {
    const B = board(), said = await B.ctx.shpbStockSave(B.r, { pcs: 10 });
    ok("the board's own button: more than the line still has to make is refused, nothing written", /Only 7 piece/.test(said) && B.patches.length === 0, said);
  }
  {
    const B = board({ pressed: 9 }), said = await B.ctx.shpbStockWrite(B.r, { pcs: 3, reason: 'why' });
    const w = B.patches[0] || {};
    ok('Custom box, a line already pressed: the pieces are still issued, the line is not credited twice',
      said === '' && !!w['pt_fgiLedger/ISS-new'] && !w['pt_board/k'] && w['pt_fgiLedger/ISS-new'].qty === 3, JSON.stringify([said, B.patches]));
    const button = await board({ pressed: 9 }).ctx.shpbStockSave(B.r, { pcs: 3 });
    ok('…while the board own button still says nothing more needs making', /Only 0 piece/.test(button), button);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
