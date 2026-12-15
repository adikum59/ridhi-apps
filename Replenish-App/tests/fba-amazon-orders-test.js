/* FBA DISPATCH → "AMAZON ORDERS TO SEND" (12 Dec, Ravi): the approved Amazon sales orders still to send, AIR / SEA, with
 * ready in store, sent to FBA, pending and % complete; See SKUs; Make FBA list for one order (the list carries the order number
 * and ships against that order first); and the three tabs.
 *   node tests/fba-amazon-orders-test.js */
const fs = require('fs'), path = require('path'), vm = require('vm');
const APP = path.join(__dirname, '..', 'src', 'app');
const read = f => fs.readFileSync(path.join(APP, f), 'utf8');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); } };
/** The text of one top-level function (or const arrow) from a source file. */
function fn(src, head) {
  const i = src.indexOf(head); if (i < 0) throw new Error('not found: ' + head);
  const j = src.indexOf('\n}', i);
  const k = src.indexOf('\n', i);
  return head.startsWith('const ') && (j < 0 || src.slice(i, k).trim().endsWith(';')) ? src.slice(i, k + 1) : src.slice(i, j + 2) + '\n';
}

const SRC = read('inventory/fba-amazon-orders.js');
const LISTS = read('inventory/fba-lists.js');
const VIEW = read('inventory/fba-lists-view.js');

/* ---- a sandbox with the new file loaded ---- */
function load(o = {}) {
  const boxes = {};
  const box = id => boxes[id] || (boxes[id] = (() => {
    const cls = new Set(); return { id, innerHTML: '', classList: { toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)), contains: c => cls.has(c) }, addEventListener: () => {} };
  })());
  const said = [], dialogs = [], made = [], downloads = [], docClicks = [];
  const fg = o.fg || {};
  const ctx = {
    console, Math, String, Number, Array, Object, Map, Set, Date, JSON,
    $: id => (id === 'paneFba' ? null : box(id)),
    obUC: s => String(s == null ? '' : s).trim().toUpperCase(),
    nf: n => Number(n).toLocaleString('en-IN'),
    esc: s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    SOX: { rows: o.sales === undefined ? null : o.sales }, FGI: { rows: o.noFg ? null : [], busy: false },
    ordFgAt: (no, sku) => fg[no + '|' + sku] || null,
    soShipMode: so => String((String(so._id || '').match(/-(AIR|SEA)$/i) || [])[1] || so.shipMode || '').toUpperCase(),
    fblvMayList: () => o.may !== false, fblOn: () => o.lists !== false, fblvWaiting: () => [['L1', {}], ['L2', {}]],
    localStorage: { getItem: () => o.savedTab || null, setItem: () => {} },
    csvCell: v => { const s = String(v == null ? '' : v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; },
    ptDownload: (name, lines) => downloads.push({ name, lines }), document: { addEventListener: (t, f) => docClicks.push(f) },
    ptOpenDialog: c => dialogs.push(c), fblvSay: (line, t, bad) => said.push({ line, t, bad }),
    fgiOf: sku => ({ current: (o.stock || {})[sku] || 0 }),
    fgiStock: () => new Map(Object.entries(o.stock || {}).map(([k, v]) => [k, { current: v }])),
    fblvMakeOpen: async order => made.push(order),
    ptList: x => x, ptGet: async () => o.sales,
    fblLists: () => o.fbl || {}, FBL_ALLOTTING: ['open', 'packed', 'shipping'],
  };
  vm.createContext(ctx);
  vm.runInContext(SRC + '\n;this.__ = { FBAO, fbaoOrders, fbaoSkus, fbaoPct, fbaoHtml, fbaoRender, fbaoSkusOpen, fbaoMake, fbaoTabs, fbaoStatus, fbaoExport, fbaoExportLines };', ctx);
  return Object.assign(ctx.__, { boxes, box, said, dialogs, made, ctx, downloads, docClicks });
}

