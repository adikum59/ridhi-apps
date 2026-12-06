/* The printer's hold (Vishesh, 23 Nov): a NEW plan's Vendor Order line is not shown to the printer until its RFD challan is made.
 * Covers flow/flow-printorder.js (flowHoldOn, flowVoLines, flowVoSync, flowVoRelease), flow/flow-vendor.js (flowVpAfterLoad),
 * the new access right flprn, the bell item in core/friendly.js and the Greige Desk pill.
 *   node tests/printer-hold-test.js      (SRC_DIR=<dir> to test another copy of src/app — used to prove the tests have teeth) */
const fs = require('fs'), path = require('path');
const APP = process.env.SRC_DIR || path.join(__dirname, '..', 'src', 'app');
const read = f => fs.readFileSync(path.join(APP, f), 'utf8');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')); } };

const FLOW_SRC = read('flow/flow-printorder.js') + '\n' + read('flow/flow-vendor.js');
const K1 = 'AMZ-1__S1', K2 = 'AMZ-1__S2';
const item = (sku, code, metres) => ({ sku, pcs: 5, metres, unit: 'm', print: { kind: 'fabric', code, label: 'Rb · Red · Hand' } });

/** The flow code with its outside helpers faked: ls = localStorage, ch = the RFD challan index, vo = Vendor Orders read. */
function load(opts) {
  opts = opts || {};
  const ls = Object.assign({}, opts.ls || {});
  const ctx = {
    FLOW: { po: {}, ppc: {}, ch: {} }, FLOW_ON: true, FLOW_COMPANY: 'Ridhi', VO: { rows: opts.vo || [] }, VP: opts.vp || {}, ME: Object.assign({ email: 'ppc@x', admin: false }, opts.me || {}),
    localStorage: { getItem: k => (k in ls ? ls[k] : null), setItem: (k, v) => { ls[k] = String(v); }, removeItem: k => { delete ls[k]; } },
    flowChIndex: () => opts.ch || {}, flowRows: () => [], flowR2: n => Math.round((+n || 0) * 100) / 100, obUC: s => String(s == null ? '' : s).trim().toUpperCase(),
    fabKey: v => String(v || '').trim().toUpperCase(), cutSkuOf: () => ({ brand: 'B', color: 'Red', fabric: 'Cotton' }), ptImgOf: () => '', voFabricCatalogue: () => new Map(),
    voLines: o => (Array.isArray(o.lines) ? o.lines : Object.values(o.lines || {})).filter(Boolean),
    voNewOrderNo: (() => { let n = 0; return () => 'VPO-T' + (++n); })(), voTodayDMY: () => '23/11/2026',
    vpRawCtx: () => ({}), vpLineRaw: (o, l) => ({ raw: (opts.given || {})[l.lineId] || 0 }),
    ptList: x => x || [], ptGet: async () => opts.branch || null, flowTestsOn: () => false, flowMay: () => false, nf: v => String(v), $: () => null,
  };
  const api = new Function(...Object.keys(ctx), FLOW_SRC + '\n;return { flowHoldOn, flowVoLines, flowVoSync, flowVoRelease, flowVpAfterLoad, flowVpHoldApply, flowHoldSaveFlag, VO:()=>VO, VP:()=>VP, setAs:v=>{FLOW_VP_AS=v}, ls:()=>ls };')(...Object.values(ctx));
  return api;
}
const printOrder = items => ({ no: 'PRN-1', orderNo: 'AMZ-1', printer: { code: 'P1', name: 'Sanganer Prints' }, items: Object.fromEntries(items.map(([k, it]) => [k, it])) });
const planOf = () => ({ dates: { cut: '2026-12-01' }, fabric: { name: 'Cotton' }, print: { dir: 'Hand' } });
/** Run a sync of one print order and return { patch, order } for the Vendor Order it placed. */
function sync(A, po, nos) { const local = { [po.no]: po }, patch = {}; const r = A.flowVoSync(local, nos || [po.no], patch, planOf); return { patch, placed: r.placed, local }; }
const runningLines = res => (res.placed.find(o => o.orderType === 'running') || { lines: [] }).lines;

