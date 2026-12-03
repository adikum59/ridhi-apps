/* ROLLBACK TEST: the save actions against the REAL database, as a real person — and NOTHING is kept.
 *   node --env-file=.env tools/rollback-test.ts <email>
 * Every action runs in its own transaction exactly as on the server (role, rights, counters, rt_save/rt_cas, triggers),
 * then the transaction is thrown away on purpose. Afterwards the script reads again from outside to PROVE nothing stayed.
 * Only throwaway names are used (TEST-ROLLBACK…, TRFD- numbers). Prints results only — no secrets, no other data. */
import { pgFromEnv, type Sql } from '../src/lib/pg.ts';
import { processEnv, SUPABASE_URL } from '../src/lib/env.ts';
import { Db } from '../src/lib/db.ts';
import { rulesFromDb } from '../src/erp/door.ts';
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

const email = String(process.argv[2] || '').toLowerCase();
const pg = pgFromEnv(processEnv);
if (!pg || !email) { console.log('usage: node --env-file=.env tools/rollback-test.ts <email>  (needs DATABASE_URL)'); process.exit(1); }
const rules = rulesFromDb(new Db(SUPABASE_URL, processEnv('SUPABASE_SERVICE_KEY'), 'core'));

class Rollback extends Error { out: unknown; constructor(out: unknown) { super('rollback on purpose'); this.out = out; } }
const written: string[] = [];
/** One transaction as the person, ALWAYS undone at the end; records what the action tried to write. */
const rbTx = async <T>(work: (sql: Sql) => Promise<T>, as: string): Promise<T> => {
  try {
    await pg.tx(async sql => {
      const spy: Sql = { query: async (t, p = []) => {
        if (/rt_cas/.test(t)) written.push(String(p[0]));
        if (/rt_save/.test(t)) for (const c of JSON.parse(String(p[0]))) written.push(c.p);
        return sql.query(t, p);
      } };
      throw new Rollback(await work(spy));
    }, as);
  } catch (e) { if (e instanceof Rollback) return e.out as T; throw e; }
  throw new Error('unreachable');
};
const perms = async (e: string) => {
  const p: any = await rules.fsDoc!('perms', e);
  return { admin: p?.admin === true, soApprove: p?.soApprove === true, vreqApprove: p?.vreqApprove === true, vendor: await rules.isVendor!(e) };
};
const now = () => Date.now();
const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const results: object[] = [];
const run = async (name: string, f: () => Promise<any>) => {
  written.length = 0;
  const t0 = Date.now();
  try { const out = await f(); results.push({ action: name, result: 'WORKED (then undone)', answer: out, wouldWrite: [...written], ms: Date.now() - t0 }); }
  catch (e) { results.push({ action: name, result: 'REFUSED', why: String((e as Error).message).slice(0, 240), ms: Date.now() - t0 }); }
};

await run('rfd-challan (test order)', () => makeRfdChallan(email, {
  requestId: 'rollback-test-rfd-0001', test: true, date: today, orderNo: 'TEST-ROLLBACK', vendor: { code: 'TEST-V', name: 'Test vendor' },
  lines: [{ key: 'TEST-ROLLBACK__SKU1', sku: 'SKU1', item: 'Test', fabric: 'Test cloth', pcs: 0, metres: 1.5 }],
} as any, { tx: rbTx, now }).then(r => ({ no: r.no, lines: r.lines, repeat: r.repeat })));

await run('due-receive (no-challan record only, test)', () => dueReceive(email, {
  requestId: 'rollback-test-due-0001', typedDate: today,
  receipts: [], record: { test: true, orders: ['TEST-ROLLBACK'], vendor: { code: 'TEST-V', name: 'Test vendor' }, lines: [{ key: 'TEST-ROLLBACK__SKU1', sku: 'SKU1', metres: 1 }], items: { 'TEST-ROLLBACK__SKU1': 1 } },
} as any, { tx: rbTx, now }));

await run('approve-sales-order (an order that does not exist)', () => approveSalesOrder(email, {
  requestId: 'rollback-test-so-0001', orderId: 'TEST-ROLLBACK-NO-SUCH', mode: 'complete', date: today,
} as any, { tx: rbTx, now, perms }));

await run('approve-vendor-order (a request that does not exist)', () => approveVendorOrder(email, {
  requestId: 'rollback-test-vo-0001', reqId: 'TEST-ROLLBACK-NO-SUCH',
} as any, { tx: rbTx, now, perms }));

/* 3 Dec: the six newer actions. Each aims at a record that does not exist (or a far-future period), so the honest answer is a
 * refusal in plain words — which still proves the real role, rights and SQL run. Anything they did try to write is undone. */
const perms2 = async (e: string) => { const p: any = await rules.fsDoc!('perms', e); return { ...(p || {}), vendor: await rules.isVendor!(e) }; };
const d2 = { tx: rbTx, now, perms: perms2 } as any;
await run('ppc-plan (test line, no such order)', () => savePpcPlan(email, {
  requestId: 'rollback-test-ppc-0001', test: true,
  lines: [{ key: 'TEST-ROLLBACK__SKU1', orderNo: 'TEST-ROLLBACK', sku: 'SKU1', qty: 1, plan: {}, expectAt: null }],
} as any, d2));
await run('place-vendor-order (no such vendor)', () => placeVendorOrder(email, {
  requestId: 'rollback-test-pvo-0001', vendorCode: 'TEST-ROLLBACK-NO-SUCH', channel: 'TEST', kind: 'running', lines: [{ sku: 'SKU1', qty: 1 }],
} as any, d2));
await run('accept-printer-delivery (no such order)', () => acceptPrinterDelivery(email, {
  requestId: 'rollback-test-apd-0001', items: [{ vendorCode: 'TEST-V', orderId: 'TEST-ROLLBACK-NO-SUCH', li: 0, di: 0 }],
} as any, d2));
await run('qc-pass (no such entry)', () => qcPass(email, {
  requestId: 'rollback-test-qc-0001', baseId: 'TEST-ROLLBACK-NO-SUCH', passed: 1,
} as any, d2));
await run('job-work-correction (ask, no such entry)', () => jobWorkCorrection(email, {
  requestId: 'rollback-test-jwc-0001', op: 'ask', rowId: 'TEST-ROLLBACK-NO-SUCH', change: { pieces: 1 }, why: 'rollback test',
} as any, d2));
await run('freeze-payout (re-open a 2099 period)', () => freezePayout(email, {
  requestId: 'rollback-test-fp-0001', kind: 'karigar', yr: 2099, mo: 1, per: 1, on: false,
} as any, d2));

// PROOF: read from outside, after everything — nothing the tests touched may exist
const proof: Record<string, string> = {};
const touched = new Set<string>(results.flatMap((r: any) => r.wouldWrite || []));
for (const p of touched) {
  const v = (await pg.query('select core.rt_value($1) as v', [p]))[0]?.v;
  proof[p] = v == null ? 'not there (good: undone)' : 'STILL THERE — tell Claude';
}
console.log(JSON.stringify({ as: email, today, results, proofNothingKept: proof }, null, 1));
await pg.close();
