/* ACTION · CUSTOM SKUs — new items from a B2B / Online order, and custom-order codes onto real SKUs (9 Dec, orders phase).
 *
 * Pages: Replenish-App/src/app/orders/raise-sales-order.js (soB2BMint, the two "NEW B2B / ONLINE ITEMS go on the Custom SKUs list" blocks in
 * soFormSave) and Replenish-App/src/app/orders/custom-order-skus.js (custFixPlan, custFixRun, custMergePaths, custNewMasterRec, mdbRenamePaths).
 * Today the browser mints the code from ITS copy of the master, reads each Custom SKUs record one by one, and writes with ptPatch; the sheet fix
 * builds its whole plan from registers the page happens to have loaded. Here, as the signed-in person, in ONE transaction each:
 *
 *   newItems  (B2B / ONL order, after or before the order itself is saved)
 *             - a B2B line with an item name and a quantity but NO code is given one: <brand initials, up to 4>-CUST-<yymmdd India>-<nn>, the next free
 *               number read from the master, the Custom SKUs list and the Job Work registers UNDER THE SAME LOCK as the Job Work custom issue
 *               ('jw-custom-sku'), so the two cannot hand out one code twice; a repeat of the same request gets the same codes back
 *             - every code the master does not have goes on the Custom SKUs list ONCE, with what the buyer said (B2B) or what its look-alikes say
 *               (Online); one already on the list is left as it is — somebody may have completed it (created only if absent: compare-and-set)
 *             - the same refusals as the order save: a B2B line cannot be negative; a code with . $ # [ ] / in it cannot be a key
 *   fix       (a sheet of Custom SKU -> real SKU) the plan is worked out HERE from the master and the registers, not from the page's copy:
 *               the real SKU is in the master  -> MERGE: every register row moves to it (the old code stays on the row as skuWas); the custom master
 *                                                 row stays, marked mergedInto
 *               it is not, and the custom code has a master row -> RENAME: the master row becomes the new code (renamedFrom kept) and everything
 *                                                 that points at it moves, the priority tag too
 *               it is not, and no master row -> the new SKU is ADDED to the master from what was made on the custom code (article, subtype, size
 *                                                 from the first Job Work row), the rest from a master SKU of the same article, subtype and size
 *             all of it in ONE write, or none; one bad row refuses the whole sheet, said by row. A repeat of a sheet that went through writes nothing
 *             (read from the data: renamedFrom / mergedInto / createdFrom already say so). "preview" answers what would move and writes nothing.
 * Rights: newItems — admin or the Sales Orders screen ('so'); fix — admin or "Can edit the master database" (mdbEdit), as the page's mdbCanEdit.
 *         Never a vendor.
 * LOOKUP (optional dep, refused in words when not given): guessOf — the page's soGuessOf (skuLookalike + ptCustomPrefixArt), for an ONLINE item.
 *
 * NOT PORTED / said plainly: the order itself (its own action; this one never reads or writes pt_salesOrders except to move a SKU in its lines);
 * the picture kept from a B2B sheet (Firestore b2bimg, not the ERP data); the other places that put a record on the Custom SKUs list — the Shopify
 * buckets and returns, the reserve screen and the Job Work custom issue (job-work-custom.ts). pt_baseDone (completed Job Work) is not moved by the
 * page's sheet fix either, so it is not moved here. Changes against the page: a sheet row repeated for one custom code, a merge that moves nothing,
 * and a custom code already merged into another are refused (the page let them through silently); at most 200 rows per sheet (the page's own
 * rename limit) so the write stays all-or-nothing; rows are addressed by their record key; a master row copied for a new SKU does not carry the
 * sibling's rename / merge stamps. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey } from './tx-kit.ts';
import type { Tx } from './tx-kit.ts';
import { MDB_NO_EDIT } from './master-database.ts';

export const CSK_NO_SO = 'Putting new items on the Custom SKUs list needs the Sales Orders screen. Ask an admin to open it for your account.';
export const CSK_MAX_ROWS = 200;
export interface CskPerms { admin?: boolean; vendor?: boolean; mdbEdit?: boolean; tabs?: string[]; replTabs?: string[] }
export interface CskGuess { articleType?: string; subtype?: string; color?: string; size?: string }
export interface CskDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<CskPerms | null>;
  now: () => number;
  /** the page's soGuessOf: what a SKU the master lacks probably is, from the master SKUs it looks like */
  guessOf?: (sql: Sql, sku: string) => Promise<CskGuess | null>;
}
export interface CskLine { sku?: string; qty?: number | string; brand?: string; img?: string; itemName?: string; color?: string; size?: string; label?: string; material?: string; customization?: string }
export interface CskFixRow { from: string; to: string; brand?: string }
export interface CskInput { requestId: string; op: 'newItems' | 'fix'; channel?: string; orderId?: string; lines?: CskLine[]; rows?: CskFixRow[]; preview?: boolean }

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const norm = (v: unknown) => s(v).toLowerCase();
const nf = (n: number) => Number(n).toLocaleString('en-IN');
const ist = (ms: number) => new Date(ms + 5.5 * 3600_000);
const CUST_RE = /-CUST-/i;
const KEY_BAD = /[.$#\[\]\/]/;
type Row = [string, any];
const entriesOf = (v: any): Row[] => (v && typeof v === 'object' ? Object.entries(v) : []).filter(([, r]) => r && typeof r === 'object') as Row[];
const hasTab = (p: CskPerms, t: string) => ([] as string[]).concat(p.tabs || [], p.replTabs || []).includes(t);
const maySo = (p: CskPerms | null) => !!p && !p.vendor && (p.admin === true || hasTab(p, 'so'));
const mayFix = (p: CskPerms | null) => !!p && !p.vendor && (p.admin === true || p.mdbEdit === true);

/** The page's soIsB2B / soIsOnl: B2B and ONL (the Online channel's code) are the only channels that put new items on the list. */
export const cskChannel = (c: unknown) => { const u = uc(c); return u === 'B2B' ? 'B2B' : u === 'ONL' ? 'ONL' : ''; };

/** The brand's initials for a B2B code (soB2BMint): the first letters when there are several words, else the word; up to four; "B2B" when none. */
export function b2bPrefix(brand: unknown): string {
  const words = s(brand).toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words.map(w => w[0]).join('') : (words[0] || '')).slice(0, 4) || 'B2B';
}
/** The next free <prefix>-CUST-<tag>-<nn> against every code in `used` (the page: the highest number plus one, then the first not taken). */
export function mintB2B(brand: unknown, tag: string, used: Set<string>): string {
  const pre = b2bPrefix(brand) + '-CUST-' + tag + '-';
  let n = 1;
  used.forEach(x => { if (x.indexOf(pre) === 0) { const k = parseInt(x.slice(pre.length), 10); if (k >= n) n = k + 1; } });
  let sku: string;
  do { sku = pre + String(n).padStart(2, '0'); n++; } while (used.has(sku));
  return sku;
}
/** The page's ptTcCutReq: only a ruffle or scallop tablecloth is cut from running fabric; an embroidery article is never cut; null for anything else. */
export function tcCutReq(articleType: unknown, subtype: unknown): boolean | null {
  const t = s(articleType) + ' ' + s(subtype);
  if (/embroid/i.test(t)) return false;
  if (!/table\s*cloth/i.test(t)) return null;
  return /ruffle|scallop/i.test(t);
}

