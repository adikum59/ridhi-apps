/* Dry mode of the inventory snapshot: what the new rows would be, next to what the store holds now (store.getStock). Pure; writes nothing.
 * Time-dependent figures (Yesterday, Today, Last N Days, DoS, Qty) differ a little from a copy built hours ago: that is why the report
 * names the COLUMNS that differ (with how many SKUs differ in each), most frequent first, plus a few sample SKUs. */

export type Row = Record<string, unknown>;
export interface StockDiff {
  newRows: number; storedRows: number; same: number; changed: number;
  onlyNewCount: number; onlyStoredCount: number; onlyNew: string[]; onlyStored: string[];
  /** columns only the new rows have / only the stored rows have (a renamed or missing header shows here) */
  columnsOnlyNew: string[]; columnsOnlyStored: string[];
  byColumn: Record<string, number>;
  samples: { sku: string; columns: string[] }[];
}

/** Compare two cells: nothing = '' = missing; a number equals its text; everything else by its text. */
export function normCell(v: unknown): string | number {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number') return Number.isFinite(v) ? v : String(v);
  if (typeof v === 'string') { const t = v.trim(); return t !== '' && Number.isFinite(Number(t)) ? Number(t) : v; }
  return JSON.stringify(v);
}
const sameCell = (a: unknown, b: unknown) => normCell(a) === normCell(b);

export function compareStock(next: readonly Row[], stored: readonly Row[], sampleMax = 10, listMax = 25): StockDiff {
  const sMap = new Map<string, Row>();
  for (const r of stored) { const k = String(r?.SKU ?? ''); if (k && !sMap.has(k)) sMap.set(k, r); }
  const used = new Set<string>(), onlyNew: string[] = [], samples: { sku: string; columns: string[] }[] = [];
  const byColumn: Record<string, number> = {}, newCols = new Set<string>(), oldCols = new Set<string>();
  let same = 0, changed = 0;
  for (const r of stored) for (const c of Object.keys(r || {})) oldCols.add(c);
  for (const r of next) {
    for (const c of Object.keys(r)) newCols.add(c);
    const k = String(r.SKU), o = sMap.get(k);
    if (!o) { onlyNew.push(k); continue; }
    used.add(k);
    const cols = [...new Set([...Object.keys(r), ...Object.keys(o)])].filter(c => !sameCell(r[c], o[c]));
    if (!cols.length) { same++; continue; }
    changed++;
    for (const c of cols) byColumn[c] = (byColumn[c] || 0) + 1;
    if (samples.length < sampleMax) samples.push({ sku: k, columns: cols.slice(0, 12) });
  }
  const onlyStored = [...sMap.keys()].filter(k => !used.has(k));
  return {
    newRows: next.length, storedRows: stored.length, same, changed,
    onlyNewCount: onlyNew.length, onlyStoredCount: onlyStored.length, onlyNew: onlyNew.slice(0, listMax), onlyStored: onlyStored.slice(0, listMax),
    columnsOnlyNew: [...newCols].filter(c => !oldCols.has(c)).slice(0, listMax), columnsOnlyStored: stored.length ? [...oldCols].filter(c => !newCols.has(c)).slice(0, listMax) : [],
    byColumn: Object.fromEntries(Object.entries(byColumn).sort((a, b) => b[1] - a[1]).slice(0, 30)), samples,
  };
}
