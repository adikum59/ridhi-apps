/* Approving a sales order whose article is already in Finished Goods (src/app/orders/approve-stock-check.js).
 * Ravi, 3 Dec: "This article already exists in inventory. You can fulfill this order from there." — at Approve, with Approve and
 * fulfil from stock / Approve only / Cancel. Also the pieces the store could give an order not on the book yet
 * (fgaFreeForNewOrder in inventory/fg-store-alloc.js). Cases are made up.
 *   node tests/approve-stock-test.js     (APPROVE_MUT_FILE / APPROVE_MUT_SRC: the teeth test swaps one file for a broken copy) */
const fs = require('fs'), path = require('path'), vm = require('vm');
const APP = path.join(__dirname, '..', 'src', 'app');
const src = f => fs.readFileSync(process.env.APPROVE_MUT_FILE === f ? process.env.APPROVE_MUT_SRC : path.join(APP, f), 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? ' - ' + extra : '')); } };

/** One function, cut out of a file as it stands: from its first line to the closing brace at the margin. */
function cutFn(file, name) {
  const s = src(file), i = s.search(new RegExp('^(async )?function ' + name + '\\(', 'm'));
  if (i < 0) throw new Error(name + ' not found in ' + file);
  return s.slice(i, s.indexOf('\n}', i) + 2);
}
const UC = s => String(s || '').trim().toUpperCase();

/** The Sales Orders screen with one order to approve. free: pieces Finished Goods could give per SKU; book: SKUs of the order
 *  already on the order book; canFulfil: the store right; unread: the stock read fails with this sentence. */
function salesScreen(over) {
  const w = Object.assign({ free: { 'QUILT-1': 3 }, book: [], canFulfil: true, unread: '', approveSays: '', writeSays: {}, form: { mode: 'lines', date: '', remarks: 'ok' },
    lines: [{ sku: 'quilt-1', qty: 2, deliveryDate: '2026-12-20' }, { sku: 'QUILT-1', qty: 3, deliveryDate: '2026-12-20' }, { sku: 'CUSHION-1', qty: 4, deliveryDate: '2026-12-20' }] }, over);
  const seen = { dialogs: [], approved: [], writes: [], reviews: [] };
  const order = { _id: 'B2B-03122026-01', lines: w.lines };
  const ctx = {
    console: { warn() {} }, nf: String, esc: s => String(s), obUC: UC,    SOX: { rows: [order] }, PTG: { ob: w.book.map(sku => ({ orderNo: order._id, sku })) }, FGI: {},
    soCanApprove: () => true, SO_NO_APPROVE: 'no approve right', soApproveForm: () => w.form, soLines: o => o.lines, ptDateErr: () => '',
    fgiStockReread: async () => w.unread, fgaOn: () => true, lineHoldOn: () => false,
    fgaFreeForNewOrder: sku => w.free[sku] || 0, fgiCanEntry: () => w.canFulfil, ordStockCan: () => false,
    soApproveRun: async (id, form) => { seen.approved.push([id, form]); if (!w.approveSays) w.book.push(...w.lines.map(l => UC(l.sku))); return w.approveSays; },
    ordLines: () => w.book.map(sku => ({ orderNo: order._id, sku })),
    ordFromStockWrite: async (l, v) => { seen.writes.push([l.sku, v]); return w.writeSays[l.sku] || ''; },
    ptOpenDialog: cfg => seen.dialogs.push(cfg), setTimeout: f => f(), soReview: id => seen.reviews.push(id), $: () => null,
  };
  vm.createContext(ctx);
  vm.runInContext(src('orders/approve-stock-check.js'), ctx);
  ['soBookAdds', 'soApproveLines'].forEach(f => vm.runInContext(cutFn('orders/raise-sales-order.js', f), ctx));
  return { ctx, seen, w, id: order._id };
}
const last = s => s.seen.dialogs[s.seen.dialogs.length - 1];