export function checkCsk(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (x.op !== 'newItems' && x.op !== 'fix') return 'Say what to do: put new order items on the Custom SKUs list, or move custom-order codes onto real SKUs.';
  const long = (o: any) => Object.values(o).some(f => typeof f === 'string' && f.length > 500);
  if (x.op === 'newItems') {
    if (!cskChannel(x.channel)) return 'Only a B2B or an Online order puts new items on the Custom SKUs list.';
    const id = s(x.orderId);
    if (!id) return 'Which order are these items from? (orderId)';
    if (id.length > 100 || id.includes('/')) return 'That order number is not valid.';
    if (!Array.isArray(x.lines) || !x.lines.length) return 'There are no order lines.';
    if (x.lines.length > 500) return 'That is too many lines for one order.';
    for (const l of x.lines) {
      if (!l || typeof l !== 'object' || Array.isArray(l)) return 'A line is not valid.';
      if (long(l)) return 'A box is too long.';
      if (l.qty != null && s(l.qty) !== '' && !Number.isFinite(Number(l.qty))) return `Quantity "${s(l.qty)}" is not a number.`;
    }
    return '';
  }
  if (!Array.isArray(x.rows) || !x.rows.length) return 'Upload the filled sheet first.';
  if (x.rows.length > CSK_MAX_ROWS) return `${nf(x.rows.length)} rows in one sheet is too many to write as a single all-or-nothing update. Split it into sheets of ${nf(CSK_MAX_ROWS)} or fewer.`;
  for (const r of x.rows) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return 'A row of the sheet is not valid.';
    if (long(r)) return 'A box is too long.';
  }
  return '';
}

