/* ACTION · SHOPIFY LINES, THE FACTORY STEPS AND OPENING PRODUCTION (9 Dec, orders phase). The second half of the Shopify line; the first is
 * shopify-production.ts (the pt_shopProd record: progress, assign, printed, handover, accept, quilt). Five ops:
 *   cut      pieces cut for a Shopify line  → pt_cuttingData/cut_…        page: order-console-table.js spCutReal
 *   issue    pieces to a karigar            → pt_baseData/bd_…            spIssueReal (+ zippers / ruffle cloth through the `materials` dep)
 *   receive  pieces back from a karigar, oldest issue first → pt_baseData/<row>   spReceiveReal (bdApplyRecv)
 *   bulk     one figure per SKU shared across its open Shopify orders, oldest first (shopify/bulk-entry.js spBulkPlan + spBulkApply).
 *            ALL OR NOTHING: every piece goes through the same checks as a single entry, one bad line and nothing is saved; the answer names
 *            every bad line. At most BULK_MAX_ENTRIES SKUs per request. A repeat of the same request writes nothing (marker pt_shopBulkRuns/<id>).
 *   open     production-order sync: Shopify lines that have to be made become order-book rows pt_orderBook/ob_shp_<ORDER>_<SKU> (+ the sales
 *            order pt_salesOrders/<ORDER> and, for a code not catalogued, pt_customSkus/<SKU>)   shopify/production-bucket.js shpBucketRun,
 *            orders-to-make.js shpPlanOrder, bucket-excel.js shpSyncOrder, returns.js srSendRep (a replacement made in production)
 * WHAT THE SERVER CANNOT KNOW: which Shopify lines need making is worked out in the browser from the Shopify orders and the Amazon / India stock
 * (fetched live, never in the ERP data). The page sends its plan (`orders`); the server checks it against the ERP data — the order number belongs to
 * that Shopify order only, a ready product or a pillow insert never opens, nothing is opened twice, nothing production has worked on is removed —
 * and writes it. It does not re-judge the stock.
 * DEPS the page works out (page code run on the server, like job-work-page.ts); without one the op refuses in words, nothing guessed:
 *   cutGuard(sql, orderNo, sku, pieces, extra)    = cutGuard (order room, extra passes the ordered cap only)
 *   issueGuard(sql, orderNo, sku, pieces, extra)  = bdGuard (ordered cap, printed back, cut available, store acceptance)
 *   materials(sql, entry, master)                 = zipper gate + ledger lines, ruffle cloth (as job-work.ts)         — only for a zip / ruffle SKU
 *   lineState(sql, orderNo, sku)                  = spBulkState's figures for one line: ordered, cut, scrap, used, cutUsed, pressed, received
 *   qcDirect(sql, orderNo, sku)                   = flowPlanQcDirect (optional)
 * Rights (the page's own names): cut / issue / receive / bulk: "Can edit production entries" (prodEdit) or admin; open: admin, prodEdit, or the
 * 'shop' / 'adj' / 'shopify' screens (the Shopify team's "Open production" button — the page has no stricter check). Never a vendor.
 *
 * Not copied from the page (its bugs): decimals in pieces were stored (2.5 cut) — whole pieces only; a bulk entry that could place only part of
 * a figure saved the part and reported the rest in a line afterwards — here nothing is saved and the line is named; a bulk press figure ran into
 * "Pressing is no longer recorded" once per order — named once per SKU; a receive stamped every receipt on the typed day but closed a row on the
 * moment it was typed — a closing receipt takes the typed day; the bulk "Save all" could be pressed twice and the second press placed the same
 * pieces again on whatever room was left — a repeat of the same request now writes nothing; an order-book row could be overwritten by "open" when
 * two people pressed it together — the second sees the row and skips it. Not ported: the WhatsApp opened after an issue or a receipt, the
 * "maintain" pass that only writes shopSays on a row, Shopify's own notes (SHOP_META lives in Firestore), the look-alike fill. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf } from './tx-kit.ts';
import { PT_NO_EDIT, ptStampFrom } from './job-work-correction.ts';
import { PT_DATE_BACK_DAYS } from './job-work.ts';
import { cutDateErr } from './cutting.ts';
import { s, uc, nf, spKey, spKeySafe, spNum, entriesOf, lineOf, masterOf, mayEdit, type ShopPerms, type Tx } from './shopify-production.ts';

export const BULK_MAX_ENTRIES = 300;
export const OPEN_MAX_ORDERS = 100;
export const OPEN_MAX_LINES = 40;
export const PRESS_GONE = 'Pressing is no longer recorded (since 5 Oct 2026) — a piece counts as made once QC passes it. Record it in Quality Control.';
export const OPEN_NO_RIGHT = 'Opening production needs the Shopify screens. Ask an admin to switch on "Shopify Orders" for your account.';

export interface LineState { ordered: number; cut: number; scrap: number; used: number; cutUsed: number; pressed: number; received: number }
export interface BulkDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<ShopPerms | null>;
  now: () => number;
  cutGuard?: (sql: Sql, orderNo: string, sku: string, pieces: number, extra: boolean) => Promise<string>;
  issueGuard?: (sql: Sql, orderNo: string, sku: string, pieces: number, extra: boolean) => Promise<string>;
  materials?: (sql: Sql, entry: any, master: any) => Promise<{ error?: string; note?: string; writes: { p: string; v: unknown }[] }>;
  lineState?: (sql: Sql, orderNo: string, sku: string) => Promise<LineState>;
  qcDirect?: (sql: Sql, orderNo: string, sku: string) => Promise<boolean>;
}
export interface BulkEntry { sku: string; cut?: number | string; fabric?: string; issue?: number | string; karigar?: string; recv?: number | string; from?: string; press?: number | string; date?: string; remarks?: string; reason?: string }
export interface OpenLine { sku: string; qty: number | string; pcs?: number | string; shopQty?: number | string; why?: string | string[]; adjId?: string; name?: string; img?: string; viaTitle?: boolean; kind?: 'make' | 'covered'; forcedWhy?: string }
export interface OpenOrder { shopOrderId: string; shopOrderNo: string; orderNo: string; at?: string; handled?: boolean; handledWhy?: string; full?: boolean; lines: OpenLine[] }
export interface BulkInput {
  requestId: string; op: 'cut' | 'issue' | 'receive' | 'bulk' | 'open';
  orderNo?: string; sku?: string; pieces?: number | string; date?: string; fabric?: string; remarks?: string; extraReason?: string;   // cut / issue / receive
  empType?: string; empName?: string; from?: string;                                                                              // issue / receive
  entries?: BulkEntry[]; defaultDate?: string;                                                                                    // bulk
  mode?: 'open' | 'sync'; orders?: OpenOrder[];                                                                                   // open
}

const hasTab = (p: ShopPerms, t: string) => ([] as string[]).concat(p.tabs || [], p.replTabs || []).includes(t);
const mayOpen = (p: ShopPerms | null) => !!p && !p.vendor && (p.admin === true || p.prodEdit === true || ['shop', 'adj', 'shopify'].some(t => hasTab(p, t)));
const ID_OK = /^[A-Za-z0-9_-]{1,100}$/;
const isoOk = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;

export function checkBulk(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!['cut', 'issue', 'receive', 'bulk', 'open'].includes(x.op)) return 'Say what to do: cut, issue, receive, bulk or open.';
  if (x.op === 'bulk') {
    if (!Array.isArray(x.entries) || !x.entries.length) return 'Nothing typed to save.';
    if (x.entries.length > BULK_MAX_ENTRIES) return `A bulk entry takes at most ${nf(BULK_MAX_ENTRIES)} SKUs — split it.`;
    if (x.defaultDate != null && x.defaultDate !== '' && !isoOk(String(x.defaultDate))) return `"${x.defaultDate}" is not a date (write it as 2026-12-09).`;
    return '';
  }
  if (x.op === 'open') {
    if (!Array.isArray(x.orders) || !x.orders.length) return 'Tick at least one line.';
    if (x.orders.length > OPEN_MAX_ORDERS) return `Open at most ${OPEN_MAX_ORDERS} orders at a time.`;
    if (x.mode != null && x.mode !== 'open' && x.mode !== 'sync') return 'The mode is "open" or "sync".';
    return '';
  }
  if (!uc(x.orderNo) || !uc(x.sku)) return 'Which line? (order and SKU)';
  if (s(x.orderNo).length > 120 || s(x.sku).length > 120 || s(x.remarks).length > 500 || s(x.extraReason).length > 300 || s(x.fabric).length > 200) return 'A box is too long.';
  if (x.date != null && x.date !== '' && !isoOk(String(x.date))) return `"${x.date}" is not a date (write it as 2026-12-09).`;
  return '';
}

/** "DD/MM/YYYY, HH:MM" (the registers' stamp) or ISO as milliseconds, 0 when unreadable (page: ptDtMs). */
const stampMs = (v: unknown) => {
  const m = s(v).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2}))?/);
  if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0));
  const t = Date.parse(s(v)); return isFinite(t) ? t : 0;
};
/** A date as typed, pasted or read from Excel, to YYYY-MM-DD ('' when it is not one) (page: spBulkDate). */
export function bulkDate(v: unknown, fallback: string): string {
  const t = s(v);
  if (!t) return fallback;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return isoOk(t) ? t : '';
  let m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (m) { const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; return isoOk(iso) ? iso : ''; }
  if (/^\d{5}(\.\d+)?$/.test(t)) return new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(t)) * 864e5).toISOString().slice(0, 10);
  return '';
}
const count = (v: unknown) => { const t = s(v); return !t ? 0 : /^\d+$/.test(t) ? parseInt(t, 10) : NaN; };   // page: spBulkNum

