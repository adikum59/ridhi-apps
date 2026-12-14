/* ACTION · FINISHED GOODS, RELEASE HELD PIECES — an admin lets N pieces held for website orders go to FBA (9 Dec, stock phase part 9).
 *
 * Page: Replenish-App/src/app/inventory/fg-shop-hold.js (fgiReleaseCreate). Pieces that open website orders need cannot go to FBA; an admin
 * may release pieces of one SKU with a reason, and FBA may then take that many more, never more than the stock. A release is a record at
 * pt_fgiSettings/_shopHold/releases/<id> = { sku, pcs, left, reason, by, at }; fba-lists / fba-dispatch / fg-fba-repeat use it up.
 * Here: admin only (never a vendor); the SKU must be one the store has a movement for; whole pieces; a reason; the id comes from the request,
 * so a second press of the same request saves nothing new (the answer says "repeat"). The server stamps who and when.
 * NOT HERE: the held figure itself (what open Shopify orders need, per store) is worked out from Shopify orders and noted by the Shopify tab —
 * that belongs with the Shopify screens (phase 4). */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf } from './tx-kit.ts';

export const REL_PATH = 'pt_fgiSettings/_shopHold/releases';
export const REL_NOT_ADMIN = 'Only an admin can release pieces held for website orders.';
export interface RelDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<{ admin?: boolean; vendor?: boolean } | null>;
  now: () => number;
}
export interface RelInput { requestId: string; sku: string; pieces: number | string; reason: string }

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();

export function checkRelease(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!uc(x.sku)) return 'Pick the SKU to release.';
  if (uc(x.sku).length > 80) return 'That SKU is too long.';
  const n = Number(s(x.pieces));
  if (!s(x.pieces) || !Number.isInteger(n) || n < 1) return `Type how many pieces of ${uc(x.sku)} to release, as a whole number.`;
  if (n > 1_000_000) return 'That is too many pieces.';
  if (!s(x.reason)) return `Say why these pieces of ${uc(x.sku)} can go to FBA.`;
  if (s(x.reason).length > 300) return 'The reason is too long.';
  return '';
}

export async function releaseHeld(email: string, x: RelInput, d: RelDeps): Promise<any> {
  const bad = checkRelease(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor || p.admin !== true) throw new Error(REL_NOT_ADMIN);
  const sku = uc(x.sku), pieces = Number(s(x.pieces)), nowIso = new Date(d.now()).toISOString();
  const id = 'REL-' + requestKey(email, 'fg-release', x.requestId);
  return d.tx(async sql => {
    const t = txKit(sql);
    const had: any = await t.get(REL_PATH + '/' + id);
    if (had && had.sku) return { ok: true, id, repeat: true, sku: uc(had.sku), pieces: Number(had.pcs) };
    const rows = valuesOf(await t.get('pt_fgiLedger', 'sku', sku)).filter((r: any) => r && uc(r.sku) === sku);
    if (!rows.length) throw new Error(`${sku} has no movements in the India Store — check the SKU.`);
    await t.save([{ k: 'put', p: REL_PATH + '/' + id, v: { sku, pcs: pieces, left: pieces, reason: s(x.reason), by: email, at: nowIso }, t: nowIso }], 'server · finished goods release held');
    return { ok: true, id, repeat: false, sku, pieces };
  }, email);
}