console.log('The switch');
{
  ok('missing flag = ON since 24 Nov (Ravi: the printer sees an order only once its cloth went)', load().flowHoldOn() === true);
  ok('config/flags.printerHold false (kept as printerHoldLast 0) = off', load({ ls: { printerHoldLast: '0' } }).flowHoldOn() === false);
  ok('last answer 1 = on', load({ ls: { printerHoldLast: '1' } }).flowHoldOn() === true);
  ok('device override 0 beats the flag', load({ ls: { printerHoldLast: '1', printerHold: '0' } }).flowHoldOn() === false);
  ok('device override 1 turns it on', load({ ls: { printerHold: '1' } }).flowHoldOn() === true);
  const A = load(); A.flowHoldSaveFlag(true); ok('saving the flag keeps it for the next load', A.flowHoldOn() === true);
  A.flowHoldSaveFlag(false); ok('saving off clears it', A.flowHoldOn() === false);
}

console.log('Placing a plan');
{
  const po = printOrder([[K1, item('S1', 'RB1-H', 10)]]);
  const off = sync(load({ ls: { printerHold: '0' } }), po);
  ok('switch off: nothing is held', runningLines(off).length === 1 && !runningLines(off)[0].awaitRfd);
  const on = sync(load({ ls: { printerHold: '1' } }), po);
  ok('switch on: a new plan\'s line is held', runningLines(on).length === 1 && runningLines(on)[0].awaitRfd === true);
  const withCh = sync(load({ ls: { printerHold: '1' }, ch: { [K1]: { no: 'RFD-1' } } }), po);
  ok('switch on, but the line already has a challan: visible', !runningLines(withCh)[0].awaitRfd);
}
console.log('Older SHP board orders are not held (Ravi, 1 Dec)');
{
  /* the board's own rule, as in flow-core.js: SHP- and dated from 28 Oct; the date as written */
  const board = { flowBoardOwns: r => /^SHP-/.test(r.orderNo) && String(r.orderDate) >= '2026-10-28', flowBoardDay: r => String(r.orderDate || '') };
  const runFor = (no, date) => {
    const k = no + '__S1', po = { no: 'PRN-9', orderNo: no, printer: { code: 'P1', name: 'Sanganer Prints' }, items: { [k]: item('S1', 'RB1-H', 10) } };
    const ctxSrc = FLOW_SRC;
    const ls = { printerHold: '1' };
    const ctx = { FLOW: { po: {}, ppc: {}, ch: {} }, FLOW_ON: true, FLOW_COMPANY: 'Ridhi', VO: { rows: [] }, VP: {}, ME: { email: 'ppc@x', admin: false },
      localStorage: { getItem: x => (x in ls ? ls[x] : null), setItem: () => {}, removeItem: () => {} },
      flowChIndex: () => ({}), flowRows: () => [{ r: { orderNo: no, sku: 'S1', orderDate: date, qty: 5 }, s: { key: k } }], flowR2: n => Math.round((+n || 0) * 100) / 100,
      obUC: s => String(s == null ? '' : s).trim().toUpperCase(), fabKey: v => String(v || '').trim().toUpperCase(), cutSkuOf: () => ({ brand: 'B', color: 'Red', fabric: 'Cotton' }),
      ptImgOf: () => '', voFabricCatalogue: () => new Map(), voLines: o => (Array.isArray(o.lines) ? o.lines : Object.values(o.lines || {})).filter(Boolean),
      voNewOrderNo: () => 'VPO-X', voTodayDMY: () => '01/12/2026', vpRawCtx: () => ({}), vpLineRaw: () => ({ raw: 0 }), ptList: x => x || [], ptGet: async () => null,
      flowTestsOn: () => false, flowMay: () => false, nf: v => String(v), $: () => null, flowBoardOwns: board.flowBoardOwns, flowBoardDay: board.flowBoardDay };
    const A2 = new Function(...Object.keys(ctx), ctxSrc + '\n;return { flowVoSync };')(...Object.values(ctx));
    const local = { [po.no]: po }, patch = {}; const res = A2.flowVoSync(local, [po.no], patch, planOf);
    return runningLines({ placed: res.placed })[0] || {};
  };
  const old = runFor('SHP-8110', '2026-11-03'), d28 = runFor('SHP-9200', '2026-11-28'), d30 = runFor('SHP-9300', '2026-11-30'), amz = runFor('AMZ-01112026-01', '2026-11-01');
  ok('a SHP board order dated 3 Nov: shown to the printer at once, no hold, no "given so far" gate', !old.awaitRfd && !old.rfdGate, JSON.stringify(old));
  ok('dated 28 Nov and 30 Nov: held until the RFD challan, with the gate', d28.awaitRfd === true && d28.rfdGate === true && d30.awaitRfd === true);
  ok('an Amazon order keeps the hold whatever its date', amz.awaitRfd === true);
}