interface Ctx { t: Tx; sql: Sql; d: BulkDeps; email: string; nowMs: number; nowIso: string; today: string; admin: boolean; emps: any[] | null; fabrics: Set<string> | null }
const save = (c: Ctx, path: string, v: unknown, screen: string) => c.t.save([{ k: 'put', p: path, v, t: c.nowIso }], 'server · shopify ' + screen);
const whole = (v: unknown) => (/^\d+$/.test(s(v)) ? parseInt(s(v), 10) : NaN);
type Step = { err?: string; repeat?: boolean; id?: string };

async function empsOf(c: Ctx) { return c.emps || (c.emps = valuesOf(await c.t.get('pt_empList')).filter(Array.isArray) as any[]); }
async function fabricsOf(c: Ctx) {
  return c.fabrics || (c.fabrics = new Set(entriesOf(await c.t.get('pt_masters/fabricType')).filter(f => f.active !== false).map(f => s(f.desc || f.code)).filter(Boolean)));
}
const article = (line: Awaited<ReturnType<typeof lineOf>> & {}) => {
  const m = line.master, ob = line.first;
  return { articleType: s(m.articleType || ob.articleType), articleSubtype: s(m.subtype || ob.articleSubtype), color: s(m.color || ob.color), size: s(m.size || ob.size) };
};

