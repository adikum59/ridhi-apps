/* ACTION · RENAME / MERGE A SKU (9 Dec, masters phase, rename group).
 *
 * Page: Replenish-App/src/app/orders/custom-order-skus.js (mdbRenamePlan, mdbRenamePaths, mdbRenameRun, mdbRenameWhyBad — the "Change a SKU code"
 * dialog, single or a file of up to 200; custFixPlan, custMergePaths, custFixRun — custom-order codes onto real SKUs). The comment on the page
 * (master-database-edit.js) says why: the code lives in many registers, so a rename must rewrite ALL of them or none — a half rename counts one
 * product under two codes with nothing to say so. Today the page builds one multi-path patch from what it has loaded; here, as the signed-in
 * person, in ONE transaction, under a lock on every SKU named ('mdb-sku:<SKU>', the same lock add / edit / delete take):
 *   rename  old → new for each pair. The same checks as the page, and the page's wording: both codes needed; not the same; the old one is in
 *           the master; a code renamed twice, or given to two products ("that is a merge, not a rename"), is refused; a new code that
 *           already exists in the master is refused (unless that row is itself moving away in the same file); a chain (A → B while B is
 *           itself renamed) is refused — "do it in two passes"; more than 200 pairs is refused. ONE bad pair refuses the whole file.
 *           Rewrites: the master row (sku, renamedFrom, renamedAt, renamedBy), Job Work (pt_baseData, pt_baseDone), Cutting, Press, QC checks and
 *           issuance, finished-goods ledger, accessory ledger, custom SKUs, the Order Book (the old code stays as skuWas — a Shopify order still
 *           names it), the lines inside sales orders and vendor orders, and the priority list (keyed BY the SKU: old key removed, new written).
 *   merge   custom-order code (…-CUST-…) onto a real SKU that EXISTS in the master: every register row moves to it (old code kept as skuWas),
 *           the custom master row stays and is marked mergedInto / mergedAt / mergedBy. The real code must not itself be a custom code; one
 *           custom code is merged once; an already-merged custom code is refused.
 * Safe to repeat: the request key writes a run record (pt_skuRenameRuns/<key>); the same request again finds it and writes nothing.
 * Rights: admin or "Can edit the master database" (mdbEdit). Never a vendor (the page's mdbCanEdit()).
 * NOT ported: the page's third path in the custom-order sheet — a custom code with NO master row, where a brand-new master SKU is built from
 * what was made on it (custNewMasterRec); the screen's in-memory copies (mdbRenameLocal), the picture map and the spreadsheet reading/preview.
 * Differences on purpose: pt_baseDone is rewritten too (the page's rename leaves it, the master delete counts it); a master code that appears on
 * TWO master rows is refused (the page took the first); a code with "/" in it is refused (it becomes a path in the priority list).
 * Flat registers are read by their sku column (as the master delete does), so a row written in another letter case is not found — the page
 * compared case-insensitively on what it had loaded. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey } from './tx-kit.ts';

export const SKU_NO_EDIT = 'Changing a SKU code needs permission. Ask an admin to switch on "Can edit the master database" for your account.';
export const SKU_RENAME_MAX = 200;
export interface SkuPerms { admin?: boolean; vendor?: boolean; mdbEdit?: boolean }
export interface SkuDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<SkuPerms | null>;
  now: () => number;
}
export interface SkuInput { requestId: string; op: 'rename' | 'merge'; pairs: { from: string; to: string }[] }

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const nf = (n: number) => Number(n).toLocaleString('en-US');
const CUST_RE = /-CUST-/i;
const entriesOf = (v: any): [string, any][] => (v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v) : []).filter(([, r]) => r && typeof r === 'object') as [string, any][];
const linesOf = (o: any): any[] => (Array.isArray(o && o.lines) ? o.lines : Object.values((o && o.lines) || {}));
/** the flat registers: [path]. Every row whose sku is the old code gets the new one. */
const FLAT = ['pt_baseData', 'pt_baseDone', 'pt_cuttingData', 'pt_pressInventory', 'pt_qcChecks', 'pt_qcIssuance', 'pt_fgiLedger', 'pt_accLedger'];