/* The 11 real orders of 12 Dec, cut down: two AIR, three SEA, one draft, one Shopify, one fully sent. */
const so = (id, lines, over) => Object.assign({ _id: id, status: 'approved', channel: 'AMZ', orderDate: '2026-12-' + id.slice(6, 8), saleMonth: '2027-04', lines }, over);
const SALES = [
  so('AMZ-07122026-02-AIR', [{ sku: 'A', qty: 100 }, { sku: 'B', qty: 21 }], { saleMonth: '2027-02' }),
  so('AMZ-03122026-01-AIR', [{ sku: 'C', qty: 85 }], { saleMonth: '2027-01' }),
  so('AMZ-09122026-01-SEA', [{ sku: 'D', qty: 4000 }, { sku: 'D', qty: 2000 }], { deliveryDate: '2027-01-01' }),
  so('AMZ-03122026-02-SEA', [{ sku: 'E', qty: 100 }, { sku: 'F', qty: 50 }]),
  so('AMZ-01122026-01-SEA', [{ sku: 'G', qty: 400 }], { saleMonth: '2027-03' }),
  so('AMZ-11122026-01-SEA', [{ sku: 'H', qty: 80 }], { status: 'draft' }),
  so('SHP-12345', [{ sku: 'I', qty: 3 }], { channel: 'SHP' }),
  so('AMZ-02122026-01-AIR', [{ sku: 'J', qty: 10 }]),
];
const FG = {
  'AMZ-03122026-02-SEA|E': { store: 20, fba: 30 },          // 30 of 100 sent, 20 more in the store
  'AMZ-01122026-01-SEA|G': { store: 19, fba: 0 },
  'AMZ-02122026-01-AIR|J': { store: 0, fba: 12 },           // more than ordered went: it counts as 10, and the order is done
};

console.log('— the orders on the tab');
{
  const A = load({ sales: SALES, fg: FG });
  const list = A.fbaoOrders();
  ok('only approved Amazon orders with something to send: 5 of 8', list.length === 5, list.map(x => x.no).join(','));
  ok('AIR first, then SEA; newest first within each', list.map(x => x.no).join(',') === 'AMZ-07122026-02-AIR,AMZ-03122026-01-AIR,AMZ-09122026-01-SEA,AMZ-03122026-02-SEA,AMZ-01122026-01-SEA',
    list.map(x => x.no).join(','));
  const d = list.find(x => x.no === 'AMZ-09122026-01-SEA');
  ok('the same SKU on two lines is one SKU of 6,000', d.skus.length === 1 && d.ordered === 6000, JSON.stringify(d.skus));
  ok('deliver by reads DD-MM-YYYY, month reads "Apr 2027"', d.by === '01-01-2027' && d.month === 'Apr 2027', d.by + ' / ' + d.month);
  const e = list.find(x => x.no === 'AMZ-03122026-02-SEA');
  ok('ordered / ready / sent / pending add up over the SKUs: 150 / 20 / 30 / 120', e.ordered === 150 && e.ready === 20 && e.sent === 30 && e.pending === 120, JSON.stringify(e));
  ok('a fully sent order drops off (more sent than ordered counts as ordered)', !list.some(x => x.no === 'AMZ-02122026-01-AIR'));
  const over = load({ sales: SALES, fg: Object.assign({}, FG, { 'AMZ-03122026-02-SEA|F': { store: 0, fba: 60 } }) }).fbaoOrders().find(x => x.no === 'AMZ-03122026-02-SEA');
  ok('one SKU sent past its own order (60 of 50) counts as 50, never more, so the other SKU stays pending', over.sent === 80 && over.pending === 70, JSON.stringify(over));
  ok('% figures: 0 → "0%", a sliver → "<1%", 20 of 100 → "20%"', A.fbaoPct(0, 5) === '0%' && A.fbaoPct(1, 400) === '<1%' && A.fbaoPct(20, 100) === '20%');
}

