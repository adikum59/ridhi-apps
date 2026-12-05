/* PRINTER LEDGER (Ravi, 3 Dec): what stands with each printer, kept as moves, balances worked out on read.
 *   - on hand / reserved / available per printer, fabric, size and unit; a voided move counts for nothing
 *   - a received challan copy = dispatched; a cancelled one = released; nothing is written to show it
 *   - saving checks and writes in one compare-and-set: same id twice = one move, 'changed' once = re-check and retry, three times = Refresh
 *   - the rules: whole pieces, metres to 2 places, reasons, voids refused where cloth rests on the entry
 * Loads the real file with small fakes. Made-up printers and fabrics only.
 *   node tests/printer-ledger-test.js
 *   PL_FILE=<broken printer-ledger-core.js> node tests/printer-ledger-test.js   (must FAIL: the teeth run)
 *   GD_FILE=<greige-desk.js without parseSize/sizeKey/lineSize/master> node tests/printer-ledger-test.js   (must FAIL) */
const fs = require('fs'), vm = require('vm'), path = require('path');
const FILE = process.env.PL_FILE ? path.resolve(process.env.PL_FILE) : path.join(__dirname, '..', 'src', 'app', 'inventory', 'printer-ledger-core.js');
const GD_FILE = process.env.GD_FILE ? path.resolve(process.env.GD_FILE) : path.join(__dirname, '..', 'src', 'app', 'flow', 'greige-desk.js');
let pass = 0, fail = 0;
const ok = (name, cond, info) => { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (info ? ' -- ' + info : '')); } };
const throwsLike = async (fn, re) => { try { await fn(); return false; } catch (e) { return re.test(e.message); } };

/* ---- the fakes: an in-memory Firebase with the same compare-and-set answers as ptCas ---- */
function makeWorld() {
  const db = {}, log = { cas: 0, warn: [] };
  const walk = (p, make) => p.split('/').reduce((node, k) => (node == null ? null : (node[k] == null && make ? (node[k] = {}) : node[k])), db);
  const get = p => { const v = walk(p, false); return v === undefined ? null : JSON.parse(JSON.stringify(v)); };
  const put = (p, v) => { const ks = p.split('/'), last = ks.pop(), parent = ks.length ? walk(ks.join('/'), true) : db; parent[last] = JSON.parse(JSON.stringify(v)); };
  const world = { db, log, get, put, failRead: false, interfere: null, alwaysChanged: false, store: {} };
  const ctx = { localStorage: { getItem: k => (k in world.store ? world.store[k] : null), setItem: (k, v) => { world.store[k] = String(v); }, removeItem: k => { delete world.store[k]; } },
    console: { warn: (...a) => log.warn.push(a.join(' ')), log() {} }, ME: { email: 'store@test', admin: true },
    dToday: () => '2026-12-03', flowFabKey: s => String(s || '').trim().toUpperCase(),
    GD: { parseSize: t => { const m = String(t).match(/\d+(?:\.\d+)?/g); return m && m.length === 2 ? [parseFloat(m[0]), parseFloat(m[1])] : null; },
      sizeKey: s => s.w + '×' + s.l },
    ptGet: async p => { if (world.failRead) throw new Error('permission denied'); return get(p); },
    ptCas: async (p, expect, next) => {
      log.cas++;
      if (world.interfere) { const f = world.interfere; world.interfere = null; f(); return 'changed'; }
      if (world.alwaysChanged) return 'changed';
      if (JSON.stringify(get(p)) !== JSON.stringify(expect == null ? null : expect)) return 'changed';
      put(p, next); return '';
    } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(FILE, 'utf8') + '\n;globalThis.__PL = { plSizeKey, plMove, plLive, plOnHand, plReserved, plAvailable, plDispatched, plReleased, plFreeFor, plShortfall, plSave, plSaveEntry, plNextNo, plVoid, plLoad, plOpeningId, plAllocId, plReleaseId, plBucketKey, plFlagOn, plFlagSave, plSizeLabel, plAverageOf, plChallanStands };', ctx);
  return Object.assign(world, { PL: ctx.__PL });
}

