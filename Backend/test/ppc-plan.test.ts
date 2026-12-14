import { test } from 'node:test';
import assert from 'node:assert/strict';
import { savePpcPlan, checkPpcInput, planPpcLine, ppcKey, NO_PPC_RIGHT } from '../src/erp/actions/ppc-plan.ts';
import { fakeTx } from './fake-tx.ts';

const NOW = Date.parse('2026-12-03T06:00:00Z'), ISO = new Date(NOW).toISOString();

/** A fake database inside one transaction: rt_get / rt_cas / next_no, with writes kept apart until commit. */
function fakeDb(start: Record<string, any>, o: { changedBy?: string; counter?: number } = {}) {
  const store: Record<string, any> = JSON.parse(JSON.stringify(start));
  let counter = o.counter ?? 0, commits = 0;
  const tx = async <T>(work: (sql: any) => Promise<T>, email: string) => {
    assert.equal(email, 'ppc@x.com');
    const pending: Record<string, any> = {};
    const read = (p: string) => (p in pending ? pending[p] : store[p] ?? null);
    const sql = { query: async (t: string, p: any[]) => {
      if (t.includes('pg_advisory_xact_lock')) return [{}];
      if (t.includes('rt_get')) return [{ v: JSON.parse(JSON.stringify(read(p[0]))) }];
      if (t.includes('rt_cas')) {
        if (o.changedBy === p[0]) return [{ r: 'changed' }];
        if (JSON.stringify(read(p[0])) !== p[1]) return [{ r: 'changed' }];
        pending[p[0]] = JSON.parse(p[2]); return [{ r: '' }];
      }
      if (t.includes('next_no')) return [{ n: ++counter }];
      throw new Error('unexpected ' + t);
    } };
    const out = await work(sql);           // a throw here = rollback: pending is dropped
    Object.assign(store, pending); commits++;
    return out;
  };
  return { tx, store, commits: () => commits };
}
const deps = (db: ReturnType<typeof fakeDb>, perms: any = { tabs: ['flppc'] }) => ({ tx: db.tx as any, perms: async () => perms, now: () => NOW });

const KEY = ppcKey('po-1', 'sku.a');
const plan = (over: object = {}) => ({
  orderNo: 'PO-1', sku: 'SKU.A', qty: 10, route: 'inhouse', emb: null, outVendor: '',
  printer: { code: 'P1', name: 'Printer One', why: '' }, rufflePrinter: null,
  fabric: { name: 'Cotton', perPc: 2.5, metres: 0, how: 'master data' },
  acc: [{ code: 'BTN', what: 'Button', qty: 4 }], extra: [{ what: 'Lace', qty: 1, unit: 'm' }],
  print: { need: true, as: 'fabric' }, dates: { cut: '2026-12-05', qc: '2026-12-09', ready: '2026-12-12' }, note: '', gaps: [], ...over,
});
const line = (over: object = {}) => ({
  key: KEY, orderNo: 'PO-1', sku: 'sku.a', qty: 10, plan: plan(), expectAt: null as string | null,
  cover: { fab: 3, unit: 'm' as const, extra: { 0: 0.5 } }, prints: { body: true }, masterFabric: { name: 'Cotton', perPc: 2.5 }, ...over,
});
const base = { requestId: 'req-12345678' };

test('the line key is made as the page makes it', () => {
  assert.equal(KEY, 'PO-1__SKU_A');
});

test('good input saves the plan in the page shape, a print order under the next number and the reservation', async () => {
  const db = fakeDb({});
  const out = await savePpcPlan('ppc@x.com', { ...base, lines: [line({ reserve: { BTN: 40 } })],
    printNew: [{ orderNo: 'PO-1', printer: { code: 'P1', name: 'Printer One' }, items: { [KEY]: { sku: 'SKU.A', unit: 'm', metres: 25 } } }] }, deps(db));
  assert.deepEqual([out.saved, out.printOrders, out.reserved], [[KEY], ['PRN-202612-001'], [KEY]]);
  const r = db.store['pt_ppc/' + KEY];
  assert.deepEqual(r.fabric, { name: 'Cotton', perPc: 2.5, metres: 25, how: 'master data', fromPrinted: 3, printedUnit: 'm' });
  assert.deepEqual(r.extra[0], { what: 'Lace', qty: 1, unit: 'm', fromPrinted: 0.5 });
  assert.deepEqual(r.printer, { code: 'P1', name: 'Printer One', why: '' });
  assert.deepEqual([r.firstAt, r.at, r.lotAt, r.by, r.ruffleNoPrint, r.rufflePrinter], [ISO, ISO, ISO, 'ppc@x.com', false, null]);
  assert.equal('gaps' in r, false);
  assert.equal('changes' in r, false);
  assert.deepEqual(db.store['pt_accReserve/' + KEY], { orderNo: 'PO-1', sku: 'SKU.A', items: { BTN: 40 }, at: ISO, by: 'ppc@x.com', auto: true });
  assert.equal(db.store['pt_flowPrintOrders/PRN-202612-001'].printer.code, 'P1');
});

