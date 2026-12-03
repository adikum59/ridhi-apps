/* ROLLBACK TEST: every save action against the REAL database, as a real person who has the rights — and NOTHING is kept.
 *   node --env-file=.env tools/rollback-test.ts <email>               run every action, then prove nothing changed
 *   node --env-file=.env tools/rollback-test.ts <email> --find-only   only print which real records it would use
 * Every action runs in its own transaction exactly as on the server (role, rights, counters, rt_save/rt_cas, triggers), aimed
 * at a REAL record picked read-only (tools/rollback-pick.ts), then the transaction is thrown away on purpose.
 * PROOF: just before the action first writes a path (or takes a number), its value is read from OUTSIDE the transaction;
 * after all runs it is read again and must be the very same (JSON equal). Rights are the door's own (door.ts permsOf).
 * Prints ids / paths / results only — no secrets, no personal data. */
import { pgFromEnv, type Sql } from '../src/lib/pg.ts';
import { processEnv, SUPABASE_URL } from '../src/lib/env.ts';
import { Db } from '../src/lib/db.ts';
import { rulesFromDb, permsOf, type DoorDeps } from '../src/erp/door.ts';
import { makeRfdChallan } from '../src/erp/actions/rfd-challan.ts';
import { dueReceive } from '../src/erp/actions/due-receive.ts';
import { approveSalesOrder } from '../src/erp/actions/approve-sales-order.ts';
import { approveVendorOrder } from '../src/erp/actions/approve-vendor-order.ts';
import { savePpcPlan } from '../src/erp/actions/ppc-plan.ts';
import { placeVendorOrder } from '../src/erp/actions/place-vendor-order.ts';
import { acceptPrinterDelivery } from '../src/erp/actions/accept-printer-delivery.ts';
import { qcPass } from '../src/erp/actions/qc-pass.ts';
import { jobWorkCorrection } from '../src/erp/actions/job-work-correction.ts';
import { freezePayout } from '../src/erp/actions/freeze-payout.ts';
import { pickSalesOrder, pickVendorRequest, pickPpcLine, pickActiveVendor, pickDelivery, pickQcRow, pickJwcRow } from './rollback-pick.ts';

const args = process.argv.slice(2);
const findOnly = args.includes('--find-only');
const email = String(args.find(a => !a.startsWith('--')) || '').toLowerCase();
const pg = pgFromEnv(processEnv);
if (!pg || !email) { console.log('usage: node --env-file=.env tools/rollback-test.ts <email> [--find-only]  (needs DATABASE_URL)'); process.exit(1); }
const rules = rulesFromDb(new Db(SUPABASE_URL, processEnv('SUPABASE_SERVICE_KEY'), 'core'));
// the door's own rights (owner = admin; others: the boolean switches of their perms document; vendor = the server's look)
const doorDeps = { rules, verifyIdToken: async () => null } as DoorDeps;
const perms = (e: string) => permsOf(doorDeps, e);

/** a record as it is now, read from OUTSIDE any transaction (the database owner's link) */
const val = async (p: string): Promise<unknown> => (await pg.query('select core.rt_value($1) as v', [p]))[0]?.v ?? null;
const counterNow = async (kind: string, period: string): Promise<unknown> =>
  (await pg.query('select last_no from erp.counters where kind = $1 and period = $2', [kind, period]))[0]?.last_no ?? null;

/* ---- what the actions touch, and how it was BEFORE they touched it ---- */
const before = new Map<string, string>();          // 'path' or 'counter:KIND|period' -> JSON of the value before the first touch
let written: string[] = [], numbers: string[] = [];
const snap = async (id: string, read: () => Promise<unknown>) => {
  if (before.has(id)) return;
  try { before.set(id, JSON.stringify(await read() ?? null)); } catch (e) { before.set(id, 'COULD NOT READ: ' + String((e as Error).message).slice(0, 80)); }
};