/** page: spCutReal. '' error = saved. */
async function stepCut(c: Ctx, a: { orderNo: string; sku: string; pieces: unknown; date: string; fabric: string; remarks: string; extra: string; id: string }): Promise<Step> {
  const { t, sql, d } = c;
  const orderNo = uc(a.orderNo), sku = uc(a.sku);
  await t.lock('cut-line:' + orderNo + '|' + sku);
  if (await t.get('pt_cuttingData/' + a.id)) return { repeat: true, id: a.id };
  const line = await lineOf(t, orderNo, sku);
  if (!line) return { err: 'That line is no longer on the order.' };
  const q = whole(a.pieces);
  if (!(q >= 1) || q > 1_000_000) return { err: 'How many pieces were cut? — whole pieces, 1 or more.' };
  const dErr = cutDateErr(a.date, c.nowMs, c.admin);
  if (dErr) return { err: dErr };
  const month = a.date.slice(0, 7);
  if (await t.get('pt_cuttingFreezes/' + month)) return { err: `${month} is frozen — cutting entries for that month are locked.` };
  if (!d.cutGuard) return { err: 'The order\'s room for cutting cannot be checked on this server yet, so a cutting entry cannot be saved here — nothing was saved.' };
  if (a.fabric) {
    const names = await fabricsOf(c);
    if (names.size && !names.has(a.fabric) && a.fabric !== s(line.master.fabric)) return { err: `fabric "${a.fabric}" is not in the Fabric Type master — cutting not saved.` };
  }
  const gErr = await d.cutGuard(sql, orderNo, sku, q, !!a.extra);
  if (gErr) return { err: 'Not saved — ' + gErr };
  const [y, mo, dd] = a.date.split('-').map(Number), ist = new Date(c.nowMs + 330 * 60000), p2 = (n: number) => String(n).padStart(2, '0');
  const qcDirect = d.qcDirect ? await d.qcDirect(sql, orderNo, sku) : false;
  const entry = { id: a.id, sku, ...article(line), pieces: q, cutDate: `${p2(dd)}/${p2(mo)}/${y}, ${p2(ist.getUTCHours())}:${p2(ist.getUTCMinutes())}`, fabricWidth: a.fabric,
    orderNo, remarks: [a.extra ? 'Extra: ' + a.extra : '', a.remarks].filter(Boolean).join(' · '), extraPcs: a.extra ? q : 0, extraReason: a.extra,
    ...(qcDirect ? { qcDirect: true } : {}), addedBy: c.email, addedAt: c.nowIso };
  await save(c, 'pt_cuttingData/' + a.id, entry, 'cut');
  return { id: a.id };
}

/** page: spIssueReal */
async function stepIssue(c: Ctx, a: { orderNo: string; sku: string; pieces: unknown; date: string; empType: string; empName: string; remarks: string; extra: string; id: string }): Promise<Step> {
  const { t, sql, d } = c;
  const orderNo = uc(a.orderNo), sku = uc(a.sku);
  await t.lock('jw-line:' + orderNo + '|' + sku);     // the same lock the Job Work issue takes: one screen at a time per order line
  if (await t.get('pt_baseData/' + a.id)) return { repeat: true, id: a.id };
  const line = await lineOf(t, orderNo, sku);
  if (!line) return { err: 'That line is no longer on the order.' };
  if (!a.empType) return { err: 'Which employment type?' };
  if (!a.empName) return { err: 'Which karigar is it going to?' };
  const emp = (await empsOf(c)).find((e: any) => Array.isArray(e) && s(e[0]) === a.empType && s(e[1]).toLowerCase() === a.empName.toLowerCase());
  if (!emp) return { err: `"${a.empName}" is not on the ${a.empType} list.` };
  const q = whole(a.pieces);
  if (!(q >= 1) || q > 1_000_000) return { err: 'How many pieces? — whole pieces, 1 or more.' };
  if (a.date > c.today) return { err: `Issue date ${a.date.split('-').reverse().join('-')} is in the future — pick today or an earlier day.` };
  if ((Date.parse(c.today) - Date.parse(a.date)) / 86_400_000 > PT_DATE_BACK_DAYS && !c.admin) return { err: `Issue date ${a.date.split('-').reverse().join('-')} is more than ${PT_DATE_BACK_DAYS} days back — ask an admin to enter it.` };
  if (!d.issueGuard) return { err: 'The order\'s limits cannot be checked on this server yet, so an issue cannot be made here — nothing was saved.' };
  const gErr = await d.issueGuard(sql, orderNo, sku, q, !!a.extra);
  if (gErr) return { err: 'Not saved — ' + gErr };
  const m = line.master;
  const entry: any = { id: a.id, empType: a.empType, empName: s(emp[1]), sku, ...article(line), orderNo, issuePieces: q, issueDate: ptStampFrom(undefined, a.date, c.nowMs),
    receivedPieces: 0, rejectionPieces: 0, receivingDate: '', pendingPieces: q, remarks: [a.extra ? 'Extra: ' + a.extra : '', a.remarks].filter(Boolean).join(' · '),
    extraPcs: a.extra ? q : 0, extraReason: a.extra, frozen: false, shopOrderNo: s(line.first.shopOrderNo), src: 'SHP', addedBy: c.email, addedAt: c.nowIso };
  const writes: { p: string; v: unknown }[] = [{ p: 'pt_baseData/' + a.id, v: entry }];
  if (m.isZip === true || m.isRuffle === true || /ruffle/i.test(s(m.subtype))) {
    if (!d.materials) return { err: 'The zipper and ruffle stock cannot be checked on this server yet, so this item cannot be issued here — nothing was saved.' };
    const mat = await d.materials(sql, entry, m);
    if (mat.error) return { err: mat.error };
    writes.push(...mat.writes);
  }
  await t.save(writes.map(w => ({ k: 'put', p: w.p, v: w.v, t: c.nowIso })), 'server · shopify issue');
  return { id: a.id };
}

