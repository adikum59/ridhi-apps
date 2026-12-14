import { test } from 'node:test';
import assert from 'node:assert/strict';
import { erpDoor } from '../src/erp/door.ts';
import { refusalText, REFUSING } from '../src/erp/rules/check.ts';
import { accessModeOf, accessRefusals, MAX_GATE_RECORDS } from '../src/erp/access-gate.ts';
import { OWNER_EMAIL } from '../src/erp/rules-biz/access.ts';
import { ScreenListsService, checkScreenQuery } from '../src/erp/reads/screen-lists.ts';

const NOW = Date.parse('2026-11-28T12:00:00+05:30');
const data: Record<string, unknown> = {
  'pt_baseData/old1': { receivingDate: '2026-10-12', qty: 5 },
  'pt_baseData/new1': { receivingDate: '2026-11-20', qty: 5 },
  'pt_kaTargets/k1': { target: 5 },
};
const fetchOk = (calls: string[]) => (async (u: any) => { calls.push(String(u)); return new Response('1', { status: 200 }); }) as unknown as typeof fetch;
const door = (o: { ruleMode?: 'notes' | 'enforce'; accessMode?: 'off' | 'notes' | 'enforce'; email?: string; admin?: boolean; getRecord?: (p: string) => Promise<unknown>; noRules?: boolean }, body: object, action = 'save') => {
  const lines: any[] = [], calls: string[] = [];
  const p = erpDoor({
    verifyIdToken: async () => o.email || 'staff@x.com',
    rules: o.noRules ? undefined : { getRecord: o.getRecord || (async p => data[p] ?? null), isAdmin: async () => !!o.admin, fsDoc: async () => null },
    ruleMode: o.ruleMode, accessMode: o.accessMode,
    fetch: fetchOk(calls), log: l => lines.push(l), now: () => NOW,
  } as any, action, JSON.stringify({ idToken: 't', ...body }));
  return p.then(out => ({ out: out as any, lines, calls }));
};
const closed = { changes: [{ k: 'patch', p: 'pt_baseData/old1/qty', v: 6 }] };
const open = { changes: [{ k: 'patch', p: 'pt_baseData/new1/qty', v: 6 }] };

test('notes mode (the default): a closed month is logged and the save goes through', async () => {
  const r = await door({}, closed);
  assert.equal(r.out.ok, true);
  assert.equal(r.lines.find(l => l.ruleNote)?.ruleNote, 'month_lock');
  assert.equal(r.calls.length, 1);
});

test('enforce mode: a closed month is refused in plain words and nothing reaches the database', async () => {
  const r = await door({ ruleMode: 'enforce' }, closed);
  assert.equal(r.out.ok, false);
  assert.match(r.out.error, /closed/);
  assert.match(r.out.error, /Nothing was saved/);
  assert.equal(r.calls.length, 0);
  assert.equal(r.lines.find(l => l.ruleNote === 'month_lock')?.enforced, true);
});

test('enforce mode: an open month saves; an admin may change a closed month', async () => {
  assert.equal((await door({ ruleMode: 'enforce' }, open)).out.ok, true);
  const a = await door({ ruleMode: 'enforce', admin: true }, closed);
  assert.equal(a.out.ok, true);
  assert.equal(a.lines.find(l => l.ruleNote)?.ruleNote, 'month_lock_admin');
});

test('enforce mode: admin-only register refuses staff', async () => {
  const r = await door({ ruleMode: 'enforce' }, { changes: [{ k: 'patch', p: 'pt_kaTargets/k1/target', v: 6 }] });
  assert.equal(r.out.ok, false);
  assert.match(r.out.error, /admin/i);
});

test('enforce mode: a rule check that fails refuses (nothing saved on a guess); notes mode lets it through', async () => {
  const broken = async () => { throw new Error('database away'); };
  const e = await door({ ruleMode: 'enforce', getRecord: broken }, closed);
  assert.equal(e.out.ok, false);
  assert.match(e.out.error, /could not be checked/);
  assert.equal(e.calls.length, 0);
  assert.equal((await door({ getRecord: broken }, closed)).out.ok, true);
});

test('enforce mode without any rules look refuses; notes mode saves', async () => {
  const e = await door({ ruleMode: 'enforce', noRules: true }, open);
  assert.equal(e.out.ok, false);
  assert.equal(e.calls.length, 0);
  assert.equal((await door({ noRules: true }, open)).out.ok, true);
});

