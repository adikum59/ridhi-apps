/* Greige Desk Inventory → Custom orders: only SHP / ONL / Etsy lines of Demand → RFD, a date range, a printer filter, a tick on the lines that can go, and Make challan for the ticked
 * ones through the Send-to-printer card's own review. Made-up lines only.   node tests/greige-custom-orders-test.js   (GD_FILE=<a broken greige-desk.js> for the teeth check) */
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const src = fs.readFileSync(process.env.GD_FILE || __dirname + '/../src/app/flow/greige-desk.js', 'utf8');
const b = src.indexOf("/** What PPC's demand asks of this fabric");
const mk = (rows, ready) => {
  const listeners = {}, calls = { review: 0, alerts: [] };
  const ctx = { UI: { invBoard: 'all', cuFrom: '', cuTo: '', cuPrn: '', cuSel: {}, invView: 'custom', tab: 'inv' }, INV_CSS: '', esc: x => String(x == null ? '' : x), nf: x => String(x), m1: x => (+x).toFixed(1),
    plural: (n, o) => n + ' ' + o + (n === 1 ? '' : 's'), uniq: a => [...new Set(a)], lmMatch: () => true, th: l => '<thead>' + l.map(h => (h === '' ? '<th class="frz"></th>' : '<th>' + h + '</th>')).join('') + '</thead>',
    emptyRow: (c, w) => '<tr>' + w + '</tr>', gdFlowReady: () => ready, render() { calls.rendered = (calls.rendered || 0) + 1; }, alert(m) { calls.alerts.push(m); }, lmSay(k, m) { calls.alerts.push(m); }, r2: x => Math.round((x || 0) * 100) / 100, flowRfdStock: n => ({ 'Sheeting 62': 20, Percale: 100 }[n] || 0),
    document: { addEventListener: (k, f) => { listeners[k] = f; } }, flowScreenAllowed: () => [['drfd']],
    flowRows: () => rows, flowInView: () => true, flowCpActive: () => false,
    flowRfdCover: () => ({ line: { k1: { name: 'Sheeting 62', short: 0 }, k2: { name: 'Sheeting 62', short: 12.5 }, k5: { name: 'Percale', short: 0 } } }),
    flowShLine: x => ({ x, key: x.s.key, pcs: x.r.qty, metres: x.r.qty * 2, printer: x.r.prn || '', printerName: x.r.prnName || '', perPc: x.r.noCloth ? 0 : 2 }),
    flowShKind: l => (l.x.r.cut ? 'cut' : 'run'), flowShWhyNot: (S, l) => (l.perPc > 0 ? (l.printer ? '' : 'PPC has not given it a printer yet — PPC sets it first') : 'No cloth per piece on its master row — add it there first'),
    flowShReviewOpen() { calls.review++; }, flowShCommit() {}, FLOW_SH: null, calls, listeners,
    pslSlot: l => '<slot ' + l.orderNo + '|' + l.sku + '|' + l.qty + '>', pslFill() {} };
  vm.createContext(ctx);
  /* the real order cloth goes in (flow-demand.js): Shopify board first, then oldest */
  const dm = fs.readFileSync(__dirname + '/../src/app/flow/flow-demand.js', 'utf8');
  vm.runInContext(dm.slice(dm.indexOf('const flowIsShpOrder'), dm.indexOf('function flowRfdCover(')), ctx);
  vm.runInContext("var UI_ = UI; function render() { calls.rendered = (calls.rendered || 0) + 1; }", ctx);
  vm.runInContext(src.slice(src.indexOf('var CU_BOARDS'), b), ctx);
  /* 1 Dec: `document` is the desk's shadow root, there only once mounted — nothing may be wired at load; open() wires it */
  ctx.wiredAtLoad = Object.keys(listeners).length;
  vm.runInContext('wireCustom()', ctx); return ctx;
};
const R = (no, key, qty, o) => ({ r: Object.assign({ orderNo: no, sku: 'S-' + key, qty, orderDate: '2026-11-2' + key.slice(1), prn: 'p1', prnName: 'RBP-Bagru', size: { k1: '60x60', k2: '90x90', k5: '54x54' }[key] || '' }, o || {}), s: { key, route: 'print', plan: { fabric: { name: key === 'k5' ? 'Percale' : 'Sheeting 62' } } } });
let ok = 0; const t = (c, m) => { assert(c, m); ok++; };
const rows = [R('SHP-7862', 'k1', 4), R('AMZ-24112026-01-AIR', 'k3', 9), R('ONL-12', 'k2', 3, { prn: 'p2', prnName: 'Bhavya' }), R('ETSY-5', 'k4', 0), R('SHP-9', 'k5', 2, { noCloth: true })];
const c = mk(rows, true);
const L = vm.runInContext('cuLines()', c);
t(L.length === 3 && L.map(x => x.board).join() === 'shp,shp,onl', 'Amazon and the 0-pcs line are out; Shopify board first, then oldest');
let h = vm.runInContext('cuHtml()', c);
t(/data-cusel="k1"/.test(h) && /data-cusel="k2"/.test(h), 'lines that can go have a tick');
t(!/data-cusel="k5"/.test(h) && /No cloth per piece/.test(h), 'a line with no cloth per piece has none, and says why');
t(/data-cuf="cuFrom"/.test(h) && /data-cuf="cuTo"/.test(h) && /All printers/.test(h) && /RBP-Bagru/.test(h) && /Bhavya/.test(h), 'date range and printer filter');
t(!/Pivot/.test(h), 'no pivot buttons');
t(/<slot SHP-7862\|S-k1\|4>/.test(h) && /<slot ONL-12\|S-k2\|3>/.test(h), 'each line draws the printer-stock slot for its order, SKU and pieces to make (orders/printer-stock-lines.js)');
// printer filter + date range
vm.runInContext("UI.cuPrn='p2'", c); h = vm.runInContext('cuHtml()', c); t(/data-cusel="k2"/.test(h) && !/data-cusel="k1"/.test(h), 'printer filter');
vm.runInContext("UI.cuPrn=''; UI.cuFrom='2026-11-22'", c); h = vm.runInContext('cuHtml()', c); t(!/data-cusel="k1"/.test(h) && /data-cusel="k2"/.test(h), 'date range from');
vm.runInContext("UI.cuFrom=''; UI.cuTo='2026-11-21'", c); h = vm.runInContext('cuHtml()', c); t(/data-cusel="k1"/.test(h) && !/data-cusel="k2"/.test(h), 'date range to');
// ticks and Make challan
vm.runInContext("UI.cuTo=''", c);
vm.runInContext("UI.cuSel={k1:true,k2:true,k5:true}", c);
h = vm.runInContext('cuHtml()', c); t(/2 selected · 7 pcs · 14\.0 m/.test(h), 'the selection counts only what can go: k5 is dropped'); t(!/data-cumake="1" disabled/.test(h), 'Make challan is on');
c.listeners.change({ target: { getAttribute: k => (k === 'data-cuall' ? '1' : null), checked: false } }); t(Object.keys(vm.runInContext('UI.cuSel', c)).length === 0, 'select-all off clears');
c.listeners.change({ target: { getAttribute: k => (k === 'data-cuall' ? '1' : null), checked: true } }); t(Object.keys(vm.runInContext('UI.cuSel', c)).sort().join() === 'k1,k2', 'select-all ticks what can go');
vm.runInContext('cuMake()', c);
t(c.calls.review === 1, 'the review opens');
const S = vm.runInContext('FLOW_SH', c);
t(S.lines.length === 2 && S.tick.has('k1') && S.tick.has('k2') && S.review && typeof S.after === 'function', 'the card state carries the ticked lines');
vm.runInContext("UI.cuSel={}", c); vm.runInContext('cuMake()', c); t(c.calls.alerts.length === 1 && c.calls.review === 1, 'nothing ticked: no review');
t(c.wiredAtLoad === 0 && typeof c.listeners.change === 'function', 'no listener is added at load (the shadow root is not there yet); wireCustom adds them');
t(/data-cuf="cuPrn"/.test(src) && /wireCustom\(\); \}/.test(src), 'open() calls wireCustom with the other wire functions');
// the printer filter through the change listener (what the screen does)
vm.runInContext("UI.cuSel={}; UI.cuPrn=''; UI.cuRep=false", c);
c.listeners.change({ target: { getAttribute: k => (k === 'data-cuf' ? 'cuPrn' : null), value: 'p2' } });
t(vm.runInContext('UI.cuPrn', c) === 'p2' && !/data-cusel="k1"/.test(vm.runInContext('cuHtml()', c)), 'choosing a printer filters the list');
vm.runInContext("UI.cuPrn=''", c);
// PRINTER-WISE TOTAL (1 Dec): per printer, under the filters, view only
h = vm.runInContext('cuHtml()', c); t(/data-curep="1"/.test(h) && !/Printer-wise total to send/.test(h), 'the Printer-wise total button, report off by default');
c.listeners.click({ target: { closest: s => (/data-curep/.test(s) ? { getAttribute: k => (k === 'data-curep' ? '1' : null) } : null) } });
h = vm.runInContext('cuHtml()', c);
t(/Printer-wise total to send/.test(h) && /Pick a printer in the filter above/.test(h) && !/<th class="tl">Size<\/th>/.test(h), 'no printer picked: the report asks for one');
vm.runInContext("UI.cuPrn='p1'", c); h = vm.runInContext('cuHtml()', c);
t(/RBP-Bagru · all order dates/.test(h) && /<td class="tl">60x60<\/td><td class="num">4<\/td>/.test(h) && /<td class="tl">54x54<\/td><td class="num">2<\/td>/.test(h) && /Total<\/td><td class="num"[^>]*>6<\/td>/.test(h) && !/90x90/.test(h), 'RBP-Bagru only: size by size, 60x60 4 + 54x54 2 = 6; Bhavya\'s 90x90 not in it');
vm.runInContext("UI.cuPrn='p2'", c); h = vm.runInContext('cuHtml()', c);
t(/<td class="tl">90x90<\/td><td class="num">3<\/td>/.test(h) && !/60x60/.test(h), 'Bhavya only: 90x90 3');
vm.runInContext("UI.cuPrn='p1'; UI.cuFrom='2026-11-22'", c); h = vm.runInContext('cuHtml()', c);
t(/2026-11-22 → today/.test(h) && /<td class="tl">54x54<\/td><td class="num">2<\/td>/.test(h) && !/<td class="tl">60x60<\/td>/.test(h), 'the report follows the date range');
vm.runInContext("UI.cuPrn=''; UI.cuFrom=''; UI.cuRep=false", c);
// CUT PIECES CAN BE TICKED (1 Dec): Make challan puts them on the cutting list, fabric by fabric; mixed with running cloth it refuses
(async () => { const cc = mk([R('SHP-1', 'k1', 4, { cut: true }), R('SHP-2', 'k2', 3, { cut: true }), R('SHP-3', 'k5', 2, { cut: true })], true);
  const cps = []; cc.flowCpCardSave = async S => { cps.push(S.fabric + ':' + [...S.tick].join('+') + ':' + S.kind); return ''; };
  const hh = vm.runInContext('cuHtml()', cc); t(/data-cusel="k1"/.test(hh) && !/Cut pieces: send it from Demand/.test(hh), 'a cut-pieces line has a tick now');
  vm.runInContext("UI.cuSel={k1:true,k2:true,k5:true}", cc); vm.runInContext('cuMake()', cc);
  await new Promise(r => setTimeout(r, 0));
  t(cps.join() === 'Sheeting 62:k1+k2:cut,Percale:k5:cut' && cc.calls.review === 0, 'ticked cut pieces go to the cutting list, one fabric at a time — no printer challan review');
  const mx = mk([R('SHP-1', 'k1', 4, { cut: true }), R('SHP-2', 'k2', 3)], true); mx.flowCpCardSave = async () => '';
  vm.runInContext("UI.cuSel={k1:true,k2:true}", mx); vm.runInContext('cuMake()', mx);
  t(mx.calls.alerts.length === 1 && /separately/.test(mx.calls.alerts[0]) && mx.calls.review === 0, 'cut pieces and running cloth ticked together: told to send them separately');
t(/Loading the custom orders/.test(vm.runInContext('cuHtml()', mk([], false))), 'loading state');
// PENDING CHALLAN · HISTORY (1 Dec): the list is what still needs a challan; History lists the challans made for board orders
{ const hc = mk(rows, true);
  hc.FLOW = { ch: {
    'RFD-1': { no: 'RFD-1', date: '2026-11-29', vendor: { code: 'p1', name: 'RBP-Bagru' }, lines: [{ key: 'SHP-7__S1', sku: 'S1', fabric: 'Sheeting 62', pcs: 2, print: { kind: 'sku' } }, { key: 'AMZ-1__S9', sku: 'S9', metres: 5 }], receipts: { r1: { items: { 'SHP-7__S1': 2 } } } },
    'RFD-2': { no: 'RFD-2', date: '2026-11-30', vendor: { code: 'p2', name: 'Bhavya' }, lines: [{ key: 'ONL-3__S2', sku: 'S2', fabric: 'Percale', metres: 3 }] },
    'RFD-3': { no: 'RFD-3', date: '2026-11-30', cancelled: { why: 'x' }, vendor: { code: 'p1' }, lines: [{ key: 'SHP-8__S3', pcs: 1, print: { kind: 'sku' } }] } } };
  hc.flowChUnit = l => (l && l.print && l.print.kind === 'sku' ? 'pcs' : 'm'); hc.flowChSent = l => (hc.flowChUnit(l) === 'pcs' ? +l.pcs || 0 : +l.metres || 0);
  hc.flowChRecv = c => { const o = {}; Object.values(c.receipts || {}).forEach(rc => Object.entries(rc.items || {}).forEach(([k, v]) => { o[k] = (o[k] || 0) + v; })); return o; };
  hc.flowChMoved = () => false;
  let hh = vm.runInContext('cuHtml()', hc);
  t(/data-cutab="pend"[^>]*>Pending challan <span class="n">3<\/span>/.test(hh) && /data-cutab="hist"[^>]*>History · challans made <span class="n">2<\/span>/.test(hh) && /data-cusel="k1"/.test(hh), 'the Pending challan tab is the list (3 lines); History counts 2 challan lines (Amazon and cancelled left out)');
  hc.listeners.click({ target: { closest: s => (/data-cutab/.test(s) ? { getAttribute: k => (k === 'data-cutab' ? 'hist' : null) } : null) } });
  hh = vm.runInContext('cuHtml()', hc);
  t(/data-cuprint="RFD-2"/.test(hh) && /data-cuprint="RFD-1"/.test(hh) && !/RFD-3/.test(hh) && !/AMZ-1/.test(hh) && !/data-cusel=/.test(hh), 'History shows the made challans (newest first), no ticks, no cancelled challan, no Amazon line');
  t(hh.indexOf('RFD-2') < hh.indexOf('RFD-1') && /back in full/.test(hh) && /with the printer/.test(hh), 'newest first; RFD-1 back in full, RFD-2 still with the printer');
  vm.runInContext("UI.cuPrn='p2'", hc); hh = vm.runInContext('cuHtml()', hc);
  t(/RFD-2/.test(hh) && !/data-cuprint="RFD-1"/.test(hh), 'the printer filter works on History');
  vm.runInContext("UI.cuPrn=''; UI.cuTo='2026-11-29'", hc); hh = vm.runInContext('cuHtml()', hc);
  t(/data-cuprint="RFD-1"/.test(hh) && !/data-cuprint="RFD-2"/.test(hh), 'the date range works on the challan date'); }
// ---- one printer picked: its running-cloth lines by fabric (Vishesh, 3 Dec) ----
vm.runInContext("UI.cuSel={}; UI.cuPrn='p1'", c); h = vm.runInContext('cuHtml()', c);
t(!/data-cugrp/.test(vm.runInContext("UI.cuPrn=''; cuHtml()", c)), 'no printer picked: the flat list, no fabric headers');
vm.runInContext("UI.cuPrn='p1'", c); h = vm.runInContext('cuHtml()', c);
t(/data-cugrp="Sheeting 62"/.test(h) && /data-cugrp="Percale"/.test(h) && h.indexOf('data-cugrp="Sheeting 62"') < h.indexOf('data-cusel="k1"'), 'a printer picked: each fabric has its own header row, lines under it');
t(/8.0 m needed · 20.0 m on the shelf · enough/.test(h), 'the header says the metres needed against the shelf: enough');
t(/nothing here can go yet/.test(h) && /data-cugrp="Percale"[^>]* disabled/.test(h), 'a fabric with no line that can go: said, and its tick is off');
c.listeners.change({ target: { getAttribute: k => (k === 'data-cugrp' ? 'Sheeting 62' : null), checked: true } });
t(Object.keys(vm.runInContext('UI.cuSel', c)).join() === 'k1', 'one tick for the whole fabric ticks its lines that can go (p1 only: k2 is another printer)');
c.listeners.change({ target: { getAttribute: k => (k === 'data-cugrp' ? 'Sheeting 62' : null), checked: false } });
t(Object.keys(vm.runInContext('UI.cuSel', c)).length === 0, '…and the same tick clears them');
// a fabric whose lines need more than the shelf holds
c.flowRfdStock = n => ({ 'Sheeting 62': 5, Percale: 100 }[n] || 0);
h = vm.runInContext('cuHtml()', c);
t(/needs 8.0 m · only 5.0 m on the shelf · cannot go as a whole/.test(h) && /data-cugrp="Sheeting 62"[^>]* disabled/.test(h), 'short of cloth: the whole-fabric tick is off and the header says why');
vm.runInContext("UI.cuSel={k1:true}", c); h = vm.runInContext('cuHtml()', c); const before = c.calls.review;
t(/8.0 m ticked, the shelf holds 5.0 m/.test(h), 'ticking beyond the shelf is said at the fabric');
vm.runInContext('cuMake()', c); t(c.calls.review === before && /Sheeting 62: 8.0 m ticked, the shelf holds 5.0 m/.test(c.calls.alerts[c.calls.alerts.length - 1]), 'Make challan refuses a fabric ticked beyond the shelf, in words');
c.flowRfdStock = n => ({ 'Sheeting 62': 20 }[n] || 0); vm.runInContext('cuMake()', c);
t(c.calls.review === before + 1, 'with enough on the shelf the same ticks go through to the review');
t(/Loading the custom orders/.test(vm.runInContext('cuHtml()', mk([], false))), 'loading state');
// the tick of one fabric ticks that fabric only, not the printer's other fabrics
const k6 = R('SHP-5', 'k6', 1); k6.s.plan.fabric.name = 'Percale';
const c2 = mk([R('SHP-7862', 'k1', 4), k6], true); vm.runInContext("UI.cuPrn='p1'", c2); vm.runInContext('cuHtml()', c2);
c2.listeners.change({ target: { getAttribute: k => (k === 'data-cugrp' ? 'Sheeting 62' : null), checked: true } });
t(Object.keys(vm.runInContext('UI.cuSel', c2)).join() === 'k1', 'the tick of Sheeting 62 leaves the Percale line alone');
// a cut-piece line is never in a fabric group, even when a printer is picked (requirement: cuGroups/cuOver count running cloth only)
const k7 = R('SHP-6', 'k7', 5, { cut: true }); k7.s.plan.fabric.name = 'Sheeting 62';
const c3 = mk([R('SHP-7862', 'k1', 4), k7], true); vm.runInContext("UI.cuPrn='p1'", c3); const h3 = vm.runInContext('cuHtml()', c3);
t(/8.0 m needed · 20.0 m on the shelf · enough/.test(h3), "the fabric group's needed metres are k1's 8.0 m only — k7 (cut, 10.0 m) is not folded in");
t(h3.indexOf('data-cugrp="Sheeting 62"') < h3.indexOf('data-cusel="k7"') && /data-cusel="k7"/.test(h3), 'the cut-piece line still shows, plain, after the fabric group — not inside it');
console.log(ok + ' passed, 0 failed'); })().catch(e => { console.error(e); process.exit(1); });
