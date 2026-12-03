/* A pretend database for actions that save in ONE transaction (tx-kit.ts): rt_get (one record, or a list filtered by one
 * field), rt_cas, rt_save, next_no and the advisory lock. Writes are kept apart until the work finishes; if it throws,
 * they are dropped — exactly like a rollback. */

export interface FakeTxOpts {
  /** paths whose compare-and-set always says "changed" (somebody else got there first) */
  changed?: string[];
  /** throw when rt_save is called (the database refusing) */
  failSave?: string;
  counter?: number;
}

export function fakeTx(start: Record<string, any> = {}, o: FakeTxOpts = {}) {
  const store: Record<string, any> = JSON.parse(JSON.stringify(start));
  const calls: string[] = [];
  let counter = o.counter ?? 0, commits = 0, saves = 0;
  const clone = (v: unknown) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

  const tx = async <T>(work: (sql: any) => Promise<T>, _email: string): Promise<T> => {
    const pending: Record<string, any> = {};
    const read = (p: string) => (p in pending ? pending[p] : store[p] ?? null);
    const list = (prefix: string) => {
      const out: Record<string, any> = {};
      for (const k of new Set([...Object.keys(store), ...Object.keys(pending)])) {
        if (k.startsWith(prefix + '/') && !k.slice(prefix.length + 1).includes('/') && read(k) != null) out[k.slice(prefix.length + 1)] = read(k);
      }
      return out;
    };
    const sql = { query: async (t: string, p: any[] = []) => {
      if (t.includes('pg_advisory_xact_lock')) { calls.push('lock'); return [{}]; }
      if (t.includes('rt_get')) {
        calls.push('rt_get:' + p[0]);
        if (p[1]) {                                            // a list, filtered by one field
          const eq = p[2] == null ? null : JSON.parse(p[2]);
          return [{ v: clone(Object.fromEntries(Object.entries(list(p[0])).filter(([, r]) => eq === null || JSON.stringify(r?.[p[1]]) === JSON.stringify(eq)))) }];
        }
        const direct = read(p[0]);
        return [{ v: clone(direct != null ? direct : (Object.keys(list(p[0])).length ? list(p[0]) : null)) }];
      }
      if (t.includes('rt_cas')) {
        calls.push('rt_cas:' + p[0]);
        if ((o.changed || []).includes(p[0])) return [{ r: 'changed' }];
        if (JSON.stringify(read(p[0])) !== p[1]) return [{ r: 'changed' }];
        pending[p[0]] = JSON.parse(p[2]); return [{ r: '' }];
      }
      if (t.includes('rt_save')) {
        calls.push('rt_save');
        if (o.failSave) throw new Error(o.failSave);
        for (const c of JSON.parse(p[0])) pending[c.p] = c.v; saves++;
        return [{}];
      }
      if (t.includes('next_no')) { calls.push('next_no'); return [{ n: ++counter }]; }
      throw new Error('unexpected query ' + t);
    } };
    const out = await work(sql);            // a throw here = rollback: pending is dropped
    Object.assign(store, pending); commits++;
    return out;
  };
  return { tx, store, calls, commits: () => commits, saves: () => saves };
}
