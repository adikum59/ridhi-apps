/* A fake database for action tests: ONE transaction, like core.rt_get / rt_cas / rt_save / the advisory lock.
 * Records are kept by path. Writes wait until the work finishes (commit); an error in the work commits nothing.
 * rt_get of a path with no record of its own answers its direct children as { key: value } (as the real one does for a list).
 * null written = deleted. `casChanged` makes every compare-and-set say "changed" (somebody else got there first). */
export function fakeTxDb(start: Record<string, any>, o: { casChanged?: boolean } = {}) {
  const store: Record<string, any> = JSON.parse(JSON.stringify(start));
  let commits = 0, writes = 0;
  const tx = async <T>(work: (sql: any) => Promise<T>, _email: string) => {
    const pending: Record<string, any> = {};
    const has = (p: string) => p in pending || p in store;
    const read = (p: string) => (p in pending ? pending[p] : store[p] ?? null);
    const kids = (p: string) => {
      const out: Record<string, any> = {};
      for (const k of new Set([...Object.keys(store), ...Object.keys(pending)])) {
        if (k.startsWith(p + '/') && !k.slice(p.length + 1).includes('/')) { const v = read(k); if (v != null) out[k.slice(p.length + 1)] = v; }
      }
      return Object.keys(out).length ? out : null;
    };
    /* a record written at a deeper path (pt_fgiSettings/_fbaLists/<id>) shows inside its parent, as in the real tree */
    const nested = (p: string) => {
      const out: any = {};
      for (const k of new Set([...Object.keys(store), ...Object.keys(pending)])) {
        if (!k.startsWith(p + '/') || k.slice(p.length + 1).split('/').length < 2) continue;
        const v = read(k); if (v == null) continue;
        const parts = k.slice(p.length + 1).split('/'); let at = out;
        parts.slice(0, -1).forEach(s => { if (!at[s] || typeof at[s] !== 'object') at[s] = {}; at = at[s]; });
        at[parts[parts.length - 1]] = v;
      }
      return out;
    };
    const merge = (a: any, b: any): any => {
      if (!a || typeof a !== 'object' || Array.isArray(a)) return a;
      const o2: any = { ...a };
      for (const [k, v] of Object.entries<any>(b)) o2[k] = o2[k] && typeof o2[k] === 'object' && !Array.isArray(o2[k]) && v && typeof v === 'object' ? merge(o2[k], v) : v;
      return o2;
    };
    const getTree = (p: string) => {
      const deep = nested(p), direct = kids(p);
      // a record with a field written at its own path (pt_gdTest/fab/<id>/approval) shows that field inside it, as in the real tree
      let base = has(p) ? read(p) : direct;
      if (has(p) && direct && base && typeof base === 'object' && !Array.isArray(base)) base = merge(base, direct);
      if (!Object.keys(deep).length) return base;
      return base == null ? deep : merge(base, deep);
    };
    const sql = { query: async (t: string, p: any[]) => {
      if (t.includes('rt_get')) return [{ v: JSON.parse(JSON.stringify(getTree(p[0]))) }];
      if (t.includes('rt_cas')) {
        if (o.casChanged) return [{ r: 'changed' }];
        if (JSON.stringify(read(p[0])) !== p[1]) return [{ r: 'changed' }];
        pending[p[0]] = JSON.parse(p[2]); writes++; return [{ r: '' }];
      }
      if (t.includes('rt_save')) {
        for (const c of JSON.parse(p[0])) {
          // a whole record written at a path replaces what sat under it (fields written at its own sub-paths earlier)
          if (c.v && typeof c.v === 'object' && !Array.isArray(c.v)) for (const k of new Set([...Object.keys(store), ...Object.keys(pending)])) if (k.startsWith(c.p + '/')) pending[k] = null;
          pending[c.p] = c.v; writes++;
        }
        return [{}];
      }
      if (t.includes('advisory')) return [{}];
      throw new Error('unexpected ' + t);
    } };
    const out = await work(sql);
    for (const [k, v] of Object.entries(pending)) { if (v == null) delete store[k]; else store[k] = v; }
    commits++;
    return out;
  };
  return { tx, store, commits: () => commits, writes: () => writes };
}