console.log('Orders already placed');
{
  const A = load({ ls: { printerHold: '1' } });
  const po = printOrder([[K1, item('S1', 'RB1-H', 10)]]);
  const old = { id: 'vpo1', orderNo: 'VPO-1', vendorCode: 'P1', orderType: 'running', status: 'Placed', lines: [{ lineId: 'ln_old', sku: 'RB1-H', flowPart: K1 + '|body', meters: 10 }] };
  A.VO().rows = [old]; po.vo = { running: { code: 'P1', id: 'vpo1', orderNo: 'VPO-1' } };
  const res = sync(A, po);
  ok('a line already on the Vendor Order without the flag stays visible after a re-plan', !runningLines(res)[0].awaitRfd);
  const held = Object.assign({}, old, { lines: [Object.assign({}, old.lines[0], { awaitRfd: true })] });
  A.VO().rows = [held];
  ok('a line still held stays held after a re-plan (no challan yet)', runningLines(sync(A, po))[0].awaitRfd === true);
  const po2 = printOrder([[K1, item('S1', 'RB1-H', 10)], [K2, item('S1', 'RB1-H', 6)]]); po2.vo = po.vo;
  A.VO().rows = [old];
  const two = runningLines(sync(A, po2));
  ok('visible old part and held new part of the SAME fabric are not merged', two.length === 2 && two.filter(l => l.awaitRfd).length === 1, JSON.stringify(two.map(l => [l.flowPart, l.awaitRfd])));
  ok('the held line carries only the new part', (two.find(l => l.awaitRfd) || {}).flowPart === K2 + '|body');
  const noMerge = load({ ls: { printerHold: '1' } }).flowVoLines(po2, planOf, new Map([[K1 + '|body', false]]));
  ok('flowVoLines: known visible + new held = two lines', noMerge.running.length === 2);
}

async function portalTests() {
console.log('The printer\'s portal');
  const rows = () => [
    { id: 'a', orderNo: 'VPO-A', vendorCode: 'P1', lines: [{ lineId: '1', flowPart: K1 + '|body', awaitRfd: true, notes: 'n1' }, { lineId: '2', flowPart: K2 + '|body', notes: 'n2' }] },
    { id: 'b', orderNo: 'VPO-B', vendorCode: 'P1', lines: [{ lineId: '3', flowPart: 'X|body', awaitRfd: true }] },
    { id: 'c', orderNo: 'VPO-C', vendorCode: 'P1', lines: [{ lineId: '4', flowPart: 'Y|body' }] },
  ];
  const printer = load({ vp: { code: 'P1', name: 'Sanganer', rows: rows() } });
  await printer.flowVpAfterLoad();
  {
    const P = printer.VP().rows;
    ok('printer sign-in: held line shown too, still marked awaitRfd', P.find(o => o.id === 'a').lines.length === 2 && P.find(o => o.id === 'a').lines[0].lineId === '1' && P.find(o => o.id === 'a').lines[0].awaitRfd === true);
    ok('printer sign-in: order with every line held is shown too', P.some(o => o.id === 'b') && P.find(o => o.id === 'b').lines[0].awaitRfd === true);
    ok('printer sign-in: old order untouched', P.find(o => o.id === 'c').lines.length === 1);
    const admin = load({ me: { admin: true }, vp: { code: 'P1', name: 'Sanganer', rows: [] }, branch: rows() });
    admin.setAs({ code: 'P1', name: 'Sanganer' });
    await admin.flowVpAfterLoad();
    const V = admin.VP().rows, a = V.find(o => o.id === 'a');
    ok('View as printer = what the printer sees: held line shown too, all-held order shown too', a.lines.length === 2 && V.some(o => o.id === 'b'));
  }
}