/** page: spReceiveReal (+ bdApplyRecv). Books pieces back oldest issue first; rk makes a repeat a no-op. */
async function stepReceive(c: Ctx, a: { orderNo: string; sku: string; pieces: unknown; date: string; from: string; rk: string }): Promise<Step> {
  const { t } = c;
  const orderNo = uc(a.orderNo), sku = uc(a.sku);
  await t.lock('jw-line:' + orderNo + '|' + sku);
  let left = whole(a.pieces);
  if (!(left >= 1) || left > 1_000_000) return { err: 'How many pieces came back? — whole pieces, 1 or more.' };
  if (a.date > c.today) return { err: `Receiving date ${a.date.split('-').reverse().join('-')} is in the future — pick today or an earlier day.` };
  const from = a.from.toLowerCase();
  const all = entriesOf(await t.get('pt_baseData', 'orderNo', orderNo)).filter(r => uc(r.orderNo) === orderNo && uc(r.sku) === sku);
  const had = (r: any) => (Array.isArray(r.receipts) ? r.receipts : Object.values(r.receipts || {})).some((q: any) => q && q.rk === a.rk + '|' + r.id);
  if (all.some(had)) return { repeat: true };
  const open = all.filter(r => !r.frozen && (Number(r.pendingPieces) || 0) > 0 && (!from || s(r.empName).toLowerCase() === from) && s(r.id))
    .sort((x, y) => stampMs(x.issueDate) - stampMs(y.issueDate));
  if (!open.length) return { err: from ? `Nothing is out with ${a.from} on this line.` : 'Nothing is out with anybody on this line.' };
  const pend = open.reduce((n, r) => n + (Number(r.pendingPieces) || 0), 0);
  if (left > pend) return { err: `Only ${nf(pend)} piece(s) are out with ${from ? a.from : 'the karigars'} on this line.` };
  const at = ptStampFrom(undefined, a.date, c.nowMs);
  for (const row of open) {
    if (left <= 0) break;
    const take = Math.min(left, Number(row.pendingPieces) || 0), issued = Number(row.issuePieces) || 0, rej = Number(row.rejectionPieces) || 0;
    const newRecv = (Number(row.receivedPieces) || 0) + take;
    if (newRecv + rej > issued) return { err: `Cannot add ${take} — received ${newRecv} plus rejected ${rej} would be more than the ${issued} issued.` };
    const receipts = (Array.isArray(row.receipts) ? row.receipts : Object.values(row.receipts || {})).filter(Boolean).concat([{ at, qty: take, rk: a.rk + '|' + row.id }]);
    const next: any = { ...row, receivedPieces: newRecv, pendingPieces: issued - newRecv - rej, receipts };
    if (next.pendingPieces <= 0) { next.pendingPieces = 0; next.frozen = true; next.receivingDate = row.receivingDate || at; }
    await save(c, 'pt_baseData/' + row.id, next, 'receive');
    left -= take;
  }
  return {};
}

const who = (emps: any[], text: unknown): { type: string; name: string } | { err: string } => {
  const t = s(text);
  if (!t) return { err: 'no karigar' };
  const [n, ty] = t.split(' · ').map(z => s(z));
  const people = emps.filter(e => Array.isArray(e) && e[1]).map(e => ({ type: s(e[0]), name: s(e[1]) }));
  const hits = people.filter(p => p.name.toLowerCase() === n.toLowerCase() && (!ty || p.type.toLowerCase() === ty.toLowerCase()));
  if (hits.length === 1) return hits[0];
  return { err: !hits.length ? `"${t}" is not on the employee list` : `"${n}" is on the list more than once — pick the one with the type` };
};

