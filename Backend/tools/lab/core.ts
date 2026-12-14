/* Save Lab — the engine: the REAL door and save code over an in-memory fake database. No network, no real data. */
import { erpDoor, type DoorDeps } from '../../src/erp/door.ts';
import { RepeatGuard } from '../../src/erp/actions/rfd-challan.ts';
import { fakeTxDb } from '../../test/fake-tx-db.ts';
import type { Group, Person, Preset } from './types.ts';

/** the people every group can use */
export const BASE_PEOPLE: Person[] = [
  { email: 'admin@lab.test', label: 'Admin', perms: { admin: true } },
  { email: 'vendor@lab.test', label: 'Vendor login', perms: { repl: true }, vendor: true },
  { email: 'nobody@lab.test', label: 'Signed in, no rights record', perms: null },
];

/** a body with "{rid}" and "{today}" filled in (a fresh request id each time) */
export function fill<T>(v: T): T {
  const rid = () => 'lab-' + Math.random().toString(36).slice(2, 12);
  const today = new Date().toISOString().slice(0, 10);
  const go = (x: any): any => (typeof x === 'string' ? (x === '{rid}' ? rid() : x === '{today}' ? today : x.replace(/\{today\}/g, today).replace(/\{rid\}/g, rid))
    : Array.isArray(x) ? x.map(go) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, go(y)])) : x);
  return go(v);
}

export function createLab(groups: Group[]) {
  const people: Person[] = [...BASE_PEOPLE];
  for (const g of groups) for (const p of g.people || []) if (!people.some(x => x.email === p.email)) people.push(p);
  const presets: Preset[] = groups.flatMap(g => g.presets);
  const SEED: Record<string, unknown> = Object.assign({}, ...groups.map(g => g.seed || {}));
  const pageDeps = { fgEntry: {}, fbaLists: {}, jobWorkPage: {} } as Record<string, Record<string, unknown>>;
  for (const g of groups) for (const k of Object.keys(pageDeps)) Object.assign(pageDeps[k], (g.deps as any)?.[k] || {});

  let db = fakeTxDb(SEED);
  let repeat = new RepeatGuard();   // the live server keeps one: the same request id twice answers the first answer and writes nothing
  const logs: object[] = [];
  let counters: Record<string, number> = {};
  const rules: NonNullable<DoorDeps['rules']> = {
    getRecord: async p => (db.store as any)[p] ?? null,
    isAdmin: async e => people.find(x => x.email === e)?.perms?.admin === true,
    isVendor: async e => !!people.find(x => x.email === e)?.vendor,
    fsDoc: async (coll, id) => (coll === 'perms' ? people.find(x => x.email === id)?.perms ?? null : null),
  };
  const deps = (): DoorDeps => ({
    verifyIdToken: async t => (people.some(p => p.email === t) ? t : null),   // the "token" is the sample person's address
    rules, repeat,
    // the fake database has no number counter (core.next_no): the lab hands out 1, 2, 3 … per kind and month, as the real one does
    tx: (work, email) => (db.tx as any)((sql: any) => work({ ...sql, query: (t: string, p: any[]) => (t.includes('next_no')
      ? Promise.resolve([{ n: (counters[String(p?.[0]) + '|' + String(p?.[1])] = (counters[String(p?.[0]) + '|' + String(p?.[1])] || 0) + 1) }])
      : t.includes('rt_get') && p?.[1] != null && p?.[2] != null
        // rt_get(path, orderBy, equalTo): the real one keeps only the children whose field equals the value; the fake ignores the filter
        ? sql.query(t, p).then((rows: any[]) => rows.map((r: any) => {
            const v = r?.v, want = JSON.parse(String(p[2]));
            if (!v || typeof v !== 'object') return r;
            const kept = Object.fromEntries(Object.entries(v).filter(([, x]: [string, any]) => x && typeof x === 'object' && JSON.stringify(x[String(p[1])] ?? null) === JSON.stringify(want)));
            return { ...r, v: Object.keys(kept).length ? kept : {} };
          }))
        : sql.query(t, p)) }), email),
    fgEntry: pageDeps.fgEntry as any, fbaLists: pageDeps.fbaLists as any, jobWorkPage: pageDeps.jobWorkPage as any,
    log: l => { logs.push(l); },
  });
  const snap = () => JSON.parse(JSON.stringify(db.store)) as Record<string, unknown>;

  return {
    people, presets,
    state: () => ({ people, presets, store: snap() }),
    reset: () => { db = fakeTxDb(SEED); repeat = new RepeatGuard(); counters = {}; logs.length = 0; return { ok: true, store: snap() }; },
    run: async (j: { action?: string; as?: string; body?: Record<string, unknown> }) => {
      const action = String(j.action || ''), as = String(j.as || ''), body = j.body && typeof j.body === 'object' ? j.body : {};
      if (!/^[a-z0-9-]{2,60}$/.test(action)) return { result: { ok: false, error: 'Pick a save.' }, ms: 0, added: {}, changed: {}, removed: {}, writes: db.writes(), log: [], store: snap() };
      const before = snap(); logs.length = 0;
      const t0 = Date.now();
      const out = await erpDoor(deps(), 'action/' + action, JSON.stringify({ ...body, idToken: as }));
      const after = snap();
      const added: Record<string, unknown> = {}, changed: Record<string, { before: unknown; after: unknown }> = {}, removed: Record<string, unknown> = {};
      for (const k of Object.keys(after)) { if (!(k in before)) added[k] = after[k]; else if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) changed[k] = { before: before[k], after: after[k] }; }
      for (const k of Object.keys(before)) if (!(k in after)) removed[k] = before[k];
      return { result: out, ms: Date.now() - t0, added, changed, removed, writes: db.writes(), log: logs.slice(0, 20), store: after };
    },
  };
}