test('a re-plan records what changed and clears a fabric-ready with no challan', async () => {
  const old = { ...plan(), fabric: { name: 'Silk', perPc: 2.5, metres: 25 }, at: '2026-12-01T00:00:00.000Z', firstAt: '2026-12-01T00:00:00.000Z', by: 'a@x.com' };
  const db = fakeDb({ ['pt_ppc/' + KEY]: old, [`pt_flowDemand/${KEY}/fabricReady`]: { at: 'x' } });
  await savePpcPlan('ppc@x.com', { ...base, lines: [line({ expectAt: old.at })] }, deps(db));
  const r = db.store['pt_ppc/' + KEY];
  assert.deepEqual(r.changes, [{ at: ISO, by: 'ppc@x.com', fabric: ['Silk', 'Cotton'] }]);
  assert.equal(r.firstAt, old.firstAt);
  assert.equal(db.store[`pt_flowDemand/${KEY}/fabricReady`], null);
});

test('a locked line keeps the old fabric, route and printer; the change list is worked out as the page does', () => {
  const old = { ...plan(), fabric: { name: 'Silk', perPc: 2.5, metres: 25 }, at: '2026-12-01T00:00:00.000Z', by: 'a@x.com' };
  const out = planPpcLine(line({ locked: true, expectAt: old.at }), old, 'ppc@x.com', ISO) as any;
  assert.deepEqual(out.rec.fabric, { name: 'Silk', perPc: 2.5, metres: 25 });
  assert.deepEqual(out.rec.changes, [{ at: ISO, by: 'ppc@x.com', fabric: ['Silk', 'Cotton'] }]);
});

test('bad input is refused in plain words, nothing saved', async () => {
  assert.match(checkPpcInput({ ...base, lines: [] }), /Tick at least one line/);
  assert.match(checkPpcInput({ ...base, lines: [line({ key: 'X__Y' })] }), /does not match/);
  assert.match(checkPpcInput({ ...base, voNeeded: true, lines: [line()] }), /Vendor Order/);
  assert.match((planPpcLine(line({ plan: plan({ printer: null }) }), null, 'x', ISO) as any).error, /Which printer\?/);
  assert.match((planPpcLine(line({ needDir: true }), null, 'x', ISO) as any).error, /Which way is it printed\?/);
  assert.match((planPpcLine(line({ plan: plan({ route: 'outsource' }) }), null, 'x', ISO) as any).error, /Who makes it\?/);
  assert.match((planPpcLine(line({ plan: plan({ fabric: { name: '', perPc: 1 } }) }), null, 'x', ISO) as any).error, /Which fabric\?/);
  assert.match((planPpcLine(line({ plan: plan({ dates: { ready: '' } }) }), null, 'x', ISO) as any).error, /When is it ready\?/);
  assert.match((planPpcLine(line({ plan: plan({ dates: { cut: '2026-12-10', qc: '2026-12-09', ready: '2026-12-12' } }) }), null, 'x', ISO) as any).error, /QC date 2026-12-09 is before the Cut date 2026-12-10/);
  assert.match((planPpcLine(line({ plan: plan({ fabric: { name: 'Cotton', perPc: -1 } }) }), null, 'x', ISO) as any).error, /Metres \/ piece cannot be below 0/);
  assert.match((planPpcLine(line({ plan: plan({ fabric: { name: 'Cotton', perPc: 400 } }) }), null, 'x', ISO) as any).error, /^Not raised/);
  assert.ok('rec' in planPpcLine(line({ bigOk: true, plan: plan({ fabric: { name: 'Cotton', perPc: 400 } }) }), null, 'x', ISO));
  const db = fakeDb({});
  await assert.rejects(savePpcPlan('ppc@x.com', { ...base, lines: [line({ plan: plan({ dates: {} }) })] }, deps(db)), /When is it ready\?/);
  assert.equal(db.commits(), 0);
});

test('a changed compare-and-set undoes everything: no plan, no print order, no reservation', async () => {
  const db = fakeDb({}, { changedBy: 'pt_accReserve/' + KEY });
  await assert.rejects(savePpcPlan('ppc@x.com', { ...base, lines: [line({ reserve: { BTN: 40 } })],
    printNew: [{ orderNo: 'PO-1', printer: { code: 'P1', name: 'Printer One' }, items: { [KEY]: { sku: 'SKU.A' } } }] }, deps(db)), /changed by someone else — nothing was saved/);
  assert.equal(db.commits(), 0);
  assert.deepEqual(db.store, {});
});