export async function shopifyBulk(email: string, x: BulkInput, d: BulkDeps): Promise<any> {
  const bad = checkBulk(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (x.op === 'open' ? !mayOpen(p) : !mayEdit(p)) throw new Error(x.op === 'open' ? OPEN_NO_RIGHT : PT_NO_EDIT);
  const nowMs = d.now(), nowIso = new Date(nowMs).toISOString(), today = new Date(nowMs + 330 * 60000).toISOString().slice(0, 10);
  const rk = requestKey(email, 'shopify-bulk', x.requestId);
  const admin = p!.admin === true;

  return d.tx(async sql => {
    const c: Ctx = { t: txKit(sql), sql, d, email, nowMs, nowIso, today, admin, emps: null, fabrics: null };
    const { t } = c;

    /* ============ the single entries ============ */
    if (x.op === 'cut' || x.op === 'issue' || x.op === 'receive') {
      const date = s(x.date) || today, orderNo = uc(x.orderNo), sku = uc(x.sku), remarks = s(x.remarks), extra = s(x.extraReason);
      let r: Step;
      if (x.op === 'cut') r = await stepCut(c, { orderNo, sku, pieces: x.pieces, date, fabric: s(x.fabric), remarks, extra, id: 'cut_' + rk });
      else if (x.op === 'issue') r = await stepIssue(c, { orderNo, sku, pieces: x.pieces, date, empType: s(x.empType), empName: s(x.empName), remarks, extra, id: 'bd_' + rk });
      else r = await stepReceive(c, { orderNo, sku, pieces: x.pieces, date, from: s(x.from), rk });
      if (r.err) throw new Error(r.err);
      return { ok: true, repeat: r.repeat === true, op: x.op, orderNo, sku, ...(r.id ? { id: r.id } : {}) };
    }

    /* ============ bulk entry ============ */
    if (x.op === 'bulk') {
      const marker = 'pt_shopBulkRuns/' + rk;
      if (await t.get(marker)) return { ok: true, repeat: true, ops: 0 };
      const emps = await empsOf(c), problems: string[] = [], ops: any[] = [];
      const def = s(x.defaultDate) || today;
      for (const [i, en] of x.entries!.entries()) {
        const sku = uc(en && en.sku);
        if (!sku) continue;
        const n = { cut: count(en.cut), issue: count(en.issue), recv: count(en.recv), press: count(en.press) };
        const word: Record<string, string> = { cut: 'cut', issue: 'issue', recv: 'receive', press: 'press' };
        const badK = Object.keys(n).find(k => Number.isNaN((n as any)[k]));
        if (badK) { problems.push(`${sku}: "${(en as any)[badK]}" is not a whole number of pieces to ${word[badK]}.`); continue; }
        if (!n.cut && !n.issue && !n.recv && !n.press) continue;
        const date = bulkDate(en.date, def);
        if (!date) { problems.push(`${sku}: "${en.date}" is not a date.`); continue; }
        if (n.press) { problems.push(`${sku}: ${PRESS_GONE}`); continue; }
        if (!d.lineState) { problems.push(`${sku}: the room on each order cannot be worked out on this server yet — nothing was saved.`); continue; }
        const m = await masterOf(t, sku);
        const cutReq = !Object.keys(m).length || m.cuttingRequired !== false;
        /* the open Shopify lines of this SKU, oldest order first (page: spBulkLines) */
        const rows = entriesOf(await t.get('pt_orderBook', 'sku', sku)).filter(r => uc(r.sku) === sku && uc(r.orderNo).indexOf('SHP-') === 0);
        const nos = [...new Set(rows.map(r => uc(r.orderNo)))];
        const lines: any[] = [];
        for (const no of nos) {
          const line = await lineOf(t, no, sku);
          if (!line) continue;
          const sp: any = (await t.get('pt_shopProd/' + spKey(no, sku))) || {};
          if (line.shopDoneAt || s(sp.handedAt)) continue;
          const st = await d.lineState(sql, no, sku);
          const holders: Record<string, number> = {};
          entriesOf(await t.get('pt_baseData', 'orderNo', no)).filter(r => uc(r.orderNo) === no && uc(r.sku) === sku && !r.frozen && (Number(r.pendingPieces) || 0) > 0)
            .forEach(r => { const k = s(r.empName); if (k) holders[k] = (holders[k] || 0) + (Number(r.pendingPieces) || 0); });
          lines.push({ orderNo: no, shop: s(line.first.shopOrderNo) || no, date: s(line.first.orderDate), ...st, holders });
        }
        lines.sort((a, b) => a.date.localeCompare(b.date) || a.orderNo.localeCompare(b.orderNo));
        if (!lines.length) { problems.push(`${sku}: no open Shopify order is waiting for it (every order is done, or none carries this SKU).`); continue; }
        const room = {
          cut: (z: any) => z.ordered - Math.max(0, z.cut - z.scrap),
          issue: (z: any) => Math.min(z.ordered - z.used, cutReq ? Math.max(z.cut, z.pressed) - z.cutUsed : Infinity),
        };
        const remarks = s(en.remarks), reason = s(en.reason), newest = [lines[lines.length - 1]];
        const share = (kind: string, total: number, roomOf: (z: any) => number, extra: any, after: (z: any, k: number) => void, over?: string) => {
          let left = total;
          for (const z of lines) {
            if (left <= 0) break;
            const take = Math.min(Math.max(0, roomOf(z)), left);
            if (take <= 0) continue;
            ops.push({ kind, orderNo: z.orderNo, shop: z.shop, sku, pcs: take, date, remarks, ...(over ? { extraReason: over } : {}), ...extra });
            left -= take; after(z, take);
          }
          return left;
        };
        const unplaced = (what: string, total: number, left: number, why: string) => { if (left > 0) problems.push(`${sku}: ${nf(left)} of the ${nf(total)} to ${what} could not be placed — ${why}.`); };
        const needReason = (what: string, left: number) => problems.push(`${sku}: ${nf(left)} more than the open orders need to ${what} — give an extra reason to make extra.`);
        if (n.cut) {
          const fabric = s(en.fabric);
          let left = share('cut', n.cut, room.cut, { fabric }, (z, k) => { z.cut += k; });
          if (left > 0 && !reason) needReason('cut', left);
          else if (left > 0) share('cut', left, z => (z === newest[0] ? Infinity : 0), { fabric }, (z, k) => { z.cut += k; }, reason);   // the extra goes on the newest order
        }
        if (n.issue) {
          const w = who(emps, en.karigar);
          if ('err' in w) problems.push(`${sku}: ${w.err === 'no karigar' ? 'which karigar are the ' + nf(n.issue) + ' going to?' : w.err} — issue not saved.`);
          else {
            const extraRoom = (z: any) => (cutReq ? Math.max(z.cut, z.pressed) - z.cutUsed : Infinity);
            const issued = (z: any, k: number) => { z.used += k; z.cutUsed += k; };
            let left = share('issue', n.issue, room.issue, { empType: w.type, empName: w.name }, issued);
            const free = lines.reduce((a, z) => a + Math.max(0, Math.min(1e9, extraRoom(z))), 0);
            if (left > 0 && free > 0 && !reason) { needReason('issue', Math.min(left, free)); left -= Math.min(left, free); }
            else if (left > 0 && reason) {
              const keep = ops.length;
              const before = left;
              left = (() => { let l = left; for (const z of (cutReq ? lines : newest)) { if (l <= 0) break; const take = Math.min(Math.max(0, extraRoom(z)), l); if (take <= 0) continue; ops.push({ kind: 'issue', orderNo: z.orderNo, shop: z.shop, sku, pcs: take, date, remarks, extraReason: reason, empType: w.type, empName: w.name }); l -= take; issued(z, take); } return l; })();
              void keep; void before;
            }
            unplaced('issue', n.issue, left, cutReq ? 'not enough cut pieces — cut them first' : 'the open orders are fully issued');
          }
        }
        if (n.recv) {
          const names = Object.keys(lines.reduce((h: any, z) => Object.assign(h, Object.fromEntries(Object.keys(z.holders).map(k => [k, 1]))), {}));
          let from = s(en.from).split(' · ')[0].trim();
          if (!from && names.length === 1) from = names[0];
          if (!from) problems.push(`${sku}: which karigar returned the ${nf(n.recv)}? ${names.length ? 'Held by ' + names.join(', ') : 'Nobody has any out'} — receipt not saved.`);
          else {
            const key = names.find(k => k.toLowerCase() === from.toLowerCase());
            if (!key) problems.push(`${sku}: ${from} has none of it out — receipt not saved.`);
            else {
              const total = lines.reduce((a, z) => a + (z.holders[key] || 0), 0);
              unplaced('receive', n.recv, share('recv', n.recv, z => z.holders[key] || 0, { empName: key }, (z, k) => { z.holders[key] -= k; z.received += k; z.used -= k; }), `${key} has only ${nf(total)} out`);
            }
          }
        }
        void i;
      }
      if (problems.length) throw new Error(`${nf(problems.length)} line(s) need fixing — nothing was saved. ` + problems.slice(0, 20).join(' ') + (problems.length > 20 ? ` … and ${problems.length - 20} more.` : ''));
      if (!ops.length) throw new Error('Nothing typed to save.');
      const errors: string[] = [], word: Record<string, string> = { cut: 'cut', issue: 'issue', recv: 'receive' };
      for (const [i, o] of ops.entries()) {
        const id = requestKey(email, 'shopify-bulk', x.requestId + '|' + i);
        let r: Step;
        if (o.kind === 'cut') r = await stepCut(c, { orderNo: o.orderNo, sku: o.sku, pieces: o.pcs, date: o.date, fabric: o.fabric || '', remarks: o.remarks, extra: o.extraReason || '', id: 'cut_' + id });
        else if (o.kind === 'issue') r = await stepIssue(c, { orderNo: o.orderNo, sku: o.sku, pieces: o.pcs, date: o.date, empType: o.empType, empName: o.empName, remarks: o.remarks, extra: o.extraReason || '', id: 'bd_' + id });
        else r = await stepReceive(c, { orderNo: o.orderNo, sku: o.sku, pieces: o.pcs, date: o.date, from: o.empName, rk: id });
        if (r.err) errors.push(`${o.sku} · ${o.shop} · ${word[o.kind]} ${nf(o.pcs)}: ${r.err}`);
      }
      if (errors.length) throw new Error(`${nf(errors.length)} entr${errors.length === 1 ? 'y' : 'ies'} could not be saved — nothing was saved. ` + errors.slice(0, 20).join(' ') + (errors.length > 20 ? ` … and ${errors.length - 20} more.` : ''));
      const sum = (k: string) => ops.filter(o => o.kind === k).reduce((a, o) => a + o.pcs, 0);
      await save(c, marker, { at: nowIso, by: email, entries: ops.length }, 'bulk marker');
      return { ok: true, repeat: false, ops: ops.length, skus: new Set(ops.map(o => o.sku)).size, orders: new Set(ops.map(o => o.orderNo)).size,
        totals: { cut: sum('cut'), issue: sum('issue'), recv: sum('recv') }, extra: ops.filter(o => o.extraReason).reduce((a, o) => a + o.pcs, 0) };
    }

    /* ============ open production (the sync) ============ */
    return openProduction(c, x);
  }, email);
}

/** page: shpPlanOrder + shpBucketRun. */
async function openProduction(c: Ctx, x: BulkInput): Promise<any> {
  const { t } = c, mode = x.mode === 'sync' ? 'sync' : 'open';
  const changes: object[] = [], report: any[] = [];
  const put = (p: string, v: unknown) => changes.push({ k: 'put', p, v, t: c.nowIso });
  const customHave = new Set<string>(), seenNos = new Set<string>();
  let lineCount = 0;

  for (const o of x.orders!) {
    const sid = s(o && o.shopOrderId), sno = s(o && o.shopOrderNo), no = uc(o && o.orderNo);
    if (!sid || sid.length > 80 || !sno || sno.length > 60) throw new Error('An order on the list has no Shopify order id or number.');
    const base = 'SHP-' + sno.replace(/[^A-Za-z0-9]+/g, '').toUpperCase();
    if (base === 'SHP-') throw new Error(`Shopify order "${sno}" has no letters or digits in its number.`);
    if (!/^SHP-[A-Z0-9][A-Z0-9-]{0,78}$/.test(no) || !(no === base || no.startsWith(base + '-'))) throw new Error(`${no || '(blank)'} is not a production number for Shopify order ${sno}.`);
    if (seenNos.has(no)) throw new Error(`${no} is on the list twice.`);
    seenNos.add(no);
    if (!Array.isArray(o.lines) || o.lines.length > OPEN_MAX_LINES || (mode === 'open' && !o.lines.length)) throw new Error(`${no}: give 1 to ${OPEN_MAX_LINES} lines.`);
    lineCount += o.lines.length;
    if (lineCount > 600) throw new Error('Too many lines in one request — split it.');
    await t.lock('shp-open:' + no);

    const rows = entriesOf(await t.get('pt_orderBook', 'orderNo', no)).filter(r => uc(r.orderNo) === no);
    const other = rows.find(r => s(r.shopOrderId) && s(r.shopOrderId) !== sid);
    if (other) throw new Error(`${no} already belongs to another Shopify order (${s(other.shopOrderNo) || s(other.shopOrderId)}) — it cannot be shared.`);
    const obKey = (sku: string) => 'ob_shp_' + no + '_' + sku;
    const had = new Map<string, any>(), strays: any[] = [];
    for (const r of rows) {
      const k = uc(r.sku), key = s(r.id), prev = had.get(k);
      if (!prev) { had.set(k, r); continue; }
      if (key === obKey(k)) { strays.push(prev); had.set(k, r); } else strays.push(r);
    }

    const good: any[] = [], skipped: { sku: string; why: string }[] = [], needSku: any[] = [], refuse: string[] = [];
    const dup = new Set<string>();
    for (const l of o.lines) {
      const sku = uc(l && l.sku), qty = parseInt(String(l && l.qty), 10);
      if (!sku || !spKeySafe(sku) || sku.length > 100) { skipped.push({ sku: sku || '(no code)', why: 'the production database cannot use one of those characters in a key' }); continue; }
      if (dup.has(sku)) { refuse.push(`${sku} is on ${no} twice`); continue; }
      dup.add(sku);
      if (!(qty >= 1) || qty > 100000) { refuse.push(`${sku}: the quantity must be a whole number, 1 or more`); continue; }
      const pcs = l.pcs == null || l.pcs === '' ? 0 : parseInt(String(l.pcs), 10), shopQty = l.shopQty == null || l.shopQty === '' ? 0 : parseInt(String(l.shopQty), 10);
      if (!(pcs >= 0) || !(shopQty >= 0) || pcs > 1_000_000 || shopQty > 1_000_000) { refuse.push(`${sku}: the pieces and the customer's quantity must be whole numbers`); continue; }
      const m = entriesOf(await t.get('pt_masterDB', 'sku', sku)).find(r => uc(r.sku) === sku) || null;
      if (m) {
        const mf = s(m.manufacturer);
        if (mf && !/^ridhi\b/i.test(mf)) { refuse.push(`${sku} is not made by Ridhi (the Master Database names ${mf}), so production does not open it`); continue; }
        if (/pillow insert/i.test(s(m.articleType) + ' ' + s(m.subtype))) { refuse.push(`${sku} is a pillow insert, which never opens in production`); continue; }
      }
      const why = (Array.isArray(l.why) ? l.why : l.why ? [l.why] : []).map(z => s(z)).filter(Boolean);
      const covered = l.kind === 'covered';
      if (covered && !s(l.forcedWhy)) { refuse.push(`${sku}: say why a line stock could fill has to be made anyway`); continue; }
      const w: any = { sku, qty, pcs, shopQty, why, adjId: s(l.adjId), name: s(l.name), img: s(l.img), viaTitle: l.viaTitle === true, covered, forcedWhy: s(l.forcedWhy).slice(0, 300), master: m };
      if (!m) {
        const cu = entriesOf(await t.get('pt_customSkus', 'sku', sku)).find(r => uc(r.sku) === sku);
        if (cu) customHave.add(sku);
        w.needsSku = true; needSku.push(w);
      }
      good.push(w);
    }
    if (refuse.length) throw new Error(`${no}: ${refuse.slice(0, 5).join('; ')}${refuse.length > 5 ? ` and ${refuse.length - 5} more` : ''}. Nothing was opened.`);

    const raw = s(o.at).slice(0, 10), day = isoOk(raw) ? raw : c.today;
    const out = { no, written: 0, removed: 0, kept: [] as string[], skipped: skipped as any[], dupes: 0, already: [] as string[] };
    for (const z of strays) { if (s(z.id)) { put('pt_orderBook/' + s(z.id), null); out.dupes++; } }

    if (mode === 'sync' && o.full === true) {
      const keep = new Set(good.map(g => g.sku));
      for (const [k, r] of had) {
        if (keep.has(k)) continue;
        if (await workDone(t, no, k) > 0) { out.kept.push(k); continue; }
        put('pt_orderBook/' + (s(r.id) || obKey(k)), null); out.removed++;
      }
    }
    const written: any[] = [];
    for (const g of good) {
      const was = had.get(g.sku);
      if (mode === 'open' && was) { out.already.push(g.sku); out.skipped.push({ sku: g.sku, why: `already open on ${no}` }); continue; }
      const m = g.master || {};
      const row: any = { id: obKey(g.sku), orderNo: no, orderDate: day, sku: g.sku, articleType: s(m.articleType), articleSubtype: s(m.subtype), color: s(m.color), size: s(m.size), qty: g.qty,
        pcs: g.pcs || 0, shopQty: g.shopQty || 0,
        remarks: 'Shopify ' + sno + (g.adjId ? ' · ' + g.adjId : '') + (g.why.length ? ' · ' + g.why.join(' + ') : '') + (g.needsSku ? ' · SKU not catalogued yet — on the Custom SKUs list' : ''),
        src: 'SHP', needsSku: !!g.needsSku, titleMatch: g.viaTitle, shopOrderNo: sno, shopOrderId: sid, adjId: g.adjId,
        shopImg: g.img || s(was && was.shopImg), uploadedBy: c.email, uploadedAt: was ? s(was.uploadedAt) || c.nowIso : c.nowIso };
      if (!was && mode === 'open') {
        row.openedBy = c.email; row.openedAt = c.nowIso; row.openedFrom = 'bucket';
        if (o.handled === true) row.openedPastNote = s(o.handledWhy) || 'marked done';
        if (g.covered) { row.forced = true; row.forcedWhy = 'opened by hand although stock said it could be filled — ' + g.forcedWhy; }
      }
      if (was) for (const f of ['openedBy', 'openedAt', 'openedFrom', 'forced', 'forcedWhy', 'openedPastNote']) if (was[f] !== undefined) row[f] = was[f];
      const same = was && was.qty === row.qty && s(was.adjId) === row.adjId && was.remarks === row.remarks && (parseInt(was.pcs, 10) || 0) === row.pcs
        && (parseInt(was.shopQty, 10) || 0) === row.shopQty && !!was.needsSku === row.needsSku && !!was.titleMatch === row.titleMatch && s(was.shopOrderNo) === sno
        && s(was.shopOrderId) === sid && s(was.shopImg) === row.shopImg && was.articleType === row.articleType && was.color === row.color && was.size === row.size && was.orderDate === row.orderDate;
      if (!same) { put('pt_orderBook/' + row.id, row); out.written++; }
      written.push(row);
    }

    /* the sales order the Sales Orders tab shows: approved by the stock figures, no delivery date invented */
    const prev: any = await t.get('pt_salesOrders/' + no);
    if (good.length && (mode === 'sync' || written.length)) {
      const mine = good.filter(g => mode === 'sync' || !out.already.includes(g.sku));
      const fresh = mine.map(g => ({ sku: g.sku, qty: g.qty, deliveryDate: '', orderTypeKey: 'regular', priority: '', adjId: g.adjId }));
      const lines = mode === 'open' && prev ? arrOf(prev.lines).filter(z => !fresh.some(y => y.sku === uc(z.sku))).concat(fresh) : (mode === 'open' ? fresh : good.map(g => ({ sku: g.sku, qty: g.qty, deliveryDate: '', orderTypeKey: 'regular', priority: '', adjId: g.adjId })));
      const rec = { _id: no, channel: 'SPY', orderDate: day, legacyOrderId: sno, shopOrderId: sid, orderTypeKey: 'regular', deliveryMode: 'complete', deliveryDate: '', lines,
        buyerEmail: prev ? prev.buyerEmail : c.email, buyerName: prev ? prev.buyerName : c.email.split('@')[0], status: 'approved', src: 'SHP', autoFrom: 'shopify',
        saRemarks: 'Opened automatically from Shopify ' + sno + ' — no delivery date is promised.', createdAt: prev ? prev.createdAt : c.nowIso, createdBy: prev ? prev.createdBy : c.email,
        approvedAt: prev ? prev.approvedAt || c.nowIso : c.nowIso, approvedBy: prev ? prev.approvedBy || c.email : c.email, updatedAt: c.nowIso };
      if (!prev || JSON.stringify(arrOf(prev.lines)) !== JSON.stringify(lines) || s(prev.legacyOrderId) !== sno || s(prev.shopOrderId) !== sid) put('pt_salesOrders/' + no, rec);
    } else if (mode === 'sync' && o.full === true && !good.length && !out.kept.length && (prev || had.size)) {
      put('pt_salesOrders/' + no, null);
    }
    /* a code not catalogued goes on the Custom SKUs list, once, in the same batch as the order lines */
    for (const w of needSku) {
      if (customHave.has(w.sku) || (mode === 'open' && out.already.includes(w.sku))) continue;
      customHave.add(w.sku);
      put('pt_customSkus/' + w.sku, { sku: w.sku, articleType: '', subtype: '', color: '', size: '', brand: '', packOf: '', fabric: '', cuttingRequired: true, consumption: 0, isZip: false, chainLength: null, zipQty: null,
        isRuffle: false, ruffleMeters: null, ruffleFabric: '', fillerFabricRequired: false, standardFillingQty: null, inventoryValuationPrice: 0, imageUrl: w.img, isCustom: true,
        fromShopify: true, shopName: w.name, addedBy: c.email, addedAt: c.nowIso });
    }
    report.push(out);
  }
  for (let i = 0; i < changes.length; i += 200) await c.t.save(changes.slice(i, i + 200), 'server · shopify open production');
  const wrote = report.reduce((n, r) => n + r.written, 0);
  return { ok: true, repeat: changes.length === 0, mode, orders: report.length, lines: wrote, removed: report.reduce((n, r) => n + r.removed, 0), report };
}

const arrOf = (v: any): any[] => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : []).filter(Boolean);