test('refusalText: plain, once per kind, ends with Nothing was saved', () => {
  const t = refusalText([{ rule: 'month_lock', path: 'a', register: 'r', detail: 'd' }, { rule: 'month_lock', path: 'b', register: 'r', detail: 'd' }] as any);
  assert.equal(t.match(/closed/g)?.length, 1);
  assert.match(t, /Nothing was saved\.$/);
  assert.equal(REFUSING.has('month_lock_admin' as any), false);
});

test('accessModeOf: only notes and enforce switch it on', () => {
  assert.equal(accessModeOf(undefined), 'off');
  assert.equal(accessModeOf('on'), 'off');
  assert.equal(accessModeOf('notes'), 'notes');
  assert.equal(accessModeOf('enforce'), 'enforce');
});

test('access gate: the owner may save, a person with no rights may not', async () => {
  const deps = { getRecord: async (p: string) => data[p] ?? null, fsDoc: async () => null };
  const ch = [{ k: 'patch', p: 'pt_baseData/new1/qty', v: 6 }];
  assert.deepEqual(await accessRefusals(OWNER_EMAIL, ch, deps), []);
  const r = await accessRefusals('nobody@x.com', ch, deps);
  assert.equal(r.length, 1);
});

test('access gate: an unreadable record or too many records is a refusal, never a pass', async () => {
  const ch = [{ k: 'patch', p: 'pt_baseData/new1/qty', v: 6 }];
  const bad = { getRecord: async (p: string) => { if (p.startsWith('pt_baseData')) throw new Error('away'); return null; }, fsDoc: async () => null };
  assert.equal((await accessRefusals(OWNER_EMAIL, ch, bad)).length, 1);
  const many = Array.from({ length: MAX_GATE_RECORDS + 1 }, (_, i) => ({ k: 'patch', p: `pt_baseData/r${i}/qty`, v: 1 }));
  const ok = { getRecord: async () => null, fsDoc: async () => null };
  assert.equal((await accessRefusals(OWNER_EMAIL, many, ok)).length, 1);
});

test('door with access enforce: a person with no rights is refused before the database; off lets it through', async () => {
  const e = await door({ accessMode: 'enforce' }, open);
  assert.equal(e.out.ok, false);
  assert.equal(e.calls.length, 0);
  assert.ok(e.lines.find(l => l.accessNote === 'save'));
  assert.equal((await door({ accessMode: 'off' }, open)).out.ok, true);
  const n = await door({ accessMode: 'notes' }, open);
  assert.equal(n.out.ok, true);
  assert.ok(n.lines.find(l => l.accessNote === 'save'));
  assert.equal((await door({ accessMode: 'enforce', email: OWNER_EMAIL }, open)).out.ok, true);
});

test('screen-lists: input check', () => {
  assert.ok('error' in checkScreenQuery(null));
  assert.ok('error' in checkScreenQuery({}));
  assert.ok('error' in checkScreenQuery({ screen: '../x' }));
  assert.ok('error' in checkScreenQuery({ screen: 'zzzz' }));
  assert.ok('q' in checkScreenQuery({ screen: 'acc' }));
});

test('screen-lists: reads only what the person may read, skips the rest with the reason, and refuses oversize', async () => {
  const nodes = { demo: ['pt_baseData', 'pt_bigOne', 'pt_gone'] };
  const reg: Record<string, unknown> = { pt_baseData: { a: 1 }, pt_bigOne: { x: 'y'.repeat(100) } };
  const svc = new ScreenListsService({ nodes, maxNodeBytes: 50,
    getRecord: async p => { if (p === 'pt_gone') throw new Error('away'); return reg[p] ?? null; }, fsDoc: async () => null });
  const o: any = await svc.query({ screen: 'demo' }, OWNER_EMAIL);
  assert.equal(o.ok, true);
  assert.deepEqual(o.lists, { pt_baseData: { a: 1 } });
  assert.match(o.skipped.pt_bigOne, /too big/);
  assert.match(o.skipped.pt_gone, /could not be read/);
  const none: any = await svc.query({ screen: 'demo' }, 'nobody@x.com');
  assert.equal(none.ok, true);
  assert.deepEqual(none.lists, {});
  assert.ok(Object.keys(none.skipped).length >= 1);
  assert.equal(((await svc.query({ screen: 'demo' })) as any).ok, false);
});