export function checkSku(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (x.op !== 'rename' && x.op !== 'merge') return 'Say whether to rename or merge.';
  if (!Array.isArray(x.pairs) || !x.pairs.length) return x.op === 'rename' ? 'Enter both the old and the new SKU, or choose a file.' : 'Upload the filled sheet first.';
  if (x.pairs.length > SKU_RENAME_MAX) return `${nf(x.pairs.length)} renames in one file is too many to write as a single all-or-nothing update. Split it into files of ${nf(SKU_RENAME_MAX)} or fewer.`;
  for (const p of x.pairs) {
    if (!p || typeof p !== 'object') return 'A pair is missing.';
    if (s(p.from).length > 100 || s(p.to).length > 100) return 'A SKU code is too long.';
  }
  return '';
}

export async function skuRename(email: string, x: SkuInput, d: SkuDeps): Promise<any> {
  const bad = checkSku(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor || !(p.admin === true || p.mdbEdit === true)) throw new Error(SKU_NO_EDIT);
  const nowIso = new Date(d.now()).toISOString();
  const pairs = x.pairs.map(q => ({ from: uc(q.from), to: uc(q.to) }));

  /* the plan's checks, ALL of them, in the page's words — the whole file is refused if any row is bad */
  const errs: string[] = [];
  const froms = new Map<string, number>(), tos = new Map<string, number>();
  const clean: { from: string; to: string }[] = [];
  pairs.forEach((q, i) => {
    const at = 'Row ' + (i + 2) + ': ';
    if (!q.from || !q.to) { errs.push(at + 'Both the old and the new SKU are needed.'); return; }
    if (q.from === q.to) { errs.push(`${at}${q.from}: the two codes are the same.`); return; }
    if (q.to.includes('/') || q.from.includes('/')) { errs.push(`${at}${q.from} → ${q.to}: a SKU code cannot contain "/".`); return; }
    if (froms.has(q.from)) { errs.push(`${at}${q.from} is ${x.op === 'rename' ? 'renamed' : 'merged'} twice (also row ${froms.get(q.from)! + 2}).`); return; }
    if (x.op === 'rename' && tos.has(q.to)) { errs.push(`${at}${q.to} is the new code for two SKUs (also row ${tos.get(q.to)! + 2}) — that is a merge, not a rename.`); return; }
    if (x.op === 'merge') {
      if (!CUST_RE.test(q.from)) { errs.push(`${at}${q.from} is not a custom-order code.`); return; }
      if (CUST_RE.test(q.to)) { errs.push(`${at}${q.to} is itself a custom-order code — give the real SKU.`); return; }
    }
    froms.set(q.from, i); if (x.op === 'rename') tos.set(q.to, i);
    clean.push(q);
  });
  if (errs.length) throw new Error('Nothing was changed. ' + errs.slice(0, 5).join(' ') + (errs.length > 5 ? ` …and ${nf(errs.length - 5)} more.` : ''));

  return d.tx(async sql => {
    const t = txKit(sql);
    const key = 'skuren_' + requestKey(email, 'sku-rename', x.requestId);
    if (await t.get('pt_skuRenameRuns/' + key)) return { ok: true, repeat: true, key, op: x.op, pairs: clean.length, moved: 0 };

    const codes = [...new Set(clean.flatMap(q => [q.from, q.to]))].sort();
    for (const c of codes) await t.lock('mdb-sku:' + c);

    const master = entriesOf(await t.get('pt_masterDB'));
    const rowsOf = (sku: string) => master.filter(([, r]) => uc(r.sku) === sku);
    const problems: string[] = [];
    clean.forEach((q, i) => {
      const at = 'Row ' + (i + 2) + ': ';
      const mine = rowsOf(q.from);
      if (!mine.length && x.op === 'rename') { problems.push(`${at}${q.from} is not in the master database.`); return; }
      if (mine.length > 1) { problems.push(`${at}${q.from} is in the master database ${mine.length} times — remove the double first.`); return; }
      if (x.op === 'rename') {
        if (rowsOf(q.to).length && !froms.has(q.to)) problems.push(`${q.from} → ${q.to}: ${q.to} already exists in the master database.`);
        else if (froms.has(q.to)) problems.push(`${q.from} → ${q.to}: ${q.to} is itself being renamed in this file. Do it in two passes.`);
      } else {
        if (mine[0] && mine[0][1].mergedInto) problems.push(`${at}${q.from} is already merged into ${uc(mine[0][1].mergedInto)}.`);
        if (rowsOf(q.to).length !== 1) problems.push(`${at}${q.to} is not (once) in the master database — a custom code is merged onto a SKU that exists. Rename it instead, or add ${q.to} first.`);
      }
    });
    if (problems.length) throw new Error('Nothing was changed. ' + problems.slice(0, 5).join(' ') + (problems.length > 5 ? ` …and ${nf(problems.length - 5)} more.` : ''));

    const changes: object[] = [];
    let moved = 0;
    const put = (path: string, v: unknown) => changes.push({ k: 'put', p: path, v, t: nowIso });
    const merge = x.op === 'merge';

    for (const q of clean) {
      // the master row
      const mrow = rowsOf(q.from)[0];
      if (!merge) {
        put(`pt_masterDB/${mrow[0]}/sku`, q.to); put(`pt_masterDB/${mrow[0]}/renamedFrom`, q.from);
        put(`pt_masterDB/${mrow[0]}/renamedAt`, nowIso); put(`pt_masterDB/${mrow[0]}/renamedBy`, email);
      } else if (mrow) {
        put(`pt_masterDB/${mrow[0]}/mergedInto`, q.to); put(`pt_masterDB/${mrow[0]}/mergedAt`, nowIso); put(`pt_masterDB/${mrow[0]}/mergedBy`, email);
      }
      // the flat registers
      for (const node of merge ? FLAT : [...FLAT, 'pt_customSkus']) {
        for (const [k, r] of entriesOf(await t.get(node, 'sku', q.from))) {
          if (uc(r.sku) !== q.from) continue;
          put(`${node}/${k}/sku`, q.to); if (merge) put(`${node}/${k}/skuWas`, q.from); moved++;
        }
      }
      // the order book keeps the old code (skuWas): a Shopify order still names it
      for (const [k, r] of entriesOf(await t.get('pt_orderBook', 'sku', q.from))) {
        if (uc(r.sku) !== q.from) continue;
        put(`pt_orderBook/${k}/sku`, q.to); put(`pt_orderBook/${k}/skuWas`, q.from); moved++;
      }
    }

    // lines nested inside sales orders and vendor orders, each by its own index
    const sales = entriesOf(await t.get('pt_salesOrders'));
    const vendor = entriesOf(await t.get('pt_vendorOrders'));
    const to = new Map(clean.map(q => [q.from, q.to]));
    for (const [id, o] of sales) linesOf(o).forEach((l, i) => { const n = l && to.get(uc(l.sku)); if (n) { put(`pt_salesOrders/${id}/lines/${i}/sku`, n); moved++; } });
    for (const [code, orders] of vendor) for (const [id, o] of entriesOf(orders)) linesOf(o).forEach((l, i) => {
      const n = l && to.get(uc(l.sku)); if (n) { put(`pt_vendorOrders/${code}/${id}/lines/${i}/sku`, n); moved++; }
    });

    // the priority list is keyed BY the SKU: the old key goes, a new one is written (rename only — a merged custom code keeps its own)
    if (!merge) for (const q of clean) {
      const pr = await t.get('pt_skuPriority/' + q.from);
      if (pr != null) { put('pt_skuPriority/' + q.to, pr); put('pt_skuPriority/' + q.from, null); }
    }

    put('pt_skuRenameRuns/' + key, { op: x.op, pairs: clean, moved, by: email, at: nowIso });
    // ONE write, inside the transaction: everything changes together or nothing does
    await t.save(changes, 'server · ' + (merge ? 'merge custom SKU' : 'rename SKU'));
    return { ok: true, repeat: false, key, op: x.op, pairs: clean.length, moved };
  }, email);
}