console.log('— the table');
{
  const A = load({ sales: SALES, fg: FG });
  const html = A.fbaoHtml();
  ok('one row per order, with the AIR / SEA pills', (html.match(/<tr><td><span class="pill pill-(air|sea)">/g) || []).length === 5);
  ok('the row for AMZ-03122026-02-SEA reads 120 pending · 80% pending · 20% complete',
    /AMZ-03122026-02-SEA[\s\S]*?<b class="fbao-pend">120<\/b><small>80% pending<\/small>[\s\S]*?<b>20% complete<\/b>/.test(html), html.slice(html.indexOf('AMZ-03122026-02-SEA'), html.indexOf('AMZ-03122026-02-SEA') + 700));
  ok('the bar: dark = sent (20%), light = ready in store (13.3%)', /AMZ-03122026-02-SEA[\s\S]*?<i style="width:20\.0%"><\/i><i class="fbao-ready" style="width:13\.3%;min-width:3px">/.test(html));
  ok('the totals row: 5 order(s) and the summed ordered', /<tfoot>[\s\S]*5 order\(s\)[\s\S]*<b>6,756<\/b>/.test(html), (html.match(/<tfoot>[\s\S]*<\/tfoot>/) || [''])[0].slice(0, 400));
  ok('Make FBA list on every row for the FBA team', (html.match(/data-fbao-make=/g) || []).length === 5);
  ok('…and none for someone who may not make lists, but See SKUs still', (B => !/data-fbao-make=/.test(B.fbaoHtml()) && /data-fbao-skus=/.test(B.fbaoHtml()))(load({ sales: SALES, fg: FG, may: false })));
  A.FBAO.mode = 'AIR';
  const air = A.fbaoHtml();
  ok('the AIR chip leaves the two AIR orders, the chip counts stay for both modes', (air.match(/<tr><td><span class="pill/g) || []).length === 2 && /AIR · 2/.test(air) && /SEA · 3/.test(air));
  ok('not read yet → "Reading…"', /Reading the Amazon sales orders/.test(load({}).fbaoHtml()));
  const E = load({ sales: SALES }); E.FBAO.err = 'offline';
  ok('a read that failed says so, with the reason', /could not be read: offline/.test(E.fbaoHtml()));
  ok('nothing to send says so', /No approved Amazon sales order/.test(load({ sales: [] }).fbaoHtml()));
}

console.log('— the tabs');
{
  const A = load({ sales: SALES, fg: FG });
  A.fbaoRender();
  ok('opens on "Amazon orders to send · 5", with "FBA lists waiting · 2" and "Dispatches"',
    /aria-selected="true" class="on">Amazon orders to send · 5</.test(A.box('fbaTabs').innerHTML) && /FBA lists waiting · 2/.test(A.box('fbaTabs').innerHTML) && /Dispatches/.test(A.box('fbaTabs').innerHTML), A.box('fbaTabs').innerHTML);
  ok('on the orders tab the toolbar, lists and table are hidden', A.box('fbaTop').classList.contains('fbt-off') && A.box('fbaLists').classList.contains('fbt-off') && A.box('fbaTableCard').classList.contains('fbt-off') && !A.box('fbaAmz').classList.contains('fbt-off'));
  A.FBAO.tab = 'disp'; A.fbaoRender();
  ok('Dispatches: the toolbar and table as before, no lists, no orders', !A.box('fbaTop').classList.contains('fbt-off') && !A.box('fbaTableCard').classList.contains('fbt-off') && A.box('fbaLists').classList.contains('fbt-off') && A.box('fbaAmz').classList.contains('fbt-off'));
  const L = load({ sales: SALES, fg: FG, lists: false, savedTab: 'lists' }); L.fbaoRender();
  ok('FBA lists off: no lists tab, and a saved "lists" tab falls to Dispatches', !/FBA lists waiting/.test(L.box('fbaTabs').innerHTML) && L.FBAO.tab === 'disp');
}

console.log('— See SKUs and Make FBA list');
(async () => {
  {
    const A = load({ sales: SALES, fg: FG, stock: { E: 20, F: 0 } });
    A.fbaoSkusOpen('AMZ-03122026-02-SEA');
    const d = A.dialogs[0];
    ok('See SKUs: one row per SKU with ordered, ready, sent, pending', d && /<th scope="row">E<\/th><td class="num">100<\/td><td class="num">20<\/td><td class="num">30<\/td><td class="num"><b class="fbao-pend">70<\/b>/.test(d.html), d && d.html);
    ok('See SKUs has a Status · shipment column, and says nothing is ticked by hand', /Status · shipment/.test(d.html) && /Nothing is ticked by hand/.test(d.html));
    ok('See SKUs has an Export button naming the order', /<button[^>]*data-fbao-export="AMZ-03122026-02-SEA"[^>]*>Export<\/button>/.test(d.html));
    A.fbaoExport('AMZ-03122026-02-SEA');
    const dl = A.downloads[0], rowsCsv = dl ? dl.lines : [];
    ok('Export downloads fba-order-<order>, one line per SKU under a heading', dl && dl.name === 'fba-order-AMZ-03122026-02-SEA' && rowsCsv.length === 1 + A.fbaoOrders().find(x => x.no === 'AMZ-03122026-02-SEA').skus.length, JSON.stringify(rowsCsv));
    ok('…with the heading, and the pieces as on screen (E: 100 ordered, 20 ready, 30 sent, 70 pending)', rowsCsv[0] === 'Sales order,Mode,SKU,Ordered,Ready in store,Sent to FBA,Pending,% complete,Status,Shipment' && rowsCsv.some(l => /^AMZ-03122026-02-SEA,SEA,E,100,20,30,70,/.test(l)), rowsCsv.join(' / '));
    ok('…the status in words, not HTML', rowsCsv.every(l => !/</.test(l)) && rowsCsv.some(l => /Part sent/.test(l)), rowsCsv.join(' / '));
    const click = (attr, val) => A.docClicks.forEach(f => f({ target: { closest: sel => (sel === '[' + attr + ']' ? { getAttribute: () => val } : null) } }));
    click('data-fbao-export', 'AMZ-03122026-02-SEA');
    ok('the button in the window is answered by the page', A.downloads.length === 2);
    A.fbaoExport('NOPE');
    ok('an order that has gone: it says so and downloads nothing', A.downloads.length === 2 && /has nothing left to send/.test(A.said[A.said.length - 1].t));
    A.said.length = 0;
    await A.fbaoMake('AMZ-03122026-02-SEA');
    const m = A.made[0];
    ok('Make FBA list: only the SKUs with pieces in the store, on the order\'s lane, each at what the order still needs',
      m && m.orderNo === 'AMZ-03122026-02-SEA' && m.skus.join() === 'E' && m.lane === 'sea' && m.want.E === 70, JSON.stringify(m));
    await A.fbaoMake('AMZ-07122026-02-AIR');
    ok('…none in the store: no box, and it says so', A.made.length === 1 && /none of its SKUs has pieces/.test((A.said[0] || {}).t));
  }

  console.log('— the status of one SKU (12 Dec: how is "shipped to FBA" marked?)');
  {
    const fg = { 'AMZ-X|A': { store: 0, fba: 30, docs: [{ type: 'FBA', qty: 20, shipment: 'FBA15AAA', st: 'shipped' }, { type: 'FBA', qty: 10, shipment: 'FBA15BBB', st: 'shipped' }, { type: 'ISSUE', qty: 5 }] },
      'AMZ-X|B': { store: 12, fba: 0 }, 'AMZ-X|C': { store: 8, fba: 0 }, 'AMZ-X|D': { store: 0, fba: 50, docs: [{ type: 'FBA', qty: 50, st: 'accepted' }] } };
    const fbl = { L1: { orderNo: 'amz-x', status: 'packed', lines: { C: { sku: 'C', qty: 8 } } }, L2: { orderNo: 'AMZ-X', status: 'shipped', lines: { B: { sku: 'B', qty: 12 } } },
      L3: { status: 'open', lines: { B: { sku: 'B', qty: 4 } } } };
    const A = load({ sales: [], fg, fbl });
    const st = (sku, ordered, sent) => A.fbaoStatus('AMZ-X', { sku, ordered, sent, pending: ordered - sent, ready: (fg['AMZ-X|' + sku] || {}).store || 0 });
    const a = st('A', 100, 30);
    ok('part sent: says so, with each shipment ID and its pieces (an ISSUE is not a shipment)', a.tone === 'part' && /70 to go/.test(a.text) && a.ships.join() === 'FBA15AAA · 20 pcs,FBA15BBB · 10 pcs', JSON.stringify(a));
    ok('a SKU on an open FBA list made for this order says "On an FBA list"', st('C', 8, 0).tone === 'list' && /8 pcs/.test(st('C', 8, 0).text));
    ok('…a shipped list, or a list for no order, does not count', st('B', 12, 0).tone === 'ready');
    ok('nothing in the store and nothing sent: "Not in store yet"', st('E', 5, 0).tone === 'none' && /Not in store yet/.test(st('E', 5, 0).text));
    const d = st('D', 50, 50);
    ok('all sent: "Sent — complete"; a dispatch not yet shipped shows as with the FBA team', d.tone === 'done' && d.ships.join() === 'with the FBA team · 50 pcs', JSON.stringify(d));
  }

  console.log('— the list carries the order and ships against it first');
  {
    const ctx = { ME: { email: 'team@test' }, obUC: s => String(s || '').trim().toUpperCase(), FGA_STORE_OF: { 'Ridhi FBA': 'SP' }, FBL_LANES: ['air', 'sea', 'awd'],
      shpHoldKey: s => String(s).toUpperCase(), fgiDmy: x => x, dTodayIndia: () => '2026-12-12', FBL_SOURCE: 'fba list' };
    const calls = [];
    ctx.fgiOutAlloc = (sku, qty, type, first) => { calls.push(first); if (first === 'AMZ-X' && sku === 'NOPE') return { err: 'none' }; return { orders: [{ orderNo: first || 'AUTO', qty }] }; };
    vm.createContext(ctx);
    vm.runInContext(fn(LISTS, 'function fblLines') + fn(LISTS, 'function fblNewList') + fn(LISTS, 'function fblShipRows') + 'this.__ = { fblNewList, fblShipRows };', ctx);
    const { fblNewList, fblShipRows } = ctx.__;
    const v = { account: 'Ridhi FBA', lane: 'sea', lines: [{ sku: 'E', qty: '5' }] };
    ok('a list made for an order keeps its number', fblNewList(Object.assign({ orderNo: 'amz-x' }, v)).rec.orderNo === 'AMZ-X');
    ok('…a list from Finished Goods has none', !('orderNo' in fblNewList(v).rec));
    const rows = fblShipRows('L1', { orderNo: 'AMZ-X', account: 'Ridhi FBA', lane: 'sea', lines: { E: { sku: 'E', qty: 5 }, NOPE: { sku: 'NOPE', qty: 2 } } },
      { E: 5, NOPE: 2 }, { at: 'now', shipment: 'FBA1', shipDate: 'd' });
    ok('its shipment books to that order first', rows.find(r => r.sku === 'E').orders[0].orderNo === 'AMZ-X');
    ok('…and to Auto for a SKU that order has no pieces of (never refused)', rows.find(r => r.sku === 'NOPE').orders[0].orderNo === 'AUTO');
    const plain = fblShipRows('L2', { account: 'Ridhi FBA', lane: 'sea', lines: { E: { sku: 'E', qty: 5 } } }, { E: 5 }, { at: 'now', shipment: 'FBA1', shipDate: 'd' });
    ok('a list with no order ships on Auto, as before', plain[0].orders[0].orderNo === 'AUTO');
  }

  console.log('— Ready in store is the real stock, whichever order it came in for (13 Dec: CPCC018-18 had 24, the bucket said 0)');
  {
    const sales = [so('AMZ-05122026-01-SEA', [{ sku: 'P', qty: 12 }, { sku: 'Q', qty: 12 }, { sku: 'R', qty: 12 }, { sku: 'S', qty: 12 }])];
    const fg = { 'AMZ-05122026-01-SEA|S': { store: 5, fba: 0 } };   // S: 5 received for this order, 2 more are free stock
    const A = load({ sales, fg, stock: { P: 24, Q: 900, R: 0, S: 7 } });
    const o = A.fbaoOrders()[0], by = Object.fromEntries(o.skus.map(s => [s.sku, s]));
    ok('free stock shows as ready (24 in store, nothing received for the order)', by.P.ready === 24 && by.P.readyOrder === 0);
    ok('a SKU with more stock than ordered shows all of it', by.Q.ready === 900);
    ok('no stock: 0', by.R.ready === 0);
    ok('received for the order and free stock are not added twice (5 of the 7)', by.S.ready === 7 && by.S.readyOrder === 5);
    ok('the order\'s own Ready adds what could go now: 12 + 12 + 0 + 7 = 31, not 943', o.ready === 31, String(o.ready));
    ok('the SKU status says where the pieces are when no order received them', /24 in store \(not received for this order\)/.test(A.fbaoStatus('AMZ-05122026-01-SEA', by.P).text) && by.P.ready > 0);
    ok('…and a SKU received for the order keeps the plain wording', A.fbaoStatus('AMZ-05122026-01-SEA', by.S).text === 'Ready in store — make an FBA list');
  }

  console.log('— wiring');
  ok('the Make FBA list box opens for an order on its lane with the order\'s pieces', /async function fblvMakeOpen\(order\)/.test(VIEW) && /if \(order && order\.lane\) start\.lane = order\.lane;/.test(VIEW) && /fblvFillCaps\(skus, want\)/.test(VIEW));
  ok('…and the save passes the order number to fblMake', /fblMake\(\{ id, account: \$\('fblvAccount'\)\.value, lane: \$\('fblvLane'\)\.value, lines, orderNo: order \? order\.orderNo : '' \}\)/.test(VIEW));
  ok('the Finished Goods button still opens it with no order', /\$\('fgFbaList'\)\.onclick = \(\) => fblvMakeOpen\(\);/.test(VIEW));
  ok('renderFba draws the tabs and reads the orders on the orders tab', /fbaoRender\(\); if \(FBAO\.tab === 'orders'\) fbaoLoad\(false\);/.test(read('inventory/fba-dispatch.js')));
  const page = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.html'), 'utf8');
  ok('the page has the tabs, the orders card, and ids on the toolbar and table cards', ['id="fbaTabs"', 'id="fbaAmz"', 'id="fbaTop"', 'id="fbaTableCard"'].every(s => page.includes(s)));
  ok('the file is in the join order', /inventory\/fba-amazon-orders\.js/.test(read('ORDER')));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