/* ONLY WHAT WAS GIVEN (Ravi, 24 Nov: 400 ordered, 100 given → the printer sees 100) */
async function gateTests() {
  console.log('Only what the RFD challans gave');
  const rows = () => [{ id: 'g', orderNo: 'VPO-G', vendorCode: 'P1', lines: [
    { lineId: '1', flowPart: K1 + '|sku', rfdGate: true, qty: 400, notes: 'n1' },
    { lineId: '2', flowPart: K2 + '|body', rfdGate: true, meters: 120, notes: 'n2' },
    { lineId: '3', flowPart: 'Z|body', rfdGate: true, qty: 50 },
    { lineId: '4', flowPart: 'Y|body', qty: 30 }] }];
  const P = load({ vp: { code: 'P1', name: 'Sanganer', rows: rows() }, given: { 1: 100, 2: 120 } });
  await P.flowVpAfterLoad();
  const L = (P.VP().rows[0] || { lines: [] }).lines, by = id => L.find(l => l.lineId === id);
  ok('400 ordered, 100 pieces given → the printer sees 100', by('1') && by('1').qty === 100 && by('1').orderedTotal === 400 && /Given so far: 100 pcs of 400 pcs/.test(by('1').notes));
  ok('all the metres given → the line as ordered', by('2') && by('2').meters === 120 && by('2').notes === 'n2');
  ok('a gated line with nothing given yet stays visible, at its full ordered quantity, still marked awaitRfd', !!by('3') && by('3').qty === 50 && by('3').awaitRfd === true);
  ok('an old line (no gate) is untouched', by('4') && by('4').qty === 30);
  const A = load({ me: { admin: true }, vp: { code: 'P1', name: 'Sanganer', rows: [] }, branch: rows(), given: { 1: 100 } });
  A.setAs({ code: 'P1', name: 'Sanganer' }); await A.flowVpAfterLoad();
  const a1 = A.VP().rows[0].lines.find(l => l.lineId === '1');
  ok('View as printer: the same 100 the printer sees', a1.qty === 100 && a1.orderedTotal === 400);
  const H = load({ ls: { printerHold: '1' } });
  const held = sync(H, printOrder([[K1, item('S1', 'RB1-H', 10)]]));
  /* the amber box on top of the order: full quantity, what came, colour for all of it at once */
  { const vp = read('vendors/portal/vendor-portal.js'), fn = vp.slice(vp.indexOf('function vpPartItems'), vp.indexOf('function vpProgHtml'));
    const N = new Function('voLines', 'vpRawCtx', 'vpLineRaw', 'esc', 'nf', 'vpForOrders', fn + '\n;return vpPartNotice;')(o => o.lines, () => ({}), (o, l) => ({ raw: l.lineId === '1' ? 100 : 120 }), x => String(x), v => String(v), l => (l.forOrders || []).map(x => x.orderNo));
    const html = N({ lines: [by('1'), by('2'), by('4')] });
    ok('the printer is told: full order 400 pcs, pieces for 100 given — make the colour for all of it in one go', /full order <b>400 pcs<\/b>/.test(html) && /for <b>100 pcs<\/b> given so far/.test(html) && /Make the colour for the FULL order in one go/.test(html), html);
    ok('…not for a line given in full, nor an old line', !/120 m/.test(html) && !/30 pcs/.test(html));
    ok('the box sits on top of the order in both portal layouts', (vp.match(/\$\{vpPartNotice\(o\)\}\$\{vpProgHtml\(o\)\}/g) || []).length === 2);
    ok('View as printer sees the same box (full line, nothing capped)', /full order <b>400 pcs<\/b>/.test(N({ lines: [a1] })));
    /* 25 Nov: the real order number on the box, the box above the order sheet, and a pop-up once */
    const so = l => Object.assign({ forOrders: [{ orderNo: 'AMZ-24112026-AIR', qty: 400 }] }, l);
    const T = (opened, store, onv) => new Function('voLines', 'vpRawCtx', 'vpLineRaw', 'esc', 'nf', 'vpForOrders', 'ptOpenDialog', 'localStorage', 'vprOn', 'setTimeout', fn + '\n;return { vpPartBox, vpPartPop };')(
      o => o.lines, () => ({}), (o, l) => ({ raw: 100 }), x => String(x), v => String(v), l => (l.forOrders || []).map(x => x.orderNo), c => opened.push(c),
      { getItem: k => store[k] || null, setItem: (k, v) => { store[k] = v; } }, () => !!onv, f => f());
    const ord = { id: 'o1', orderNo: 'VPO-261124-IB6', lines: [so(by('1'))] };
    const box = T([], {}).vpPartBox([ord]);
    ok('the box above the order sheet names the real order, not the VPO, with the full 400', /AMZ-24112026-AIR/.test(box) && !/VPO-261124-IB6/.test(box) && /full order <b>400 pcs<\/b>/.test(box), box);
    const opened = [], store = {}, P = T(opened, store);
    P.vpPartPop([ord]);
    ok('the printer is told with a pop-up: the full order is 400 pcs and 100 of fabric is here, make the colour in one go', opened.length === 1 && /AMZ-24112026-AIR/.test(opened[0].html) && /400 pcs/.test(opened[0].html) && /in one go/.test(opened[0].subtitle), JSON.stringify(opened));
    P.vpPartPop([ord]);
    ok('…once: opening the portal again does not pop it up again', opened.length === 1);
    const again = []; T(again, store).vpPartPop([ord]);
    ok('…not even after a reload (it is remembered on that computer)', again.length === 0);
    const seeing = []; T(seeing, {}, true).vpPartPop([ord]);
    ok('the office looking as the printer is not interrupted (it has the box)', seeing.length === 0);
    const none = []; T(none, {}).vpPartPop([{ id: 'o2', orderNo: 'VPO-2', lines: [by('4')] }]);
    ok('a line given in full: no pop-up', none.length === 0); }
  ok('a newly held line carries the gate for good', runningLines(held)[0].awaitRfd === true && runningLines(held)[0].rfdGate === true);
  {
    const vp = read('vendors/portal/vendor-portal.js');
    const note = new Function(vp.slice(vp.indexOf('function vpTotalNote'), vp.indexOf('function vpOrderLabel')) + '\n;return vpFabricPendingNote;')();
    ok('a line waiting on its RFD challan: the inline note, not a popup', /fabric not received yet for this/.test(note({ awaitRfd: true })));
    ok('a line with its fabric already in: no note', note({}) === '' && note(null) === '');
    ok('the note is wired into both portal layouts (sheet cells, the orders card)', (vp.match(/vpFabricPendingNote\(l\)/g) || []).length === 2);
  }
}