/* ===================== NEW ITEMS FROM AN ORDER ===================== */

async function newItems(email: string, x: CskInput, d: CskDeps, nowMs: number): Promise<any> {
  const channel = cskChannel(x.channel), b2b = channel === 'B2B', orderId = s(x.orderId);
  const nowIso = new Date(nowMs).toISOString(), d6 = ist(nowMs).toISOString().slice(2, 10).replace(/-/g, ''), rk = requestKey(email, 'custom-skus', x.requestId);
  const lines = (x.lines as CskLine[]).map(l => ({ sku: uc(l.sku), qty: parseFloat(s(l.qty)) || 0, brand: s(l.brand), img: s(l.img), itemName: s(l.itemName),
    color: s(l.color), size: s(l.size), label: s(l.label), material: s(l.material), customization: s(l.customization) }));

  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('jw-custom-sku');   // the same lock as the Job Work custom issue: one person at a time reads the numbers and takes the next
    const master = entriesOf(await t.get('pt_masterDB')).map(([, r]) => r).filter(r => r.sku);
    const customRows = entriesOf(await t.get('pt_customSkus')).filter(([, r]) => r.sku);
    const known = new Set(master.map(r => uc(r.sku)));
    const customBySku = new Map(customRows.map(([, r]) => [uc(r.sku), r] as [string, any]));

    // 1 · a B2B line with no code is given one (soFormSave); a repeat of this request gets its earlier codes back
    const minted: { index: number; sku: string }[] = [];
    if (b2b) {
      const used = new Set<string>([...known, ...customBySku.keys()]);
      const base = [...entriesOf(await t.get('pt_baseData')), ...entriesOf(await t.get('pt_baseDone'))];
      base.forEach(([, r]) => { if (r.sku) used.add(uc(r.sku)); });
      lines.forEach(l => { if (l.sku) used.add(l.sku); });
      lines.forEach((l, i) => {
        if (l.sku || !l.itemName || !(l.qty > 0)) return;
        const ref = rk + ':' + i, earlier = customRows.find(([, r]) => r.mintRef === ref);
        l.sku = earlier ? uc(earlier[1].sku) : mintB2B(l.brand, d6, used);
        used.add(l.sku);
        minted.push({ index: i, sku: l.sku });
      });
    }

    // 2 · the lines that count: a code and a quantity that is not zero
    const live = lines.map((l, index) => ({ ...l, index })).filter(l => l.sku && l.qty !== 0);
    if (b2b && live.some(l => l.qty < 0)) throw new Error('A B2B line is a quantity to make — it cannot be negative.');
    const unwritable = [...new Set(live.filter(l => KEY_BAD.test(l.sku) || l.sku.length > 100).map(l => l.sku))];
    if (unwritable.length) throw new Error(`These SKUs contain a character the production database cannot use in a key: ${unwritable.join(', ')}.`);

    // 3 · the codes the master does not have, once each; the first line that names one describes it
    const fresh = new Map<string, (typeof live)[number]>();
    live.forEach(l => { if (!known.has(l.sku) && !fresh.has(l.sku)) fresh.set(l.sku, l); });
    const articles = new Map<string, string>();
    master.forEach(m => { if (m.articleType) articles.set(norm(m.articleType), s(m.articleType)); });
    if (!b2b && fresh.size && !d.guessOf) throw new Error('What a new online item looks like cannot be worked out on this server yet, so it cannot be put on the Custom SKUs list here — nothing was saved.');

    const added: string[] = [], kept: string[] = [];
    for (const [sku, l] of fresh) {
      const was = customBySku.get(sku);
      if (was && Object.keys(was).length) { kept.push(sku); continue; }
      let rec: any;
      if (b2b) {
        const art = articles.get(norm(l.itemName)) || '', cut = tcCutReq(art || l.itemName, l.itemName);
        rec = { sku, articleType: art, subtype: '', color: l.color, size: l.size, brand: l.brand, packOf: '', fabric: '', cuttingRequired: cut == null ? true : cut, consumption: 0,
          isZip: false, chainLength: null, zipQty: null, isRuffle: false, ruffleMeters: null, ruffleFabric: '', fillerFabricRequired: false, standardFillingQty: null,
          inventoryValuationPrice: 0, imageUrl: l.img, isCustom: true, fromB2B: true, b2bOrder: orderId, shopName: l.itemName, material: l.material,
          label: l.label, customization: l.customization, addedBy: email, addedAt: nowIso };
      } else {
        const g = (await d.guessOf!(sql, sku)) || {};
        rec = { sku, articleType: s(g.articleType), subtype: s(g.subtype), color: s(g.color), size: s(g.size), brand: '', packOf: '', fabric: '', cuttingRequired: true, consumption: 0,
          isZip: false, chainLength: null, zipQty: null, isRuffle: false, ruffleMeters: null, ruffleFabric: '', fillerFabricRequired: false, standardFillingQty: null,
          inventoryValuationPrice: 0, imageUrl: '', isCustom: true, fromOnline: true, onlineOrder: orderId, addedBy: email, addedAt: nowIso };
      }
      const m = minted.find(z => z.sku === sku);
      if (m) rec.mintRef = rk + ':' + m.index;
      // created only if absent: somebody who completed this entry between the read and now is not written over
      if ((await t.cas('pt_customSkus/' + sku, null, rec)) === '') added.push(sku); else kept.push(sku);
    }
    return { ok: true, repeat: added.length === 0, added, kept, inMaster: [...new Set(live.filter(l => known.has(l.sku)).map(l => l.sku))],
      lines: lines.map((l, index) => ({ index, sku: l.sku, minted: minted.some(m => m.index === index) })) };
  }, email);
}