/** How much production has already happened against one order line (page: shpWorkDone). */
async function workDone(t: Tx, no: string, sku: string): Promise<number> {
  const same = (r: any) => !!r && uc(r.orderNo) === no && uc(r.sku) === sku;
  const sp: any = await t.get('pt_shopProd/' + spKey(no, sku));
  let n = sp ? spNum(sp.cut) + spNum(sp.issued) + spNum(sp.received) + spNum(sp.pressed) : 0;
  n += entriesOf(await t.get('pt_cuttingData', 'orderNo', no)).filter(same).reduce((a, r) => a + Math.max(0, (parseInt(r.pieces, 10) || 0) - (r.rejected === true ? parseInt(r.rejPieces, 10) || 0 : 0)), 0);
  n += entriesOf(await t.get('pt_pressInventory', 'orderNo', no)).filter(same).reduce((a, r) => a + (parseInt(r.pieces, 10) || 0), 0);
  n += entriesOf(await t.get('pt_qcChecks', 'orderNo', no)).filter(same).reduce((a, r) => a + (Number(r.ok) || 0), 0);
  for (const reg of ['pt_baseData', 'pt_baseDone']) n += entriesOf(await t.get(reg, 'orderNo', no)).filter(same).reduce((a, r) => a + (Number(r.issuePieces) || 0) + (Number(r.receivedPieces) || 0), 0);
  return n;
}
void ID_OK;
