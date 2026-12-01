/* Vendor orders — the fixes from the 1 Dec 2026 test cycle (vendor-orders-fixes-2026-12-01.md), checked on the real functions cut out of src/.
 *   F17 a Cancelled order takes no more goods (checked before any write)      F18 a Cancelled order owes nothing
 *   F14 the over-the-challan message says what was really credited            F8  looking "as printer" is not being a printer
 *   F11 pieces are whole numbers                                              F12 one "Record what I am sending" at a time
 *   F19 re-planning a line keeps the due date the other lines already had
 *   node tests/vendor-orders-fixes-test.js */
const fs = require('fs'), path = require('path');
const APP = process.env.SRC_DIR || path.join(__dirname, '..', 'src', 'app');
const rd = f => fs.readFileSync(path.join(APP, f), 'utf8').replace(/\r\n/g, '\n');
let pass = 0, fail = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (d ? ' — ' + d : '')); } };
const cut = (src, head) => { const i = src.indexOf(head); if (i < 0) throw new Error(head + ' not found'); return src.slice(i, src.indexOf('\n}', i) + 2); };

const AD = rd('vendors/orders/accept-delivery.js'), VOS = rd('vendors/orders/vendor-orders.js'), VP = rd('vendors/portal/vendor-portal.js'), OC = rd('orders/order-console.js'), PO = rd('flow/flow-printorder.js');

console.log('F18 — a Cancelled order owes nothing');
{
  const voSummary = new Function('voLines', 'voQty', 'voDone', 'voDueOf', 'voStale', 'voProm', 'voLateBy', 'voSlip', cut(VOS, 'function voSummary(') + '\nreturn voSummary;')(
    o => o.lines, (o, l) => l.qty, l => l.done || 0, () => '2026-11-01', () => false, () => false, () => 5, () => 0);
  const lines = [{ qty: 10, done: 4 }, { qty: 5 }];
  const placed = voSummary({ status: 'Placed', lines }), dead = voSummary({ status: 'Cancelled', lines });
  ok('a Placed order still owes ordered − delivered (11) and its late lines count', placed.owed === 11 && placed.late === 2, JSON.stringify(placed));
  ok('a Cancelled order owes 0, has no late or unpromised lines, and still shows what was delivered (4)', dead.owed === 0 && dead.late === 0 && dead.unpromised === 0 && dead.done === 4, JSON.stringify(dead));
  ok('the Vendor Orders header adds each order\'s own owed', /w: a\.w \+ s\.owed/.test(AD) && /sum\(pcs\.o, pcs\.d, 'pcs', pcs\.w\)/.test(AD));
}

console.log('F17 — a Cancelled order takes no more goods');
{
  const stop = new Function(cut(AD, 'function vlCancelledStop(') + '\nreturn vlCancelledStop;')();
  ok('a live order: nothing to stop', stop([{ status: 'Placed', orderNo: 'VPO-1' }]) === '');
  const m = stop([{ status: 'Placed', orderNo: 'VPO-1' }, { status: 'Cancelled', orderNo: 'VPO-260912-A98' }]);
  ok('one cancelled order in a bulk accept stops all of it, naming the order', /VPO-260912-A98 is Cancelled/.test(m) && /Nothing was saved/.test(m) && /Didn't arrive/.test(m), m);
  const w = cut(AD, 'async function vlAcceptWrite(');
  ok('vlAcceptWrite checks every order before its first write', w.indexOf('vlCancelledStop(') > 0 && w.indexOf('vlCancelledStop(') < w.indexOf('ptPut('));
}

console.log('F14 — the message says what was credited');
{
  ok('over the challan: "credited for N of it", N = kept within the order − the challan', /is credited for \$\{nf\(Math\.max\(0, Math\.min\(q, roomOnOrder\) - claimed\)\)\} of it/.test(AD));
  ok('the order full: "is not credited for it (the order was full)"', /is not credited for it \(the order was full\)/.test(AD));
  ok('the old wording (credited for the whole typed amount) is gone', !/MORE than the \$\{nf\(claimed\)\} the printer recorded — \$\{r\.vendor\} is credited for it\./.test(AD));
  /* the figure itself, for the case in the report: challan 9, room 10, typed 25 → 1 */
  const credited = (q, room, claimed) => Math.max(0, Math.min(q, room) - claimed);
  ok('challan 9, room on the order 10, 25 typed → credited for 1', credited(25, 10, 9) === 1);
}

console.log('F8 — looking as a printer is not being one');
{
  const line = OC.split('\n').find(l => l.startsWith('const spIsVendor ='));
  const f = (ME, VP) => new Function('ME', 'VP', line + '\nreturn spIsVendor();')(ME, VP);
  ok('an office user looking at a printer\'s portal is not a vendor', f({ admin: false }, { code: 'VND001', viewAs: true }) === false);
  ok('a printer\'s own sign-in is a vendor', f({ admin: false }, { code: 'VND001', viewAs: false }) === true);
  ok('an admin is never a vendor', f({ admin: true }, { code: 'VND001' }) === false);
}

console.log('F11 — pieces are whole numbers');
{
  const frac = new Function(cut(VP, 'function vpFractionOfPiece(') + '\nreturn vpFractionOfPiece;')();
  ok('2.5, 0.5, 7.25 on a cut order are refused', frac({ orderType: 'cut' }, { 0: '2.5' }) === 2.5 && frac({ orderType: 'cut' }, { 1: 0.5 }) === 0.5 && frac({}, { 0: 3, 1: 7.25 }) === 7.25);
  ok('3, 12 and a rounding speck pass', frac({ orderType: 'cut' }, { 0: 3, 1: '12', 2: 3.0000001 }) === null);
  ok('running metres keep their decimals', frac({ orderType: 'running' }, { 0: 2.75 }) === null);
  const d = cut(VP, 'async function vpDeliverWith(');
  ok('vpDeliverWith refuses before anything is written', d.indexOf('vpFractionOfPiece(') > 0 && d.indexOf('vpFractionOfPiece(') < d.indexOf('lines.forEach') && /Pieces must be whole numbers/.test(d));
}

console.log('F12 — one save at a time');
{
  const blk = VP.slice(VP.indexOf('let VP_RECORDING = false;'), VP.indexOf('async function vpRecordAllRun('));
  let runs = 0, release;
  const api = new Function('vpRecordAllRun', blk + '\nreturn vpRecordAll;')(() => { runs++; return new Promise(r => { release = r; }); });
  const a = api(), b = api();
  ok('a second click while the first is saving does nothing', runs === 1);
  release(); a.then(() => { api(); ok('after the save ends the button works again', runs === 2); release && release(); finish(); });
}

function finish() {
  console.log('F19 — a re-plan keeps the due date a line already had');
  ok('flowVoSync keeps prev deliveryDate when the plan gives none', /if \(!x\.deliveryDate && pv\.deliveryDate\) x\.deliveryDate = pv\.deliveryDate;/.test(PO));
  const keep = (l, pv) => { const x = Object.assign({ lineId: pv.lineId || 'new' }, l); if (!x.deliveryDate && pv.deliveryDate) x.deliveryDate = pv.deliveryDate; return x; };
  ok('blank from the plan → the old 2026-11-05 stays; a new date from the plan wins', keep({ deliveryDate: '' }, { deliveryDate: '2026-11-05', lineId: 'a' }).deliveryDate === '2026-11-05'
    && keep({ deliveryDate: '2026-12-03' }, { deliveryDate: '2026-11-05' }).deliveryDate === '2026-12-03');
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