(async () => {
  console.log('== Approve pressed ==');
  {
    const s = salesScreen(), said = await s.ctx.soApproveAsk(s.id), d = last(s);
    ok('stock found: nothing approved yet, the pop-up opens', said === '' && !s.seen.approved.length && d && d.title === 'Already in Finished Goods', JSON.stringify(d));
    ok('it says it in Ravi\'s words', /^This article already exists in inventory\. You can fulfill this order from there\./.test(d.note), d.note);
    ok('the subtitle counts the articles in stock', /· 1 article in stock$/.test(d.subtitle), d.subtitle);
    ok('one row per SKU, its lines added up, only SKUs with stock', /QUILT-1<\/td><td class="num">5<\/td><td class="num" style="font-weight:700">3</.test(d.html) && !/CUSHION-1/.test(d.html), d.html);
    ok('three ways out: fulfil, approve only, cancel', d.saveLabel === 'Approve and fulfil from stock' && d.alt.label === 'Approve only' && !!d.onCancel, JSON.stringify(d));
  }
  {
    const s = salesScreen({ free: {} }), said = await s.ctx.soApproveAsk(s.id);
    ok('no stock: approved straight away, no pop-up', said === '' && s.seen.approved.length === 1 && !s.seen.dialogs.length);
    ok('…with the review window\'s values', s.seen.approved[0][1].remarks === 'ok');
  }
  {
    const s = salesScreen({ book: ['QUILT-1'] }), said = await s.ctx.soApproveAsk(s.id);
    ok('a SKU already on the book for this order is not asked about (approving again adds nothing)', said === '' && s.seen.approved.length === 1 && !s.seen.dialogs.length, JSON.stringify(s.seen.dialogs));
  }
  {
    const s = salesScreen({ free: { 'QUILT-1': 40 } }); await s.ctx.soApproveAsk(s.id);
    ok('never more than the order asks for', /font-weight:700">5</.test(last(s).html), last(s).html);
  }
  {
    const s = salesScreen({ unread: 'Nothing was saved — could not read' }), said = await s.ctx.soApproveAsk(s.id);
    ok('stock that cannot be read: not approved, says so', said === 'Nothing was saved — could not read' && !s.seen.approved.length && !s.seen.dialogs.length, said);
  }
  {
    const s = salesScreen({ form: { mode: 'complete', date: '', remarks: '' } }), said = await s.ctx.soApproveAsk(s.id);
    ok('a missing delivery date is refused before any stock is asked about', /delivery date/.test(said) && !s.seen.dialogs.length && !s.seen.approved.length, said);
  }
  {
    const s = salesScreen({ canFulfil: false }); await s.ctx.soApproveAsk(s.id);
    const d = last(s);
    ok('no right to issue stock: Approve only, and told to ask the store', d.saveLabel === 'Approve only' && !d.alt && /ask the store/.test(d.note), JSON.stringify(d));
  }

  console.log('== the three answers ==');
  {
    const s = salesScreen(); await s.ctx.soApproveAsk(s.id);
    const said = await last(s).alt.run();
    ok('Approve only: approved with the review values, nothing issued', said === '' && s.seen.approved.length === 1 && s.seen.approved[0][1].remarks === 'ok' && !s.seen.writes.length);
  }
  {
    const s = salesScreen(); await s.ctx.soApproveAsk(s.id);
    last(s).onCancel();
    ok('Cancel: nothing approved, the review opens again', !s.seen.approved.length && s.seen.reviews[0] === s.id);
  }
  {
    const s = salesScreen(); await s.ctx.soApproveAsk(s.id);
    const said = await last(s).onSave(), f = last(s);
    ok('Fulfil: approved first, then the fulfil window', said === '' && s.seen.approved.length === 1 && f.title === 'Fulfil B2B-03122026-01 from stock', JSON.stringify(f));
    ok('a pieces box per SKU, filled with what the store could give', f.fields.length === 1 && f.fields[0].key === 'QUILT-1' && f.fields[0].value === 3 && f.fields[0].max === 3, JSON.stringify(f.fields));
    const issued = await f.onSave({ 'QUILT-1': '2' });
    ok('issued through the save the order uses, with the Approve reason', issued === '' && s.seen.writes.length === 1 && s.seen.writes[0][1].pcs === 2
      && s.seen.writes[0][1].reason === 'Sales order approved — fulfilled from ready stock', JSON.stringify(s.seen.writes));
  }
  {
    const s = salesScreen({ approveSays: 'Set the delivery date' }); await s.ctx.soApproveAsk(s.id);
    const said = await last(s).onSave();
    ok('approval refused: the refusal is shown, no fulfil window', said === 'Set the delivery date' && last(s).title === 'Already in Finished Goods');
  }

  console.log('== the fulfil window ==');
  const fulfil = async over => {
    const s = salesScreen(Object.assign({ free: { 'QUILT-1': 3, 'CUSHION-1': 4 } }, over)); await s.ctx.soApproveAsk(s.id); await last(s).onSave();
    return { s, f: last(s) };
  };
  {
    const { s, f } = await fulfil();
    const said = await f.onSave({ 'QUILT-1': '9', 'CUSHION-1': '1' });
    ok('more than the store could give: refused, nothing written', /QUILT-1: only 3 piece/.test(said) && !s.seen.writes.length, said);
  }
  {
    const { s, f } = await fulfil();
    const said = await f.onSave({ 'QUILT-1': '0', 'CUSHION-1': '2' });
    ok('a SKU left at 0 is skipped', said === '' && s.seen.writes.length === 1 && s.seen.writes[0][0] === 'CUSHION-1', JSON.stringify(s.seen.writes));
  }
  {
    const { s, f } = await fulfil({ writeSays: { 'CUSHION-1': 'No pieces left' } });
    const said = await f.onSave({ 'QUILT-1': '3', 'CUSHION-1': '4' });
    ok('a refusal stops there and says what was issued', /^Issued: QUILT-1 \(3\)\. Stopped at CUSHION-1: No pieces left/.test(said), said);
    s.w.writeSays = {};
    await f.onSave({ 'QUILT-1': '3', 'CUSHION-1': '4' });
    ok('pressed again: only the SKU not issued yet is issued — nothing twice', s.seen.writes.filter(x => x[0] === 'QUILT-1').length === 1
      && s.seen.writes.filter(x => x[0] === 'CUSHION-1').length === 2, JSON.stringify(s.seen.writes));
  }
  {
    const { s, f } = await fulfil();
    s.w.book = [];
    const said = await f.onSave({ 'QUILT-1': '1' });
    ok('a line not on the book: says so, nothing written', /QUILT-1: not on the order book/.test(said) && !s.seen.writes.length, said);
  }

  console.log('== the pieces Finished Goods could give a new order ==');
  const store = over => {
    const w = Object.assign({ on: true, shares: { photo: 0, custom: 5, air: 2, sea: 1, awd: 0, excess: 4 }, old: '', current: 12 }, over);
    const ctx = { fgaOn: () => w.on, fgiOf: () => ({ current: w.current }), fgiHoldNode: () => ({}), fgaBook: () => ({}), fgaShares: () => w.shares,
      fgiFbaAgeWhy: () => w.old, ordSrcOf: no => { const p = String(no).split('-')[0]; return ['AMZ', 'SHP', 'B2B'].includes(p) ? p : ''; } };
    vm.createContext(ctx); vm.runInContext(cutFn('inventory/fg-store-alloc.js', 'fgaFreeForNewOrder'), ctx);
    return ctx;
  };
  ok('a Custom order: what FBA lanes and Excess hold, not what older Custom orders keep', store().fgaFreeForNewOrder('S', 'B2B-1') === 7);
  ok('an Amazon order: the Excess only', store().fgaFreeForNewOrder('S', 'AMZ-1') === 4);
  ok('old FBA figures: no Excess is free', store({ old: 'figures are old' }).fgaFreeForNewOrder('S', 'B2B-1') === 3);
  ok('shares switched off: the whole stock', store({ on: false, current: 12.6 }).fgaFreeForNewOrder('S', 'B2B-1') === 12);
  ok('shares off and stock below 0: nothing', store({ on: false, current: -3 }).fgaFreeForNewOrder('S', 'B2B-1') === 0);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
