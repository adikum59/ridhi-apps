import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkQcQuery, qcListFilter, QualityControlService, qualityControlSources, MAX_LIMIT } from '../src/erp/reads/quality-control.ts';

/* A tiny page: the same set/list/call surface page-code gives, with a qcInboxStatuses that reads PT.base and QC.checks the way
 * the real one does (received pieces less those checked, done when nothing waits). */
function fakePage() {
  const S: Record<string, any> = { PT: {}, QC: {}, PTG: {} };
  let calls = 0;
  const fns: Record<string, (...a: any[]) => any> = {
    qcInboxStatuses: () => {
      calls++;
      const took = new Map<string, number>();
      (S.QC.checks || []).forEach((c: any) => took.set(c.baseId, (took.get(c.baseId) || 0) + Number(c.checked || 0)));
      return (S.PT.base || []).map((r: any) => {
        const since = Number(r.receivedPieces || 0), accepted = took.get(r.id) || 0, wait = Math.max(0, since - accepted);
        return { r, since, accepted, wait, last: r.ms, ms: r.doneMs || 0, passed: accepted, alteration: 0, spotting: 0, touching: 0, rejected: 0, done: wait === 0 };
      }).sort((a: any, b: any) => a.last - b.last);
    },
  };
  return {
    app: {
      set: (n: string, p: object) => { S[n] = Object.assign({}, S[n] || {}, p); },
      get: (n: string) => S[n], has: (f: string) => f in fns,
      call: (f: string, ...a: unknown[]) => fns[f](...a),
      list: (raw: unknown) => (raw && typeof raw === 'object' ? Object.values(raw as object) : []),
    } as any,
    calls: () => calls,
  };
}

const D = (s: string) => new Date(s + '+05:30').getTime();
const BASE = {
  a: { id: 'a', sku: 'RTBX72', orderNo: 'AMZ-1', empName: 'Pradeep', receivedPieces: 10, ms: D('2026-11-01T10:00:00') },
  b: { id: 'b', sku: 'QLT9', orderNo: 'SHP-2', empName: 'Sunita', receivedPieces: 4, ms: D('2026-11-03T10:00:00'), doneMs: D('2026-11-05T09:00:00') },
  c: { id: 'c', sku: 'RTBX72', orderNo: 'AMZ-3', empName: 'Ravi', receivedPieces: 6, ms: D('2026-11-02T10:00:00'), doneMs: D('2026-11-04T09:00:00') },
};
const CHECKS = { k1: { baseId: 'b', checked: 4 }, k2: { baseId: 'c', checked: 6 }, k3: { baseId: 'a', checked: 3 } };

const service = (o: { now?: () => number; failed?: string[]; noFn?: boolean } = {}) => {
  const p = fakePage();
  if (o.noFn) p.app.has = () => false;
  const cache = { data: { pt_baseData: BASE, pt_qcChecks: CHECKS } as any, complete: true, refresh: async () => o.failed || [] };
  const s = new QualityControlService({ cache, page: () => ({ path: '(test page)', sha: 'abcdef1234567890' }), now: o.now, load: () => p.app });
  return { s, p };
};

test('the question is checked; bad input is refused in plain words', () => {
  assert.match((checkQcQuery({ view: 'ledger' }) as any).error, /view/);
  assert.match((checkQcQuery({ d1: '30-11-2026' }) as any).error, /Dates/);
  assert.match((checkQcQuery({ limit: MAX_LIMIT + 1 }) as any).error, /limit/);
  assert.match((checkQcQuery({ offset: 1.5 }) as any).error, /offset/);
  assert.match((checkQcQuery('x') as any).error, /object/);
  const ok: any = checkQcQuery({ q: '  RTBX ' });
  assert.deepEqual([ok.q.view, ok.q.q, ok.q.limit], ['inbox', 'rtbx', MAX_LIMIT]);
});

test('the sources put the registers where the page reads them', () => {
  assert.deepEqual(qualityControlSources.map(s => s.path).sort(), ['pt_baseData', 'pt_cuttingData', 'pt_qcChecks', 'pt_qcIssuance', 'pt_qcReturns']);
});

test('same rows as the page\'s own function, filtered by the page\'s list rule', async () => {
  const { s, p } = service();
  const r: any = await s.query({});   // loads the registers into the page first, as the server does
  // what the page draws from the same registers: qcInboxStatuses then qcListRows' rule
  const page = qcListFilter(p.app.call('qcInboxStatuses'), { view: 'inbox', q: '', d1: '', d2: '' });
  assert.equal(r.ok, true); assert.equal(r.release, 'abcdef123456');
  assert.deepEqual(r.rows, page);
  assert.deepEqual(r.rows.map((x: any) => x.r.id), ['a']);
  assert.deepEqual([r.tiles.wait, r.tiles.waitingRows], [7, 1]);
  const passed: any = await s.query({ view: 'passed' });
  assert.deepEqual(passed.rows.map((x: any) => x.r.id), ['b', 'c']);           // newest finished first
});

test('search, dates and paging', async () => {
  const { s } = service();
  assert.deepEqual((await s.query({ view: 'passed', q: 'sunita' }) as any).rows.map((x: any) => x.r.id), ['b']);
  assert.deepEqual((await s.query({ view: 'passed', d1: '2026-11-04', d2: '2026-11-04' }) as any).rows.map((x: any) => x.r.id), ['c']);
  const pg: any = await s.query({ view: 'passed', offset: 1, limit: 1 });
  assert.deepEqual([pg.total, pg.rows.length, pg.rows[0].r.id], [2, 1, 'c']);
});

test('worked out again only after 30 s', async () => {
  let t = 0;
  const { s, p } = service({ now: () => t });
  await s.query({}); await s.query({}); const n = p.calls();
  t = 31_000; await s.query({}); assert.equal(p.calls(), n + 1);
});

test('never throws: unread registers or a page without the function say why', async () => {
  const a: any = await service({ failed: ['pt_qcChecks'] }).s.query({});
  assert.equal(a.ok, false); assert.match(a.error, /pt_qcChecks/);
  const b: any = await service({ noFn: true }).s.query({});
  assert.equal(b.ok, false); assert.match(b.error, /qcInboxStatuses/);
  const c: any = await service().s.query({ view: 'dept' });
  assert.equal(c.ok, false); assert.match(c.error, /view/);
});