class Rollback extends Error { out: unknown; constructor(out: unknown) { super('rollback on purpose'); this.out = out; } }
/** One transaction as the person, ALWAYS undone at the end; records what the action tried to write. */
const rbTx = async <T>(work: (sql: Sql) => Promise<T>, as: string): Promise<T> => {
  try {
    await pg.tx(async sql => {
      const spy: Sql = { query: async (t, p = []) => {
        if (/rt_cas/.test(t)) { const path = String(p[0]); await snap(path, () => val(path)); written.push(path); }
        if (/rt_save/.test(t)) for (const c of JSON.parse(String(p[0]))) { const path = String(c.p); await snap(path, () => val(path)); written.push(path); }
        if (/next_no/.test(t)) { const id = `counter:${p[0]}|${p[1] ?? ''}`; await snap(id, () => counterNow(String(p[0]), String(p[1] ?? ''))); numbers.push(id); }
        return sql.query(t, p);
      } };
      throw new Rollback(await work(spy));
    }, as);
  } catch (e) { if (e instanceof Rollback) return e.out as T; throw e; }
  throw new Error('unreachable');
};

const now = () => Date.now();
const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const stamp = Date.now().toString(36);
const rq = (s: string) => `rollback-test-${s}-${stamp}`;
const results: object[] = [];
/** answers trimmed to ids / counts (no names, no copied records) */
const brief = (out: any) => {
  if (!out || typeof out !== 'object') return out;
  const o = { ...out }; delete o.record; delete o.message; delete o.vendor; delete o.debit;
  return o;
};
const run = async (name: string, pick: object | null, f: () => Promise<any>) => {
  if (!pick) { results.push({ action: name, result: 'SKIPPED', why: 'no suitable record found' }); return; }
  written = []; numbers = [];
  const t0 = Date.now();
  try { const out = await f(); results.push({ action: name, uses: pick, result: 'WORKED (then undone)', answer: brief(out), wouldWrite: [...written], numbersTaken: [...numbers], ms: Date.now() - t0 }); }
  catch (e) { results.push({ action: name, uses: pick, result: 'REFUSED', why: String((e as Error).message).slice(0, 240), wouldWrite: [...written], ms: Date.now() - t0 }); }
};

/* ---- the person's rights, as the server reads them (switch names only) ---- */
const myPerms = await perms(email);
const rightsOn = myPerms ? Object.entries(myPerms).filter(([, v]) => v === true).map(([k]) => k) : null;

/* ---- the real records, picked read-only ---- */
const reg = async (p: string) => { try { return await val(p); } catch { return null; } };
const [salesOrders, vReqs, vendors, orderBook, vendorOrders, baseData, qcChecks, jwReqs] = await Promise.all(
  ['pt_salesOrders', 'pt_vendorOrderReqs', 'pt_masters/vendor', 'pt_orderBook', 'pt_vendorOrders', 'pt_baseData', 'pt_qcChecks', 'pt_jwCorrReqs'].map(reg));
const JWC_REMARKS = 'rollback test';
const so = pickSalesOrder(salesOrders);
const vr = pickVendorRequest(vReqs, vendors);
const ppcLine = pickPpcLine(orderBook);
const ppc = ppcLine ? { ...ppcLine, expectAt: ((await reg('pt_ppc/' + ppcLine.key)) as any)?.at ?? null } : null;
const pv = pickActiveVendor(vendors);
const dl = pickDelivery(vendorOrders);
const qc = pickQcRow(baseData, qcChecks, Date.now());
const jw = pickJwcRow(baseData, jwReqs, JWC_REMARKS);
const picks = { approveSalesOrder: so, approveVendorOrder: vr, ppcPlan: ppc, placeVendorOrder: pv, acceptPrinterDelivery: dl, qcPass: qc, jobWorkCorrectionAsk: jw };

if (findOnly) {
  console.log(JSON.stringify({ as: email, rightsOn, today, picks: Object.fromEntries(Object.entries(picks).map(([k, v]) => [k, v || 'no suitable record found'])) }, null, 1));
  await pg.close();
  process.exit(0);
}

/* ---- the runs: each its own transaction, each undone; one failing never stops the rest ---- */
await run('rfd-challan (test order)', {}, () => makeRfdChallan(email, {
  requestId: rq('rfd'), test: true, date: today, orderNo: 'TEST-ROLLBACK', vendor: { code: 'TEST-V', name: 'Test vendor' },
  lines: [{ key: 'TEST-ROLLBACK__SKU1', sku: 'SKU1', item: 'Test', fabric: 'Test cloth', pcs: 0, metres: 1.5 }],
} as any, { tx: rbTx, now }).then(r => ({ no: r.no, lines: r.lines, repeat: r.repeat })));