/* ===================== CUSTOM CODES ONTO REAL SKUs ===================== */

const FLAT: string[] = ['pt_baseData', 'pt_cuttingData', 'pt_pressInventory', 'pt_qcChecks', 'pt_qcIssuance', 'pt_fgiLedger', 'pt_accLedger'];
const rowsOf = async (t: Tx, path: string, sku: string): Promise<Row[]> => entriesOf(await t.get(path, 'sku', sku)).filter(([, r]) => uc(r.sku) === sku);
const linesOf = (o: any): Row[] => (Array.isArray(o && o.lines) ? o.lines.map((l: any, i: number) => [String(i), l]) : Object.entries((o && o.lines) || {})).filter(([, l]: any) => l && typeof l === 'object') as Row[];

interface Move { from: string; to: string; kind: 'merge' | 'rename' | 'create'; brand?: string; art?: any }

async function fix(email: string, x: CskInput, d: CskDeps, nowMs: number): Promise<any> {
  const nowIso = new Date(nowMs).toISOString(), rk = requestKey(email, 'custom-skus', x.requestId);
  const rows = x.rows as CskFixRow[];
  const pairs = rows.map(r => ({ from: uc(r.from), to: uc(r.to), brand: s(r.brand) }));

  return d.tx(async sql => {
    const t = txKit(sql);
    // one at a time per SKU, in one order, so two sheets cannot take each other's codes (the master editor takes the same locks)
    if (!x.preview) for (const k of [...new Set(pairs.flatMap(p => [p.from, p.to]).filter(Boolean))].sort()) await t.lock('mdb-sku:' + k);
    const mdb = entriesOf(await t.get('pt_masterDB')).filter(([, r]) => r.sku);
    const bySku = new Map<string, Row[]>();
    mdb.forEach(e => { const k = uc(e[1].sku); (bySku.get(k) || bySku.set(k, []).get(k)!).push(e); });

    // ---- the plan (custFixPlan), from the master as it is now ----
    const errs: string[] = [], seenTo = new Map<string, string>(), seenFrom = new Map<string, number>(), moves: Move[] = [];
    let done = 0;
    for (let i = 0; i < pairs.length; i++) {
      const { from, to, brand } = pairs[i], at = 'Row ' + (i + 2) + ': ';
      if (!from || !to) continue;                    // a blank row is skipped, as on the page
      if (!CUST_RE.test(from)) { errs.push(at + from + ' is not a custom-order code.'); continue; }
      if (CUST_RE.test(to)) { errs.push(at + to + ' is itself a custom-order code — give the real SKU.'); continue; }
      if (from === to) continue;
      if (KEY_BAD.test(to) || to.length > 100) { errs.push(`${at}${to} has a character the production database cannot use in a key.`); continue; }
      if (seenFrom.has(from)) { errs.push(`${at}${from} is on the sheet twice (also row ${seenFrom.get(from)! + 2}).`); continue; }
      seenFrom.set(from, i);
      const fromRows = bySku.get(from) || [], toRows = bySku.get(to) || [];
      if (fromRows.some(([, m]) => uc(m.mergedInto) === to) || toRows.some(([, m]) => uc(m.renamedFrom) === from || uc(m.createdFrom) === from)) { done++; continue; }   // a sheet that already went through
      const into = fromRows.map(([, m]) => uc(m.mergedInto)).find(Boolean);
      if (into) { errs.push(`${at}${from} was already merged into ${into}.`); continue; }
      if (toRows.length) { moves.push({ from, to, kind: 'merge' }); continue; }
      if (seenTo.has(to)) { moves.push({ from, to, kind: 'merge' }); continue; }   // two custom codes onto one new code: the first becomes it, the rest merge into it
      if (!fromRows.length) {
        // no master row to rename: the new SKU is ADDED to the master from what was made on the custom code
        const b = (await rowsOf(t, 'pt_baseData', from)).map(([, r]) => r).find(r => s(r.articleType) || s(r.subtype ?? r.articleSubtype) || s(r.size)) || {};
        const art = { articleType: s(b.articleType), subtype: s(b.subtype ?? b.articleSubtype), color: s(b.color), size: s(b.size) };
        if (!art.articleType || !art.subtype || !art.size) { errs.push(`${at}${from} has no article, subtype and size to build ${to} from.`); continue; }
        seenTo.set(to, from); moves.push({ from, to, kind: 'create', brand, art });
        continue;
      }
      seenTo.set(to, from); moves.push({ from, to, kind: 'rename' });
    }
    if (errs.length) throw new Error('Nothing was changed. ' + errs.slice(0, 8).join(' ') + (errs.length > 8 ? ` …and ${nf(errs.length - 8)} more.` : ''));
    if (!moves.length) {
      if (done) return { ok: true, repeat: true, merged: 0, renamed: 0, created: 0, refs: 0, alreadyDone: done };
      throw new Error('That sheet has no rows to change — type a New SKU against a Custom SKU.');
    }

    // ---- what each move touches (custMergePaths / mdbRenamePaths / custNewMasterRec), as field writes, never a whole row ----
    const put = (p: string, v: unknown) => ({ k: 'put', p, v, t: nowIso });
    const writes: object[] = [], refsBy = new Map<string, number>(), to = new Map(moves.map(m => [m.from, m.to]));
    const bump = (from: string) => refsBy.set(from, (refsBy.get(from) || 0) + 1);
    const created: string[] = [];
    for (const m of moves) {
      const was = m.kind !== 'rename';                           // a merge keeps the old code on the row (skuWas); a rename does not (except the order book)
      const regs = m.kind === 'rename' ? [...FLAT, 'pt_customSkus'] : FLAT;
      for (const path of regs) for (const [k] of await rowsOf(t, path, m.from)) { writes.push(put(`${path}/${k}/sku`, m.to)); if (was) writes.push(put(`${path}/${k}/skuWas`, m.from)); bump(m.from); }
      for (const [k] of await rowsOf(t, 'pt_orderBook', m.from)) { writes.push(put(`pt_orderBook/${k}/sku`, m.to), put(`pt_orderBook/${k}/skuWas`, m.from)); bump(m.from); }
      for (const [k] of bySku.get(m.from) || []) {
        if (m.kind === 'rename') writes.push(put(`pt_masterDB/${k}/sku`, m.to), put(`pt_masterDB/${k}/renamedFrom`, m.from), put(`pt_masterDB/${k}/renamedAt`, nowIso), put(`pt_masterDB/${k}/renamedBy`, email));
        else writes.push(put(`pt_masterDB/${k}/mergedInto`, m.to), put(`pt_masterDB/${k}/mergedAt`, nowIso), put(`pt_masterDB/${k}/mergedBy`, email));
        bump(m.from);
      }
      if (m.kind === 'rename') {
        const pri = await t.get('pt_skuPriority/' + m.from);   // the priority list is keyed BY the SKU: the new key is written, the old one removed
        if (pri != null) writes.push(put('pt_skuPriority/' + m.to, pri), put('pt_skuPriority/' + m.from, null));
      }
      if (m.kind === 'create') {
        const key = 'mdb_' + rk + '_c' + String(created.length).padStart(3, '0'), a = m.art;
        if (await t.get('pt_masterDB/' + key)) continue;       // (cannot happen in one request; a guard against writing over a record)
        const sib = mdb.map(e => e[1]).find(r => !CUST_RE.test(s(r.sku)) && norm(r.articleType) === norm(a.articleType) && norm(r.subtype) === norm(a.subtype) && norm(r.size) === norm(a.size));
        const rec: any = sib ? { ...sib } : { cuttingRequired: true };
        for (const f of ['_key', 'asin', 'parentAsin', 'renamedFrom', 'renamedAt', 'renamedBy', 'mergedInto', 'mergedAt', 'mergedBy']) delete rec[f];
        Object.assign(rec, { sku: m.to, articleType: a.articleType, subtype: a.subtype, color: a.color, size: a.size, brand: m.brand || s(rec.brand), imageUrl: '',
          isCustom: false, createdFrom: m.from, createdAt: nowIso, createdBy: email });
        writes.push(put('pt_masterDB/' + key, rec)); created.push(key);
      }
    }
    // the lines inside sales orders and vendor orders: each addressed by its own place, read from the data
    for (const [key, o] of entriesOf(await t.get('pt_salesOrders')))
      for (const [i, l] of linesOf(o)) { const n = to.get(uc(l.sku)); if (n) { writes.push(put(`pt_salesOrders/${key}/lines/${i}/sku`, n)); bump(uc(l.sku)); } }
    for (const [code, orders] of entriesOf(await t.get('pt_vendorOrders')))
      for (const [oid, o] of entriesOf(orders))
        for (const [i, l] of linesOf(o)) { const n = to.get(uc(l.sku)); if (n) { writes.push(put(`pt_vendorOrders/${code}/${oid}/lines/${i}/sku`, n)); bump(uc(l.sku)); } }

    const idle = moves.filter(m => m.kind === 'merge' && !refsBy.get(m.from));
    if (idle.length) throw new Error('Nothing was changed. ' + idle.slice(0, 8).map(m => `${m.from} is not used anywhere — no master row and no register row — so there is nothing to move onto ${m.to}. Check the code.`).join(' '));

    const sum = { merged: moves.filter(m => m.kind === 'merge').length, renamed: moves.filter(m => m.kind === 'rename').length, created: created.length,
      refs: [...refsBy.values()].reduce((a, b) => a + b, 0), alreadyDone: done };
    if (x.preview === true) return { ok: true, preview: true, repeat: false, ...sum };
    await t.save(writes, 'server · custom SKUs fix');
    return { ok: true, repeat: false, ...sum };
  }, email);
}

export async function customSkus(email: string, x: CskInput, d: CskDeps): Promise<any> {
  const bad = checkCsk(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (x.op === 'fix') { if (!mayFix(p)) throw new Error(MDB_NO_EDIT); }
  else if (!maySo(p)) throw new Error(CSK_NO_SO);
  return x.op === 'fix' ? fix(email, x, d, d.now()) : newItems(email, x, d, d.now());
}