const P1 = { code: 'P1', name: 'Bagru Prints' };
const FAB = 'Sheeting 62"', SZ = '60×90', BUCKET = 'P1|SHEETING 62|60×90|pcs';   // a bucket is compared without the inch mark
const mv = (PL, type, f) => PL.plMove(type, Object.assign({ vendor: P1, fabric: FAB, sizeKey: SZ, unit: 'pcs', date: '2026-12-03' }, f));
const receipt = (PL, qty, id) => mv(PL, 'receipt', { id: id || 'R' + qty, qty });
const alloc = (PL, qty, challan) => mv(PL, 'allocate', { id: PL.plAllocId(challan, 'L1'), qty, ref: { challan, lineKey: 'L1' } });
const save = (w, add, v) => w.PL.plSave('P1', () => ({ add: add || [], void: v || [] }));
const stamp = m => Object.assign({ at: 'x', by: 'y' }, m);

(async () => {
  console.log('== sizes ==');
  { const { PL } = makeWorld();
    ok('60*90 and "60 x 90" are the cutting desk\'s 60×90', PL.plSizeKey('60*90') === '60×90' && PL.plSizeKey('60 x 90') === '60×90');
    ok('shown as our articles write it: 60×90 -> 60x90, 90R -> 90 Round, running cloth stays empty', PL.plSizeLabel('60×90') === '60x90' && PL.plSizeLabel('90R') === '90 Round' && PL.plSizeLabel('16×90') === '16x90' && PL.plSizeLabel('') === '' && PL.plSizeLabel(null) === '');
    ok('a label always reads back to its own key (the master text and the ledger key are one size)', ['60×90', '72R', '110R', '15R', '54×54'].every(k => PL.plSizeKey(PL.plSizeLabel(k)) === k));
    ok('a round size 60-R / 60 R / 60R is 60R', ['60-R', '60 R', '60R', '60-r'].every(t => PL.plSizeKey(t) === '60R'));
    ok('the Send window writes "90 Round", which is the ledger 90R, so a round line finds the pieces the store counted', PL.plSizeKey('90 Round') === '90R' && PL.plSizeKey('90 round') === '90R' && PL.plSizeKey('90-Round') === '90R');
    { const book = { moves: [stamp(mv(PL, 'receipt', { id: 'N1', qty: 10 }))], copies: {}, sizes: {} };
      ok('a plan that writes Sheeting 62, or sheeting  62, finds cloth the ledger holds as Sheeting 62"', ['Sheeting 62', 'sheeting  62', ' SHEETING 62" '].every(f => PL.plFreeFor(book, 'P1', f, '60*90').pcs === 10));
      ok('Round 90 and 90 Round are one size', PL.plSizeKey('Round 90') === '90R' && PL.plSizeKey('round-90') === '90R'); }
    ok('blank is blank (running metres)', PL.plSizeKey('') === '' && PL.plSizeKey(null) === '');
    ok('90x60 and 60×90 are one size (shorter side first, as the cutting desk treats them)', PL.plSizeKey('90x60') === '60×90' && PL.plSizeKey('60×90') === '60×90' && PL.plSizeKey('60.5*90') === '60.5×90' && PL.plSizeKey('90 * 60.5') === '60.5×90');
    ok('a round size keeps its own key whatever the order of digits', PL.plSizeKey('90-R') === '90R' && PL.plSizeKey('7.5 R') === '7.5R'); }
  { const { PL } = makeWorld();
    const book = { moves: [], copies: {}, sizes: { '60_5×90': { metresPerPc: 0.5 } } };
    ok('the Average is found under the key the import saves it by (no dot in a Firebase key): 60.5×90 -> 60_5×90', PL.plAverageOf(book.sizes, '60.5×90') === 0.5 && PL.plFreeFor(book, 'P1', FAB, '90*60.5').avg === 0.5);
    ok('a size with no Average answers 0, and a missing list does too', PL.plAverageOf(book.sizes, '60×90') === 0 && PL.plAverageOf(undefined, '60×90') === 0); }

  console.log('\n== balances ==');
  { const { PL } = makeWorld();
    const R = stamp(receipt(PL, 100)), A = stamp(alloc(PL, 30, 'RFD-1'));
    ok('100 received: on hand 100, reserved 0, available 100', PL.plOnHand([R], BUCKET) === 100 && PL.plReserved([R], BUCKET) === 0 && PL.plAvailable([R], BUCKET) === 100);
    ok('30 set aside: on hand 100, reserved 30, available 70', PL.plOnHand([R, A], BUCKET) === 100 && PL.plReserved([R, A], BUCKET) === 30 && PL.plAvailable([R, A], BUCKET) === 70);
    ok('nothing at all: zeros, not null', PL.plOnHand([], BUCKET) === 0 && PL.plAvailable([], BUCKET) === 0);
    const copyGone = { 'RFD-1': { kind: 'held', no: 'RFD-1', received: { at: 'x' } } };
    ok('the printer\'s copy of the challan is received: dispatched, on hand 70, nothing reserved, available 70',
      PL.plDispatched([A], copyGone).length === 1 && PL.plOnHand([R, A], BUCKET, copyGone) === 70 && PL.plReserved([R, A], BUCKET, copyGone) === 0 && PL.plAvailable([R, A], BUCKET, copyGone) === 70);
    const copyCancelled = { 'RFD-1': { kind: 'held', no: 'RFD-1', cancelled: true } };
    ok('a cancelled challan: released, on hand 100, nothing reserved, available 100',
      PL.plReleased([A], [], copyCancelled).length === 1 && PL.plOnHand([R, A], BUCKET, copyCancelled) === 100 && PL.plReserved([R, A], BUCKET, copyCancelled) === 0 && PL.plAvailable([R, A], BUCKET, copyCancelled) === 100);
    ok('a challan that has gone is never counted released, even if a release was written',
      PL.plReleased([A], [stamp(mv(PL, 'release', { id: 'RL-x', qty: 30, ref: { allocId: A.id } }))], copyGone).length === 0);
    const L = stamp(mv(PL, 'release', { id: PL.plReleaseId(A.id), qty: 30, ref: { allocId: A.id } }));
    ok('released by hand: reserved 0, available 100', PL.plReserved([R, A, L], BUCKET) === 0 && PL.plAvailable([R, A, L], BUCKET) === 100);
    const voided = Object.assign({}, A, { void: { at: 'x', by: 'y', why: 'wrong line' } });
    ok('a voided allocation counts for nothing; plLive drops it', PL.plLive([R, voided]).length === 1 && PL.plReserved([R, voided], BUCKET) === 0);
    const adj = stamp(mv(PL, 'adjustment', { id: 'A1', qty: -4, reason: 'count' })), back = stamp(mv(PL, 'return_to_store', { id: 'RT1', qty: 6, reason: 'not needed' })), out = stamp(mv(PL, 'dispatch', { id: 'D1', qty: 10 }));
    ok('on hand = receipts + signed adjustments - hand dispatches - returns (100 - 4 - 6 - 10 = 80)', PL.plOnHand([R, adj, back, out], BUCKET) === 80);
    ok('another printer / size / unit is another bucket', PL.plOnHand([R], 'P2|SHEETING 62|60×90|pcs') === 0 && PL.plOnHand([R], 'P1|SHEETING 62||m') === 0);
    const m1 = stamp(mv(PL, 'receipt', { id: 'M1', unit: 'm', sizeKey: '', qty: 10.1 })), m2 = stamp(mv(PL, 'receipt', { id: 'M2', unit: 'm', sizeKey: '', qty: 20.2 }));
    ok('metres do not drift: 10.1 + 20.2 = 30.3', PL.plOnHand([m1, m2], 'P1|SHEETING 62||m') === 30.3); }

  console.log('\n== free pieces for a size (pieces plus metres only with an Average) ==');
  { const { PL } = makeWorld();
    const pcs = stamp(receipt(PL, 10)), metres = stamp(mv(PL, 'receipt', { id: 'M', unit: 'm', sizeKey: '', qty: 20 }));
    const withAvg = { moves: [pcs, metres], copies: {}, sizes: { [SZ]: { metresPerPc: 2.5 } } }, noAvg = { moves: [pcs, metres], copies: {}, sizes: {} };
    ok('10 pieces + 20 m / 2.5 = 18 pieces', PL.plFreeFor(withAvg, 'P1', FAB, '60*90').total === 18);
    const none = PL.plFreeFor(noAvg, 'P1', FAB, '60*90');
    ok('no Average: only the 10 pieces count; the 20 m stay metres', none.total === 10 && none.metres === 20 && none.avg === 0);
    ok('metres short of one piece add nothing (2.4 m at 2.5)', PL.plFreeFor({ moves: [stamp(mv(PL, 'receipt', { id: 'M3', unit: 'm', sizeKey: '', qty: 2.4 }))], copies: {}, sizes: { [SZ]: { metresPerPc: 2.5 } } }, 'P1', FAB, SZ).total === 0);
    ok('shortfall: need 25 with 18 free is 7; need 5 is 0', PL.plShortfall(PL.plFreeFor(withAvg, 'P1', FAB, SZ), 25) === 7 && PL.plShortfall(PL.plFreeFor(withAvg, 'P1', FAB, SZ), 5) === 0); }

  console.log('\n== validation ==');
  { const w = makeWorld(), { PL } = w;
    ok('a receipt of 0 is refused', await throwsLike(() => save(w, [receipt(PL, 0)]), /more than zero/));
    ok('a negative receipt is refused', await throwsLike(() => save(w, [receipt(PL, -5)]), /more than zero/));
    ok('half a piece is refused', await throwsLike(() => save(w, [receipt(PL, 2.5)]), /whole/));
    ok('metres are rounded once to two places (3.456 -> 3.46)', mv(PL, 'receipt', { id: 'M', unit: 'm', qty: 3.456 }).qty === 3.46);
    ok('a return needs a reason', await throwsLike(() => save(w, [mv(PL, 'return_to_store', { id: 'X1', qty: 1 })]), /Say why/));
    ok('an adjustment needs a reason', await throwsLike(() => save(w, [mv(PL, 'adjustment', { id: 'X2', qty: 1 })]), /Say why/));
    ok('an adjustment of 0 is refused', await throwsLike(() => save(w, [mv(PL, 'adjustment', { id: 'X3', qty: 0, reason: 'r' })]), /more than zero/));
    ok('an unknown date is refused', await throwsLike(() => save(w, [mv(PL, 'receipt', { id: 'X4', qty: 1, date: '3/12/2026' })]), /not a day/));
    ok('nothing was written by any refused save', w.get('pt_printerLedger') === null);
    await save(w, [receipt(PL, 5)]);
    ok('moving more than is free is refused, and says how much is free', await throwsLike(() => save(w, [alloc(PL, 6, 'RFD-9')]), /Only 5 pcs free/));
    ok('the last piece can be set aside: 5 of 5', await save(w, [alloc(PL, 5, 'RFD-9')]) === 1);
    ok('one more piece is refused: 0 free', await throwsLike(() => save(w, [mv(PL, 'dispatch', { id: 'D', qty: 1 })]), /Only 0 pcs free/));
    ok('a negative adjustment below what is set aside is refused', await throwsLike(() => save(w, [mv(PL, 'adjustment', { id: 'X5', qty: -1, reason: 'count' })]), /less on hand than is set aside/));
    ok('a positive adjustment is fine', await save(w, [mv(PL, 'adjustment', { id: 'X6', qty: 3, reason: 'found 3' })]) === 1);
    ok('a void without a reason is refused', await throwsLike(() => save(w, [], [{ id: 'R5', why: '  ' }]), /why/));
    ok('voiding an entry that is not there is refused, naming it', await throwsLike(() => save(w, [], [{ id: 'NOPE', why: 'x' }]), /NOPE/)); }

  console.log('\n== voids ==');
  { const w = makeWorld(), { PL } = w;
    await save(w, [receipt(PL, 50, 'R-A'), receipt(PL, 20, 'R-B')]);
    await save(w, [alloc(PL, 10, 'RFD-1')]);
    ok('a receipt cannot be voided while a live allocation sits on its bucket', await throwsLike(() => save(w, [], [{ id: 'R-A', why: 'typo' }]), /cannot be voided while challans/));
    await save(w, [], [{ id: PL.plAllocId('RFD-1', 'L1'), why: 'wrong line' }]);
    ok('an allocation not yet dispatched can be voided; the record stays with its reason', (w.get('pt_printerLedger/byPrinter/P1/moves/' + PL.plAllocId('RFD-1', 'L1')).void || {}).why === 'wrong line');
    ok('then the receipt can be voided too', (await save(w, [], [{ id: 'R-A', why: 'typo' }])) === 0 && !!w.get('pt_printerLedger/byPrinter/P1/moves/R-A').void);
    ok('voiding the same entry again changes nothing', (await save(w, [], [{ id: 'R-A', why: 'typo' }])) === 0);
    ok('no move was ever deleted (3 stored)', Object.keys(w.get('pt_printerLedger/byPrinter/P1/moves')).length === 3);
    ok('voiding a receipt that has gone out below zero is refused', await throwsLike(() => save(w, [mv(PL, 'dispatch', { id: 'D1', qty: 20 })]).then(() => save(w, [], [{ id: 'R-B', why: 'typo' }])), /cannot be voided while|less than nothing/)); }
  { const w = makeWorld(), { PL } = w;
    await save(w, [receipt(PL, 50, 'R-A'), alloc(PL, 10, 'RFD-2')]);
    w.put('pt_vendorChallans/P1/RFD-2', { kind: 'held', no: 'RFD-2', received: { at: 'x' } });
    ok('an allocation whose cloth has gone cannot be voided: release is refused too', await throwsLike(() => save(w, [], [{ id: PL.plAllocId('RFD-2', 'L1'), why: 'oops' }]), /already gone/)
      && await throwsLike(() => save(w, [mv(PL, 'release', { id: 'RL-1', qty: 10, ref: { allocId: PL.plAllocId('RFD-2', 'L1') } })]), /already gone/)); }
  { const w = makeWorld(), { PL } = w;
    await save(w, [receipt(PL, 50, 'R-A'), alloc(PL, 10, 'RFD-3')]);
    ok('a release undoes a set-aside; its id is stable and a second release adds nothing',
      await save(w, [mv(PL, 'release', { id: PL.plReleaseId(PL.plAllocId('RFD-3', 'L1')), qty: 10, ref: { allocId: PL.plAllocId('RFD-3', 'L1') } })]) === 1
      && await save(w, [mv(PL, 'release', { id: PL.plReleaseId(PL.plAllocId('RFD-3', 'L1')), qty: 10, ref: { allocId: PL.plAllocId('RFD-3', 'L1') } })]) === 0); }

  console.log('== a challan that still stands keeps its fabric set aside (the same fabric is never promised twice) ==');
  { const w = makeWorld(), { PL } = w, A = PL.plAllocId('RFD-4', 'L1'), rel = () => mv(PL, 'release', { id: PL.plReleaseId(A), qty: 10, ref: { allocId: A } });
    await save(w, [receipt(PL, 50, 'R-A'), alloc(PL, 10, 'RFD-4')]);
    w.put('pt_vendorChallans/P1/RFD-4', { kind: 'held', no: 'RFD-4' });
    ok('its challan stands: release is refused, naming the challan and the printer, and says cancel it first',
      await throwsLike(() => save(w, [rel()]), /Challan RFD-4 still tells Bagru Prints to use this fabric — cancel the challan first/));
    ok('…and so is a void of the set-aside line', await throwsLike(() => save(w, [], [{ id: A, why: 'wrong line' }]), /Challan RFD-4 still tells Bagru Prints.*cancel the challan first/));
    ok('…nothing was written by either refusal', !w.get('pt_printerLedger/byPrinter/P1/moves/' + PL.plReleaseId(A)) && !w.get('pt_printerLedger/byPrinter/P1/moves/' + A).void);
    w.put('pt_vendorChallans/P1/RFD-4', { kind: 'held', no: 'RFD-4', cancelled: { at: 'x', why: 'wrong printer' } });
    const book = await PL.plLoad('P1');
    ok('once the challan is cancelled the fabric is free by itself: 50 available with nothing to undo', PL.plAvailable(book.moves, BUCKET, book.copies) === 50);
    ok('…and a release by hand is no longer refused', await save(w, [rel()]) === 1); }
  { const w = makeWorld(), { PL } = w, A = PL.plAllocId('RFD-5', 'L1');
    await save(w, [receipt(PL, 50, 'R-A'), alloc(PL, 10, 'RFD-5')]);
    ok('a challan that failed to save has no printer copy: its set-aside line can be released (Send to printers undoes it this way)',
      await save(w, [mv(PL, 'release', { id: PL.plReleaseId(A), qty: 10, ref: { allocId: A } })]) === 1);
    const w2 = makeWorld(); await save(w2, [receipt(w2.PL, 50, 'R-A'), alloc(w2.PL, 10, 'RFD-6')]);
    ok('…or voided', await save(w2, [], [{ id: w2.PL.plAllocId('RFD-6', 'L1'), why: 'challan not made' }]) === 0 && !!w2.get('pt_printerLedger/byPrinter/P1/moves/' + w2.PL.plAllocId('RFD-6', 'L1')).void); }
  { const { PL } = makeWorld(), R = stamp(receipt(PL, 100)), A = stamp(alloc(PL, 30, 'RFD-7'));
    const both = { 'RFD-7': { kind: 'held', no: 'RFD-7', received: { at: 'x' }, cancelled: { at: 'y', why: 'wrong' } } };
    ok('a copy both received and cancelled is a conflict: neither gone nor freed -- still set aside (on hand 100, available 70), never quietly released (4 Dec review)',
      PL.plDispatched([A], both).length === 0 && PL.plReleased([A], [], both).length === 0 && PL.plOnHand([R, A], BUCKET, both) === 100 && PL.plAvailable([R, A], BUCKET, both) === 70);
    ok('a copy only received is still dispatched (the cloth has gone)', PL.plDispatched([A], { 'RFD-7': { kind: 'held', received: { at: 'x' } } }).length === 1); }

  console.log('== the page switches: one rule for every screen ==');
  { const w = makeWorld(), { PL } = w;
    ok('no answer kept: off', PL.plFlagOn('printerLedgerX') === false);
    PL.plFlagSave('printerLedgerX', true);
    ok('the answer kept for the next page load: on, under <name>Last', PL.plFlagOn('printerLedgerX') === true && w.store.printerLedgerXLast === '1');
    w.store.printerLedgerX = '0';
    ok('the device own 0 beats the kept answer', PL.plFlagOn('printerLedgerX') === false);
    w.store.printerLedgerX = '1'; PL.plFlagSave('printerLedgerX', false);
    ok('the device own 1 beats a kept off; saving off removes the kept answer', PL.plFlagOn('printerLedgerX') === true && !('printerLedgerXLast' in w.store));
    delete w.store.printerLedgerX;
    ok('with no own answer and a kept off: off', PL.plFlagOn('printerLedgerX') === false);
    ok('another switch is untouched', PL.plFlagOn('printerLedgerY') === false); }

  console.log('\n== saving: one step, repeated saves, a busy moment ==');
  { const w = makeWorld(), { PL } = w;
    ok('a new receipt is saved with who and when', await save(w, [receipt(PL, 7, 'R7')]) === 1 && w.get('pt_printerLedger/byPrinter/P1/moves/R7').by === 'store@test' && !!w.get('pt_printerLedger/byPrinter/P1/moves/R7').at);
    const casBefore = w.log.cas;
    ok('the same id again (double click): nothing new, no write', await save(w, [receipt(PL, 7, 'R7')]) === 0 && w.log.cas === casBefore && Object.keys(w.get('pt_printerLedger/byPrinter/P1/moves')).length === 1);
    ok('the opening id has no characters Firebase refuses', !/[.#$\[\]\/]/.test(PL.plOpeningId('P.1', 'SHEETING 62"', '60×90', 'pcs'))); }
  { const w = makeWorld(), { PL } = w;
    let builds = 0;
    w.interfere = () => w.put('pt_printerLedger/byPrinter/P1', { moves: { SNEAK: stamp(receipt(PL, 3, 'SNEAK')) } });   // another station saves first
    const added = await PL.plSave('P1', moves => { builds++; return { add: [receipt(PL, 5, 'R1'), alloc(PL, 3, 'RFD-5')] }; });
    ok('"changed" once: read again, checked again, saved on the second try (built twice)', builds === 2 && added === 2);
    ok('the other station\'s move is still there beside ours', !!w.get('pt_printerLedger/byPrinter/P1/moves/SNEAK') && !!w.get('pt_printerLedger/byPrinter/P1/moves/R1'));
    const w2 = makeWorld();
    await w2.PL.plSave('P1', () => ({ add: [receipt(w2.PL, 5, 'R5')] }));
    w2.interfere = () => w2.put('pt_printerLedger/byPrinter/P1', { moves: { R5: stamp(receipt(w2.PL, 5, 'R5')), SNEAK: stamp(alloc(w2.PL, 3, 'RFD-7')) } });
    ok('the re-check sees the new state: 4 were free on the first look, only 2 after the other save, so the retry is refused',
      await throwsLike(() => w2.PL.plSave('P1', () => ({ add: [alloc(w2.PL, 4, 'RFD-6')] })), /Only 2 pcs free/));
    const w3 = makeWorld(); w3.alwaysChanged = true;
    ok('busy three times: stops, says press Refresh, writes nothing', await throwsLike(() => save(w3, [receipt(w3.PL, 1)]), /Refresh/) && w3.log.cas === 3 && w3.get('pt_printerLedger') === null); }
  { const w = makeWorld(), { PL } = w;
    ok('hand-entry numbers count up: PL-2026-0001, then 0002', await PL.plNextNo() === 'PL-2026-0001' && await PL.plNextNo() === 'PL-2026-0002');
    const w2 = makeWorld(); const seen = [];
    const added = await w2.PL.plSaveEntry('P1', (moves, copies, no) => {
      if (!seen.length) w2.interfere = () => w2.put('pt_printerLedger/byPrinter/P1', { moves: { SNEAK: stamp(receipt(w2.PL, 3, 'SNEAK')) } });   // another station saves after the number is taken
      seen.push(no); return { add: [mv(w2.PL, 'receipt', { id: no, no, qty: 2 })] }; });
    ok('the number is taken once and kept across the retry', added === 1 && seen.length === 2 && seen[0] === seen[1] && seen[0] === 'PL-2026-0001' && w2.get('pt_printerLedger/seq/2026') === 1);
    ok('a hand entry is stored under its own number', w2.get('pt_printerLedger/byPrinter/P1/moves/PL-2026-0001').no === 'PL-2026-0001'); }

  console.log('\n== reading ==');
  { const w = makeWorld(), { PL } = w;
    await save(w, [receipt(PL, 4, 'R4')]);
    w.put('pt_vendorChallans/P1/RFD-1', { kind: 'held', no: 'RFD-1' }); w.put('pt_vendorChallans/P1/DC-1', { kind: 'cloth', no: 'DC-1' });
    const book = await PL.plLoad('P1');
    ok('plLoad gives the moves and only the held challan copies', book.moves.length === 1 && Object.keys(book.copies).join() === 'RFD-1');
    ok('a good read is not marked failed', book.failed === false);
    w.failRead = true;
    const empty = await PL.plLoad('P1');
    ok('a failed read: no throw, an empty book, and the console says why', empty.moves.length === 0 && /could not read P1/.test(w.log.warn[0] || '') && /permission denied/.test(w.log.warn[0]));
    ok('a failed read is marked failed, so a screen can tell it from "nothing held"', empty.failed === true);
    ok('a failed read on a SAVE is loud', await throwsLike(() => save(w, [receipt(PL, 1, 'Z')]), /permission denied/)); }

  console.log('== the Greige Desk really hands these out (its code is sealed in one closure) ==');
  { const text = fs.readFileSync(GD_FILE, 'utf8'), end = text.lastIndexOf('return {'), exported = text.slice(end);
    ok('the desk\'s returned object has parseSize, sizeKey, lineSize and master',
      ['parseSize: ctsParseSize', 'sizeKey: ctsSizeKey', 'lineSize: ctsLineSize', 'master: mstOf', 'state: function () { return GD_STATE; }'].every(k => exported.includes(k)), 'missing from the final return block'); }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('  FAIL threw ' + (e.stack || e)); process.exit(1); });