await run('due-receive (no-challan record only, test)', {}, () => dueReceive(email, {
  requestId: rq('due'), typedDate: today,
  receipts: [], record: { test: true, orders: ['TEST-ROLLBACK'], vendor: { code: 'TEST-V', name: 'Test vendor' }, lines: [{ key: 'TEST-ROLLBACK__SKU1', sku: 'SKU1', metres: 1 }], items: { 'TEST-ROLLBACK__SKU1': 1 } },
} as any, { tx: rbTx, now }));

await run('approve-sales-order', so, () => approveSalesOrder(email, {
  requestId: rq('so'), orderId: so!.orderId, mode: 'complete', date: today,
}, { tx: rbTx, now, perms }));

await run('approve-vendor-order', vr, () => approveVendorOrder(email, {
  requestId: rq('vo'), reqId: vr!.reqId,
}, { tx: rbTx, now, perms }));

await run('ppc-plan', ppc, () => savePpcPlan(email, {
  requestId: rq('ppc'), test: true, voNeeded: false,
  lines: [{ key: ppc!.key, orderNo: ppc!.orderNo, sku: ppc!.sku, qty: 1, expectAt: ppc!.expectAt,
    plan: { route: 'inhouse', fabric: { name: 'X', perPc: 1 }, dates: { ready: today }, print: {} } }],
}, { tx: rbTx, now, perms }));

await run('place-vendor-order', pv, () => placeVendorOrder(email, {
  requestId: rq('pvo'), vendorCode: pv!.vendorCode, channel: 'Shopify', kind: 'running', confirmDuplicate: true,
  lines: [{ kind: 'running', lineId: 'L1', meters: 1, color: 'ROLLBACK TEST' }],
}, { tx: rbTx, now, perms }));

await run('accept-printer-delivery', dl, () => acceptPrinterDelivery(email, {
  requestId: rq('apd'), items: [{ vendorCode: dl!.vendorCode, orderId: dl!.orderId, li: dl!.li, di: dl!.di }],
}, { tx: rbTx, now, perms }));

await run('qc-pass', qc, () => qcPass(email, {
  requestId: rq('qc'), baseId: qc!.baseId, passed: 1,
}, { tx: rbTx, now, perms }));

await run('job-work-correction (ask)', jw, () => jobWorkCorrection(email, {
  requestId: rq('jwc'), op: 'ask', rowId: jw!.rowId, why: 'rollback test', change: { remarks: JWC_REMARKS },
}, { tx: rbTx, now, perms }));
results.push({ action: 'job-work-correction (approve)', result: 'SKIPPED',
  why: 'needs a request that already exists outside the transaction (the ask above is undone); not tried' });

await run('freeze-payout (freeze a 2099 half, cc)', {}, () => freezePayout(email, {
  requestId: rq('fp'), kind: 'cc', yr: 2099, mo: 1, per: 1, on: true, rows: [{ empName: 'T', recvPcs: 1, amount: 0 }],
}, { tx: rbTx, now, perms }));

/* ---- PROOF: read every touched path / counter again from outside; it must be exactly as before ---- */
const proof: Record<string, string> = {};
for (const [id, was] of before) {
  let is: string;
  try { is = id.startsWith('counter:')
    ? JSON.stringify(await counterNow(id.slice(8).split('|')[0], id.slice(8).split('|').slice(1).join('|')) ?? null)
    : JSON.stringify(await val(id) ?? null); }
  catch (e) { is = 'COULD NOT READ: ' + String((e as Error).message).slice(0, 80); }
  proof[id] = was.startsWith('COULD NOT READ') || is.startsWith('COULD NOT READ') ? 'could not check — tell Claude'
    : was === is ? 'unchanged (good)' : 'CHANGED — tell Claude (or someone saved it meanwhile)';
}
console.log(JSON.stringify({ as: email, rightsOn, today, results, proofNothingKept: proof }, null, 1));
await pg.close();