function afterPortal() {
console.log('A cloth line standing for several sizes, only one sent (4 Dec, Vishesh: RPC9 20x20 held challan, printer saw nothing)');
{
  /* the portal's own what-was-given lookup (vpRawCtx / vpLineRaw), not a fake: a merged line keeps its sizes in flowPart joined by "+" */
  const vp = read('vendors/portal/vendor-portal.js'), fn = vp.slice(vp.indexOf('function vpRawCtx'), vp.indexOf('/* WHAT THE PRINTER SAYS IT SENT'));
  const key = s => 'AMZ-1__RPC9-' + s, sizes = ['1616', '1818', '2020', '2424'];
  const voParts = l => (Array.isArray(l.parts) ? l.parts : String(l.flowPart || '').split('+').filter(Boolean));
  const raw = new Function('voLines', 'voParts', 'rfdReqsOf', 'obUC', 'FLOW_RUF', fn + '\n;return { vpRawCtx, vpLineRaw };')(
    o => o.lines, voParts, () => [], s => String(s).toUpperCase(), '~ruffle');
  const order = flowProg => ({ id: 'o', vendorCode: 'P1', orderType: 'running', flowProg,
    lines: [{ lineId: 'a', sku: 'RBP-CANVAS-9', meters: 419, rfdGate: true, flowPart: sizes.map(s => key(s) + '|body').join('+') }] });
  const sent = which => order({ items: { [key(which)]: { given: 194.6, back: 0 } } });
  ['1616', '2020', '2424'].forEach(s => {
    const o = sent(s), r = raw.vpLineRaw(o, o.lines[0], raw.vpRawCtx(o));
    ok(`only the ${s} size sent: the line counts the ${s} metres given, whichever size comes first in the line`, r.raw === 194.6, JSON.stringify(r));
  });
  const o2 = order({ items: { [key('1616')]: { given: 42.92 }, [key('2020')]: { given: 194.6 } } });
  ok('two sizes sent: both are added up', raw.vpLineRaw(o2, o2.lines[0], raw.vpRawCtx(o2)).raw === 237.52);
}

console.log('Releasing the hold');
{
  const A = load({ ls: { printerHold: '1' } });
  A.VO().rows = [{ id: 'a', orderNo: 'VPO-A', vendorCode: 'P1', lines: [{ lineId: '1', flowPart: K1 + '|body', awaitRfd: true }, { lineId: '2', flowPart: K2 + '|body', awaitRfd: true }] }];
  const patch = {}, n = A.flowVoRelease([K1], patch);
  ok('challaned line: awaitRfd=null written at its own path', patch['pt_vendorOrders/P1/a/lines/0/awaitRfd'] === null && 'pt_vendorOrders/P1/a/lines/0/awaitRfd' in patch);
  ok('line without a challan: nothing written', !('pt_vendorOrders/P1/a/lines/1/awaitRfd' in patch) && Object.keys(patch).length === 1 && n === 1);
  ok('the order itself is never rewritten', !Object.keys(patch).some(k => k === 'pt_vendorOrders/P1/a'));
  ok('VO.rows shows the line open now, the other still held', !A.VO().rows[0].lines[0].awaitRfd && A.VO().rows[0].lines[1].awaitRfd === true);
  const merged = load({ ch: { [K1]: { no: 'R1' } } }); merged.VO().rows = [{ id: 'm', vendorCode: 'P1', lines: [{ flowPart: [K1 + '|body', K2 + '|body'].join('+'), awaitRfd: true }] }];
  const p2 = {}; merged.flowVoRelease([], p2);
  ok('a merged line is released as soon as ANY of its parts has a challan (the portal then shows what was given)', p2['pt_vendorOrders/P1/m/lines/0/awaitRfd'] === null && Object.keys(p2).length === 1, JSON.stringify(p2));
  const none = load({}); none.VO().rows = [{ id: 'm', vendorCode: 'P1', lines: [{ flowPart: [K1 + '|body', K2 + '|body'].join('+'), awaitRfd: true }] }];
  const p3 = {}; none.flowVoRelease([], p3);
  ok('...but a merged line with no challan on any part stays held', Object.keys(p3).length === 0 && none.VO().rows[0].lines[0].awaitRfd === true);
  const ruf = load({ ch: {} }); ruf.VO().rows = [{ id: 'r', vendorCode: 'P1', lines: [{ flowPart: K1 + '|ruffle', awaitRfd: true }] }];
  const p4 = {}; ruf.flowVoRelease([K1 + '~ruffle'], p4);
  ok('a ruffle part is released by the ruffle challan (its own key)', p4['pt_vendorOrders/P1/r/lines/0/awaitRfd'] === null);
}

console.log('Access right');
{
  const design = read('core/access-design.js');
  ok('access list has flprn in Production flow', /name: 'Production flow'[^\n]*\['flprn', 'Approve a change of printer on an RFD challan'\]/.test(design));
  ok('flprn is a factory right (host, sign-in, setup, friendly names)', /'flprn'/.test(read('core/access-host.js')) && /'flprn'/.test(read('core/auth.js')) && /'flprn'/.test(read('core/setup.js')) && /flprn:/.test(read('core/friendly.js')));
  ok('the switch is read from config/flags.printerHold at sign-in', /d\.printerHold === false/.test(read('core/auth.js')) && /flowHoldSaveFlag\(true\)/.test(read('core/auth.js')));
}

console.log('Bell: My work today');
{
  const FR_SRC = read('core/friendly.js');
  const cut = FR_SRC.slice(FR_SRC.indexOf('function frPrnWaiting'), FR_SRC.indexOf('/** Every card'));
  const cards = FR_SRC.slice(FR_SRC.indexOf('function frCards'), FR_SRC.indexOf('/** What the page needs'));
  const mk = (may, dem, flowDem) => new Function('flowPrnMay', 'FR', 'FLOW', 'flowPrnWaiting', 'frMay', 'frTry', 'frNum', 'frQ', 'frWhen', 'showTab', 'GD', 'flowPrnApprove', 'flowEnsureData', 'ME',
    cut + '\n' + cards + '\n;return frCards;')(may === null ? undefined : () => may, { dem, fg: [] }, { dem: flowDem || null }, undefined, () => false, (f, d) => { try { return f(); } catch (e) { return d; } }, v => Number(v) || 0, s => s, () => {}, () => {}, {}, async () => '', async () => {}, { admin: false, tabs: [] });
  const dem = { K1: { printerMove: { status: 'waiting', orderNo: 'AMZ-1', sku: 'S1', from: { name: 'Sanganer' }, to: { name: 'Choudhary' }, pcs: 40, by: 'a@x' } }, K2: { printerMove: { status: 'done' } }, K3: {} };
  const C = mk(true, dem)();
  ok('approver: one item per waiting request', C.length === 1 && C[0].title === 'Printer change · AMZ-1 · S1: Sanganer → Choudhary · 40 pcs', JSON.stringify(C.map(c => c.title)));
  ok('the item has Approve and Open', C[0].act.label === 'Approve' && typeof C[0].act.run === 'function' && typeof C[0].open === 'function');
  ok('non-approver: no item', mk(false, dem)().length === 0);
  ok('no flowPrnMay at all: no item', mk(null, dem)().length === 0);
  const frLoad = FR_SRC.slice(FR_SRC.indexOf('async function frLoad'), FR_SRC.indexOf('/* ---------- approving'));
  ok('non-approvers cause no extra read; approvers read pt_flowDemand once, only when the flow is not loaded',
    /flowPrnMay\(\) && !FLOW\.dem && \(force \|\| !FR\.dem\)\) jobs\.push\(\(\) => ptGet\('pt_flowDemand'\)/.test(frLoad));
}
console.log('Greige Desk pill');
{
  const gd = read('flow/greige-desk.js'), fn = gd.slice(gd.indexOf('function gdPrnWaitingPill'), gd.indexOf('function invDetail'));
  const pill = (w) => new Function('flowPrnWaiting', fn + '\n;return gdPrnWaitingPill;')(w);
  ok('pill shows the count beside Send to printer', /3 waiting approval/.test(pill(() => [1, 2, 3])('Cotton')));
  ok('no pill when none wait, or when the list is not there', pill(() => [])('Cotton') === '' && pill(undefined)('Cotton') === '');
  ok('the pill sits right after the Send to printer button', /Send to printer<\/button>'\s*\+ \(typeof gdPrnWaitingPill === 'function' \? gdPrnWaitingPill\(r\.fabric\)/.test(gd));
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
}
portalTests().then(gateTests).then(afterPortal);
