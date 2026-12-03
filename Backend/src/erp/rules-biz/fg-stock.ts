/**
 * FG stock: finished-goods stock worked out from the FG ledger (RTDB pt_fgiLedger, mirrored to stock.fg_ledger).
 * Pure copy of the page rule in Replenish-App/src/app/inventory/finished-goods.js (fgiNum, fgiStock, fgiOf,
 * indiaFromFg, fgiPending). The answer must equal the page's exactly, so the odd bits are kept on purpose:
 *  - no rounding or floor on current (it can be negative or a fraction);
 *  - marker rows and reversed transfers still count as moves;
 *  - FBA_RETURN lowers issued and fba (the SQL view stock.moves counts it as plus stock: same net);
 *  - a confirmed TRANSFER_IN counts as received (the SQL view leaves it out: that is the real difference).
 * QC issuance (pt_qcIssuance) is a separate count of alteration pieces and is NOT FG stock.
 */

export type FgRow = {
  sku?: unknown;
  qty?: unknown;
  txnType?: unknown;
  createdAt?: unknown;
  confirmed?: unknown;
  reversed?: unknown;
};

export type FgBucket = {
  sku: string;
  opening: number;
  pending: number;
  received: number;
  issued: number;
  fba: number;
  moves: number;
  last: string;
  current: number;
};

export type FgLookup = { current: number; pending: number; opening: number; received: number; issued: number; fba: number };

/** [sellable, pieces, recorded pack (0 when none), ''] — the page's India row. */
export type FgIndiaRow = [number, number, number, string];

/** SKU key, same as obUC in core/gates.js: trimmed, upper case; '' means "no SKU". */
export function fgKey(sku: unknown): string {
  return String(sku ?? '').trim().toUpperCase();
}

/** Same as fgiNum: parseFloat, 0 when not finite. "12abc" -> 12, "" / null -> 0. */
export function fgNum(v: unknown): number {
  const n = parseFloat(v as string);
  return Number.isFinite(n) ? n : 0;
}

function rowsOf(rows: unknown): FgRow[] {
  if (Array.isArray(rows)) return rows.filter((r): r is FgRow => !!r && typeof r === 'object');
  if (rows && typeof rows === 'object') return Object.values(rows as Record<string, unknown>).filter((r): r is FgRow => !!r && typeof r === 'object');
  return [];
}

/** Every SKU the ledger has touched and what it adds up to (fgiStock). Bad input gives an empty map. */
export function fgStock(rows: unknown): Map<string, FgBucket> {
  const by = new Map<string, FgBucket>();
  const get = (sku: string): FgBucket => {
    let b = by.get(sku);
    if (!b) { b = { sku, opening: 0, pending: 0, received: 0, issued: 0, fba: 0, moves: 0, last: '', current: 0 }; by.set(sku, b); }
    return b;
  };
  const list = rowsOf(rows).slice()
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  for (const r of list) {
    const sku = fgKey(r.sku); if (!sku) continue;
    const b = get(sku); b.moves++; b.last = (r.createdAt || b.last) as string;
    const q = fgNum(r.qty);
    const t = r.txnType;
    if (t === 'OPENING') b.opening += q;
    else if (t === 'RECEIVE') b.received += q;
    else if (t === 'TRANSFER_IN') {
      if (r.reversed === true) continue;
      if (r.confirmed === true) b.received += q; else b.pending += q;
    } else if (t === 'ISSUE') b.issued += q;
    else if (t === 'FBA') { b.issued += q; b.fba += q; }
    else if (t === 'FBA_RETURN') { b.issued -= q; b.fba -= q; }
    // RECEIPT_CONFIRM, RETURN_TO_PRESS and unknown types are markers: nothing.
  }
  by.forEach(b => { b.current = b.opening + b.received - b.issued; });
  return by;
}

/** fgiOf: the bucket for one SKU, or zeros when the SKU has no rows. */
export function fgOf(stock: Map<string, FgBucket>, sku: unknown): FgBucket | FgLookup {
  return stock.get(fgKey(sku)) || { current: 0, pending: 0, opening: 0, received: 0, issued: 0, fba: 0 };
}

/** The pack the Master Database records (packOf, non-digits stripped), 0 when none. */
export function fgRecordedPack(packOf: unknown): number {
  return parseInt(String(packOf ?? '').replace(/[^0-9]/g, ''), 10) || 0;
}

/**
 * indiaFromFg: sku -> [sellable, pieces, recorded pack, ''].
 * packOf(sku) gives the Master Database packOf value; pcsPerPack(sku) is the app's fallback rule (obPcsPerPack).
 * A lookup that throws or returns junk falls back safely, ending at pack 1.
 */
export function fgIndia(
  stock: Map<string, FgBucket>,
  packOf: (sku: string) => unknown = () => '',
  pcsPerPack: (sku: string) => unknown = () => 0,
): Record<string, FgIndiaRow> {
  const d: Record<string, FgIndiaRow> = {};
  stock.forEach((b, sku) => {
    const pieces = Math.max(0, Math.round(b.current));
    let rec = 0, alt = 0;
    try { rec = fgRecordedPack(packOf(sku)); } catch { rec = 0; }
    try { const a = Number(pcsPerPack(sku)); alt = Number.isFinite(a) ? a : 0; } catch { alt = 0; }
    const pack = rec || alt || 1;
    d[sku] = [Math.floor(pieces / pack), pieces, rec, ''];
  });
  return d;
}

/** fgiPending: TRANSFER_IN rows not confirmed and not reversed. */
export function fgPending(rows: unknown): FgRow[] {
  return rowsOf(rows).filter(r => r.txnType === 'TRANSFER_IN' && r.confirmed !== true && r.reversed !== true);
}