test('a plan somebody else saved since the page opened is not written over', async () => {
  const db = fakeDb({ ['pt_ppc/' + KEY]: { ...plan(), at: '2026-12-02T00:00:00.000Z', by: 'b@x.com' } });
  await assert.rejects(savePpcPlan('ppc@x.com', { ...base, lines: [line({ expectAt: null })] }, deps(db)), /changed by someone else/);
  assert.equal(db.commits(), 0);
});

test('the same work sent twice does not double: no second print order, no second change', async () => {
  const db = fakeDb({});
  const x = { ...base, lines: [line({ reserve: { BTN: 40 } })], printNew: [{ orderNo: 'PO-1', printer: { code: 'P1', name: 'Printer One' }, items: { [KEY]: { sku: 'SKU.A' } } }] };
  await savePpcPlan('ppc@x.com', x, deps(db));
  const before = JSON.stringify(db.store);
  const again = await savePpcPlan('ppc@x.com', x, deps(db));
  assert.deepEqual([again.saved, again.same, again.printOrders, again.reserved], [[], [KEY], [], []]);
  assert.equal(JSON.stringify(db.store), before);
  assert.equal(db.store['pt_flowPrintOrders/PRN-202612-002'], undefined);
});

test('a print order number that already exists is skipped, never written over', async () => {
  const db = fakeDb({ 'pt_flowPrintOrders/PRN-202612-001': { no: 'PRN-202612-001', old: true } });
  const out = await savePpcPlan('ppc@x.com', { ...base, lines: [line()], printNew: [{ orderNo: 'PO-1', printer: { code: 'P1', name: 'P' }, items: { [KEY]: { sku: 'SKU.A' } } }] }, deps(db));
  assert.deepEqual(out.printOrders, ['PRN-202612-002']);
  assert.deepEqual(db.store['pt_flowPrintOrders/PRN-202612-001'], { no: 'PRN-202612-001', old: true });
});

test('the same request twice with no memory writes once (print order for items that are not lines of this plan)', async () => {
  const db = fakeTx({});
  const d = { tx: db.tx as any, perms: async () => ({ tabs: ['flppc'] }), now: () => NOW };
  const x = { ...base, lines: [line()], printNew: [{ orderNo: 'PO-1', printer: { code: 'P1', name: 'P' }, items: { 'PO-1__OTHER': { sku: 'OTHER' } } }] };
  const a = await savePpcPlan('ppc@x.com', x, d);
  const before = JSON.stringify(db.store);
  const b = await savePpcPlan('ppc@x.com', x, d);
  assert.deepEqual([a.printOrders, b.printOrders, b.saved], [['PRN-202612-001'], ['PRN-202612-001'], []]);
  assert.equal(JSON.stringify(db.store), before);
});

test('rights: a vendor login or an account without the PPC page is refused before anything is read', async () => {
  const db = fakeDb({});
  await assert.rejects(savePpcPlan('ppc@x.com', { ...base, lines: [line()] }, deps(db, { vendor: true })), (e: any) => e.message === NO_PPC_RIGHT);
  await assert.rejects(savePpcPlan('ppc@x.com', { ...base, lines: [line()] }, deps(db, { tabs: ['qc'] })), (e: any) => e.message === NO_PPC_RIGHT);
  await assert.rejects(savePpcPlan('ppc@x.com', { ...base, lines: [line()] }, deps(db, {})), (e: any) => e.message === NO_PPC_RIGHT);   // no section at all: refused (was: allowed)
  await assert.rejects(savePpcPlan('ppc@x.com', { ...base, lines: [line()] }, deps(db, { mdbEdit: true })), (e: any) => e.message === NO_PPC_RIGHT);   // the master right alone is not the PPC page
  await assert.rejects(savePpcPlan('ppc@x.com', { ...base, lines: [line()] }, deps(db, null)), (e: any) => e.message === NO_PPC_RIGHT);
  assert.equal(db.commits(), 0);
});

test('master data: blank fields only, and only with the Master Database right', async () => {
  const start = { 'pt_masterDB/R1/fabric': 'Old', 'pt_masterDB/R1/consumption': '' };
  const m = [{ path: 'pt_masterDB/R1', fields: { fabric: 'Cotton', consumption: 2.5 } }];
  const db = fakeDb(start);
  assert.equal((await savePpcPlan('ppc@x.com', { ...base, lines: [line()], master: m }, deps(db))).master, 'no right');
  const db2 = fakeDb(start);
  assert.equal((await savePpcPlan('ppc@x.com', { ...base, lines: [line()], master: m }, deps(db2, { tabs: ['flppc'], mdbEdit: true }))).master, 'saved');
  assert.deepEqual([db2.store['pt_masterDB/R1/fabric'], db2.store['pt_masterDB/R1/consumption'], db2.store['pt_masterDB/R1/updatedBy']], ['Old', 2.5, 'ppc@x.com · PPC']);
});
