/* THE REPLENISHMENT SNAPSHOT, AS THE SERVER READS IT (12 Dec).
 *
 * The India projection read and the Replenishment read work from the page's "snapshot": one row per SKU with stock, sales and the
 * recommendation columns, written by Apps Script (Pricing-API/ReplSnap.gs) into Firestore:
 *
 *   repl/<SP|CPC>             header: n, at, chunks, recCols, catalogSkus
 *   replrows/<SP|CPC>_<i>     { r: [row, …] }          (the full rows)
 *   repl/prodstatus           the typed notes: statusOverride, disc, hidden, projOverride (older copy)
 *   repl/projoverride         { map }  typed projections, laid over prodstatus.projOverride (as the page does, top-asin.js fetchProd)
 *   health/<SP|CPC>, healthrows/<SP|CPC>_<i>   { r: [{ s: sku, … }] }   Amazon's US listings (only the SKU is used)
 *
 * ERP data already holds a live copy of all of these (core.fs_docs, put there by the same Apps Script run: SbMirror.gs), so this
 * reads them with the server key through `fsDoc` (rpc fs_get) — no new copy, no new cost. Read only.
 *
 * Refuses (throws a plain sentence; the services answer "ok:false" or serve their last good copy for ten minutes) when:
 *   - neither brand has a snapshot, or a header says there are chunks and one is missing / not a list,
 *   - the rows found are not the number the header says (the job is part-way through writing),
 *   - the typed notes cannot be read (they change the answers).
 * Exactly as the page: the second typed-projection document failing falls back to the older field; US listings that cannot be
 * read hide nothing (the page's own rule: "no evidence → hide nothing"). */

import type { ReplScreenFeed } from './replenishment.ts';

type Doc = Record<string, any>;
export type FsReader = (coll: string, id: string) => Promise<unknown>;
export interface ReplFeedDeps { fsDoc: FsReader; timeoutMs?: number; parallel?: number }

const BRANDS = ['SP', 'CPC'] as const;
const MAX_CHUNKS = 400;
const isObj = (v: unknown): v is Doc => !!v && typeof v === 'object' && !Array.isArray(v);

function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: any;
  const guard = new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error(`${what} did not answer within ${Math.round(ms / 1000)} seconds.`)), ms); });
  return Promise.race([p, guard]).finally(() => clearTimeout(t));
}

export function replFeedProvider(d: ReplFeedDeps): () => Promise<ReplScreenFeed> {
  const ms = d.timeoutMs ?? 20_000, par = Math.max(1, d.parallel ?? 4);
  const get = (coll: string, id: string): Promise<unknown> => within(Promise.resolve(d.fsDoc(coll, id)), ms, `${coll}/${id}`);

  /** The list of rows (or { s } entries) held in `<coll>/<brand>_<i>` documents, key `r`. Missing chunk = refused. */
  async function chunkRows(coll: string, brand: string, chunks: number): Promise<any[]> {
    if (!Number.isInteger(chunks) || chunks < 1 || chunks > MAX_CHUNKS) throw new Error(`${coll}/${brand}: the chunk count ${String(chunks)} is not usable.`);
    const out: any[][] = new Array(chunks);
    for (let i = 0; i < chunks; i += par) {
      const idx = Array.from({ length: Math.min(par, chunks - i) }, (_, j) => i + j);
      const got = await Promise.all(idx.map(k => get(coll, `${brand}_${k}`)));
      got.forEach((doc, j) => {
        if (!isObj(doc) || !Array.isArray(doc.r)) throw new Error(`${coll}/${brand}_${idx[j]} is missing or not a list of rows.`);
        out[idx[j]] = doc.r;
      });
    }
    return out.flat();
  }

  async function brandSnapshot(brand: string) {
    const meta = await get('repl', brand);
    if (meta == null) return null;                                     // that brand has no snapshot (the page skips it too)
    if (!isObj(meta)) throw new Error(`repl/${brand} is not a snapshot header.`);
    const chunks = Number(meta.chunks) || 0;
    let rows: any[];
    if (chunks) rows = await chunkRows('replrows', brand, chunks);
    else if (Array.isArray(meta.rows)) rows = meta.rows;               // written before chunking
    else throw new Error(`repl/${brand} has neither chunks nor rows.`);
    if (typeof meta.n === 'number' && rows.length !== meta.n) throw new Error(`repl/${brand}: the header says ${meta.n} rows but ${rows.length} were found (the snapshot is being written — try again shortly).`);
    return { rows, recCols: Array.isArray(meta.recCols) ? meta.recCols : [], catalogSkus: Array.isArray(meta.catalogSkus) ? meta.catalogSkus : [], at: (meta.at ?? null) as any };
  }

  async function usListings(): Promise<string[] | null> {
    try {
      const found = new Set<string>();
      for (const b of BRANDS) {
        const meta = await get('health', b);
        if (!isObj(meta)) continue;
        const chunks = Number(meta.chunks) || 0;
        const list = chunks ? await chunkRows('healthrows', b, chunks) : (Array.isArray(meta.rows) ? meta.rows : []);
        for (const x of list) if (x && x.s) found.add(String(x.s).trim().toUpperCase());
      }
      return found.size ? [...found] : null;                           // nothing known → the read hides nothing
    } catch { return null; }
  }

  return async function feed(): Promise<ReplScreenFeed> {
    const [sp, cpc] = await Promise.all(BRANDS.map(brandSnapshot));
    if (!sp && !cpc) throw new Error('There is no replenishment snapshot for either brand.');
    const ps = await get('repl', 'prodstatus');
    if (ps != null && !isObj(ps)) throw new Error('repl/prodstatus (the typed notes) is not readable.');
    const x: Doc = ps ?? {};
    let projOverride: Doc = isObj(x.projOverride) ? x.projOverride : {};
    try {
      const pv = await get('repl', 'projoverride');
      if (isObj(pv) && isObj(pv.map)) projOverride = Object.assign({}, projOverride, pv.map);
    } catch { /* the page's own fallback: the older field stands */ }
    return {
      snapshot: { SP: sp, CPC: cpc },
      statusOverride: isObj(x.statusOverride) ? x.statusOverride : {},
      disc: isObj(x.disc) ? x.disc : {},
      projOverride,
      hidden: isObj(x.hidden) ? x.hidden : {},
      usSkus: await usListings(),
    };
  };
}
