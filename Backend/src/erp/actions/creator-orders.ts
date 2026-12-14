/* ACTION · CREATOR ORDERS — gift orders for content creators (9 Dec, Firestore creatorOrders/{reference} -> register creator_orders/<reference>).
 *
 * Page: Replenish-App/src/app/shopify/creator-orders.js (croSave, croSaveDrawer, croSend's save, croDelete, croNewOpen/croNextRef/croCheckNew).
 * Today the browser merges its whole copy of the order into Firestore (setDoc merge). Here, as the signed-in person, in ONE transaction each, under a
 * lock on the register:
 *   create    a gift typed by the team ("+ Create order"): the same checks as the page (croCheckNew), the SKU in the master (or stocked at FBA, when the
 *             optional 'fbaHas' dep says so), the next ERP-CC-nnnn read under the lock; the order starts 'New', source 'team'; a repeat of the same
 *             request gets the same order back and writes nothing
 *   edit      the drawer: SKU / send qty per line (only while New, Checked or Problem), the status, the notes, and the "Checked" button (checked: true,
 *             New -> Checked). Only the fields changed are written onto the STORED row; everything else (the creator, the address, 'setu' and the
 *             report-back fields, the Amazon block) is kept as it is. A line's changed SKU takes the master's name, colour and size and keeps skuWas
 *   markSent  RECORDS the result of the page's "Send to Amazon" AFTER Amazon accepted it (the MCF calls themselves stay on the Apps Script): status
 *             'Sent to Amazon' + amazon{orderId, sentAt, sentBy, speed, brand}. Only a Checked order; an order that already has an Amazon id is never
 *             marked a second time (the same id again is a repeat that writes nothing; a different id is refused)
 *   delete    one order, for good; never one Amazon has (cancel it instead); an order already gone is fine
 * Rights: admin or the Shopify Orders screen ('shop'), as the page's croMay. Never a vendor.
 * Every write also stamps updAt / updBy and adds a line to the order's log (the last 60), as croSave does.
 *
 * NOT PORTED / said plainly: the MCF calls (preview, create, status, recent) and the Creator Setu report-back (apiPost creator 'report') are Apps Script
 * money / outside calls; the automatic status moves from Amazon's answer (tracking -> Shipped, UNFULFILLABLE -> Problem) are a later action; the FBA
 * stock gate (croPlan) is the page's, before it sends. Left out against the page: the whole-document write of a stale browser copy (it could put an
 * older status or lines back over a newer one - here only the changed fields are written, and 'fromStatus' lets the page say which status it saw);
 * the reference counted from the browser's own list (here read under the lock); a status of Delivered given with no Amazon order is kept as the page
 * allows it, but 'Sent to Amazon' / 'Shipped' can only come from markSent / Amazon's status, as the page insists.
 * Differences to say: a person with an EMPTY screens list is let in by the page (ME.tabs empty); the server asks for 'shop' like every other action. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey } from './tx-kit.ts';

export const CRO_NO_SHOP = 'Creator orders need the Shopify Orders screen. Ask an admin to open it for your account.';
export const CRO_STATUSES = ['New', 'Checked', 'Sent to Amazon', 'Shipped', 'Delivered', 'Problem', 'Cancelled'];
export interface CroPerms { admin?: boolean; vendor?: boolean; tabs?: string[]; replTabs?: string[] }
export interface CroDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  now: () => number;
  perms: (email: string) => Promise<CroPerms | null>;
  /** optional: is this SKU stocked at Amazon FBA (the page accepts a SKU the master lacks if FBA has it). Not given = master only. */
  fbaHas?: (sql: Sql, sku: string) => Promise<boolean>;
}
export interface CroNew { brand?: string; campaign?: string; name?: string; instagram?: string; email?: string; line1?: string; line2?: string; city?: string;
  state?: string; zip?: string; country?: string; phone?: string; sku?: string; qty?: number | string }
export interface CroLinePatch { index: number; sku?: string; quantity?: number | string }
export interface CroInput { requestId: string; op: 'create' | 'edit' | 'markSent' | 'delete'; reference?: string; order?: CroNew;
  lines?: CroLinePatch[]; status?: string; notes?: string; checked?: boolean; fromStatus?: string; mcfId?: string; speed?: string }

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const KEY_BAD = /[.$#\[\]\/]/;
const REF_RE = /^ERP-CC-(\d+)$/;
const hasTab = (p: CroPerms, t: string) => ([] as string[]).concat(p.tabs || [], p.replTabs || []).includes(t);
const mayShop = (p: CroPerms | null) => !!p && !p.vendor && (p.admin === true || hasTab(p, 'shop'));
/** The page's CRO_EDITABLE: once a parcel is with Amazon, the product and the address are what went. */
export const croEditable = (st: unknown) => st === 'New' || st === 'Checked' || st === 'Problem';
/** The Amazon account a gift ships from: CPC's for a CPC gift, Ridhi's for every other (croAcct). */
export const croAcct = (o: any) => (o && o.brand === 'cotton-print-club' ? 'CPC' : 'SP');
/** The page's croCheckNew, word for word. '' or what is missing. */
export function croCheckNew(v: { name: string; line1: string; city: string; country: string; state: string; zip: string; sku: string; qty: number }): string {
  if (!v.name) return 'Type the creator\'s name.';
  if (!v.line1) return 'Street line 1 is missing.';
  if (!v.city) return 'City is missing.';
  if (!/^[A-Za-z]{2}$/.test(v.country)) return 'Country is two letters (US).';
  if (v.country.toUpperCase() === 'US' && !/^[A-Za-z]{2}$/.test(v.state)) return 'State is two letters (OR, TX…).';
  if (!v.zip) return 'ZIP is missing.';
  if (v.country.toUpperCase() === 'US' && !/^\d{5}(-\d{4})?$/.test(v.zip)) return 'A US ZIP is 5 digits (or 5+4).';
  if (!v.sku) return 'Pick the SKU.';
  if (!(v.qty >= 1 && v.qty <= 20)) return 'Quantity is 1 to 20.';
  return '';
}

export function checkCro(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (x.op !== 'create' && x.op !== 'edit' && x.op !== 'markSent' && x.op !== 'delete') return 'Say what to do: create, edit, mark sent to Amazon, or delete a creator order.';
  const long = (o: any) => Object.values(o).some(f => typeof f === 'string' && f.length > 500);
  if (x.op === 'create') {
    if (!x.order || typeof x.order !== 'object' || Array.isArray(x.order)) return 'There is no order to create.';
    return long(x.order) ? 'A box is too long.' : '';
  }
  const ref = s(x.reference);
  if (!ref) return 'Which order? (reference)';
  if (ref.length > 100 || KEY_BAD.test(ref)) return 'That order reference is not valid.';
  if (x.op === 'delete') return '';
  if (x.op === 'markSent') {
    const id = s(x.mcfId);
    if (!id) return 'Amazon\'s order id (mcfId) is missing — mark it sent only after Amazon accepted it.';
    if (id.length > 100) return 'Amazon\'s order id is not valid.';
    if (x.speed != null && s(x.speed).length > 40) return 'The shipping speed is not valid.';
    return '';
  }
  // edit
  if (x.lines != null) {
    if (!Array.isArray(x.lines) || x.lines.length > 50) return 'The lines are not valid.';
    const seen = new Set<number>();
    for (const l of x.lines) {
      if (!l || typeof l !== 'object' || Array.isArray(l) || !Number.isInteger(l.index) || l.index < 0) return 'A line is not valid.';
      if (seen.has(l.index)) return 'A line is given twice.';
      seen.add(l.index);
      if (long(l)) return 'A box is too long.';
    }
  }
  if (x.status != null && !CRO_STATUSES.includes(s(x.status))) return `Status "${s(x.status)}" is not one of: ${CRO_STATUSES.join(', ')}.`;
  if (x.fromStatus != null && !CRO_STATUSES.includes(s(x.fromStatus))) return 'The status the page saw is not valid.';
  if (x.notes != null && typeof x.notes !== 'string') return 'The notes are not valid.';
  if (x.checked != null && typeof x.checked !== 'boolean') return 'Checked is yes or no.';
  return '';
}

const logOf = (o: any, at: string, by: string, what: string) => (Array.isArray(o.log) ? o.log : []).concat([{ at, by, what: String(what).slice(0, 300) }]).slice(-60);
const entriesOf = (v: any): [string, any][] => (v && typeof v === 'object' ? Object.entries(v) : []).filter(([, r]) => r && typeof r === 'object') as [string, any][];
const part = (v: unknown) => { const t = s(v); return /^(-+|—|–|null|undefined|n\/?a)$/i.test(t) ? '' : t; };

/** What the master says a SKU is (croFactsOf): the article as the title, colour, size. null when the master has no such SKU. */
async function factsOf(t: ReturnType<typeof txKit>, sku: string): Promise<{ title: string; color: string; size: string } | null> {
  const m = entriesOf(await t.get('pt_masterDB', 'sku', sku)).map(([, r]) => r).find(r => uc(r.sku) === sku);
  return m ? { title: part(m.articleType || m.subtype), color: part(m.color), size: part(m.size) } : null;
}

async function create(email: string, x: CroInput, d: CroDeps): Promise<any> {
  const o = x.order as CroNew, nowIso = new Date(d.now()).toISOString(), rk = requestKey(email, 'creator-orders', x.requestId);
  const t0 = (k: keyof CroNew) => s(o[k]);
  const v = { brand: t0('brand') === 'cotton-print-club' ? 'cotton-print-club' : 'ridhi', campaign: t0('campaign'), name: t0('name'), instagram: t0('instagram').replace(/^@+/, ''),
    line1: t0('line1'), line2: t0('line2'), city: t0('city'), state: t0('state').toUpperCase(), zip: t0('zip'), country: (t0('country') || 'US').toUpperCase(),
    phone: t0('phone'), email: t0('email'), sku: uc(o.sku), qty: parseInt(s(o.qty), 10) || 0 };
  const bad = croCheckNew(v);
  if (bad) throw new Error(bad);
  if (KEY_BAD.test(v.sku) || v.sku.length > 100) throw new Error(`${v.sku} has a character the production database cannot use in a key.`);
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('creator-orders');
    const all = entriesOf(await t.get('creator_orders'));
    const earlier = all.find(([, r]) => r.requestRef === rk);
    if (earlier) return { ok: true, repeat: true, reference: earlier[0], status: s(earlier[1].status) };   // the same request again: the same order
    const f = await factsOf(t, v.sku);
    if (!f && !(d.fbaHas && await d.fbaHas(sql, v.sku))) throw new Error(v.sku + ' is not in the master database or in FBA — pick it from the list.');
    const used = all.map(([k]) => REF_RE.exec(k)).filter(Boolean).map(m => parseInt((m as RegExpExecArray)[1], 10));
    let n = (used.length ? Math.max(...used) : 0) + 1, ref = '';
    for (let tries = 0; tries < 20; tries++, n++) {
      const c = 'ERP-CC-' + String(n).padStart(4, '0');
      if (!(await t.get('creator_orders/' + c))) { ref = c; break; }
    }
    if (!ref) throw new Error('Could not find a free order number. Try again.');
    const rec = { reference: ref, brand: v.brand, campaign: v.campaign,
      creator: { name: v.name, instagram: v.instagram, email: v.email },
      shipTo: { name: v.name, line1: v.line1, line2: v.line2 || null, city: v.city, state: v.state, zip: v.zip, country: v.country, phone: v.phone },
      lines: [{ sku: v.sku, asin: '', title: (f && f.title) || '', color: (f && f.color) || '', size: (f && f.size) || '', quantity: v.qty, priceUsd: 0 }],
      status: 'New', source: 'team', approvedAt: nowIso, createdAt: nowIso, createdBy: email, notes: '', requestRef: rk,
      log: [{ at: nowIso, by: email, what: 'typed by the team' }] };
    await t.save([{ k: 'put', p: 'creator_orders/' + ref, v: rec, t: nowIso }], 'server · creator orders');
    return { ok: true, repeat: false, reference: ref, status: 'New' };
  }, email);
}

async function edit(email: string, x: CroInput, d: CroDeps): Promise<any> {
  const ref = s(x.reference), nowIso = new Date(d.now()).toISOString();
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('creator-order:' + ref);
    const o = await t.get('creator_orders/' + ref);
    if (!o || typeof o !== 'object') throw new Error('That order is gone — press Refresh.');
    const was = s(o.status) || 'New', a = o.amazon && typeof o.amazon === 'object' ? o.amazon : {};
    if (x.fromStatus != null && s(x.fromStatus) !== was) throw new Error(`${ref} is now ${was}, not ${s(x.fromStatus)} — someone else changed it. Press Refresh and look again.`);
    const patch: Record<string, unknown> = {}, said: string[] = [];

    // lines: only while the order may still change (the page's CRO_EDITABLE)
    if (x.lines && x.lines.length && croEditable(was)) {
      const lines: any[] = (Array.isArray(o.lines) ? o.lines : Object.values(o.lines || {})).map((l: any) => ({ ...l }));
      for (const p of x.lines) {
        const l = lines[p.index];
        if (!l) throw new Error(`There is no line ${p.index + 1} on ${ref}.`);
        if (p.sku != null) {
          const sku = uc(p.sku);
          if (sku && sku !== uc(l.sku)) {
            if (KEY_BAD.test(sku) || sku.length > 100) throw new Error(`${sku} has a character the production database cannot use in a key.`);
            const f = await factsOf(t, sku);
            if (!f && !(d.fbaHas && await d.fbaHas(sql, sku))) throw new Error(sku + ' is not in the product list — pick it from the list.');
            said.push(`SKU ${s(l.sku) || '—'} → ${sku}${f && [f.title, f.color, f.size].filter(Boolean).length ? ' (' + [f.title, f.color, f.size].filter(Boolean).join(' · ') + ')' : ''}`);
            Object.assign(l, { sku, title: (f && f.title) || '', color: (f && f.color) || '', size: (f && f.size) || '', asin: '', skuWas: l.skuWas || l.sku });
          } else if (!sku) throw new Error('Every line needs a SKU.');
        }
        if (p.quantity != null) {
          const q = parseInt(s(p.quantity), 10) || 0, cur = parseInt(s(l.quantity), 10) || 0;
          if (q !== cur) { said.push(`${s(l.sku)}: qty ${s(l.quantity)} → ${q}`); if (l.ordered == null) l.ordered = l.quantity; l.quantity = q; }
        }
      }
      if (lines.some(l => !s(l.sku))) throw new Error('Every line needs a SKU.');
      if (lines.some(l => !((parseInt(s(l.quantity), 10) || 0) >= 1 && (parseInt(s(l.quantity), 10) || 0) <= 20))) throw new Error('Send qty is 1 to 20 on every line.');
      if (said.length) patch.lines = lines;
    } else if (x.lines && x.lines.length && !croEditable(was)) {
      throw new Error(`${ref} is ${was} — its product can no longer be changed.`);
    }

    // status: the Checked button, or the status box
    let status = x.status != null ? s(x.status) : was;
    if (x.checked) {
      if (was !== 'New') throw new Error('Only a New order is checked.');
      if (x.status != null && s(x.status) !== 'Checked') throw new Error('Checked means the status Checked.');
      status = 'Checked'; patch.checkedBy = email; patch.checkedAt = nowIso;
    }
    if (status !== was) {
      // what went to Amazon stays with Amazon; nothing is "sent" or "shipped" by hand
      if (a.orderId && croEditable(status) && status !== 'Problem') throw new Error(`This gift is already with Amazon as ${s(a.orderId)} — it cannot go back to ${status}.`);
      if (!a.orderId && (status === 'Sent to Amazon' || status === 'Shipped')) throw new Error('Use Send to Amazon — the status follows by itself.');
      patch.status = status; said.push(`status ${was} → ${status}`);
      if (status === 'Delivered') patch.amazon = { ...a, deliveredAt: a.deliveredAt || nowIso };
    }
    if (x.notes != null) {
      const notes = x.notes.slice(0, 2000);
      if (notes !== String(o.notes || '')) { patch.notes = notes; said.push('notes'); }
    }
    if (!said.length) return { ok: true, repeat: true, reference: ref, status: was };    // nothing to change: nothing written
    patch.updAt = nowIso; patch.updBy = email; patch.log = logOf(o, nowIso, email, said.join(' · '));
    await t.save(Object.entries(patch).map(([k, v]) => ({ k: 'put', p: `creator_orders/${ref}/${k}`, v, t: nowIso })), 'server · creator orders');
    return { ok: true, repeat: false, reference: ref, status: s(patch.status) || was, changed: said };
  }, email);
}

async function markSent(email: string, x: CroInput, d: CroDeps): Promise<any> {
  const ref = s(x.reference), nowIso = new Date(d.now()).toISOString(), mcfId = s(x.mcfId), speed = s(x.speed) || 'Standard';
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('creator-order:' + ref);
    const o = await t.get('creator_orders/' + ref);
    if (!o || typeof o !== 'object') throw new Error('That order is gone — press Refresh.');
    const a = o.amazon && typeof o.amazon === 'object' ? o.amazon : {}, was = s(o.status) || 'New';
    if (s(a.orderId)) {
      if (s(a.orderId) === mcfId) return { ok: true, repeat: true, reference: ref, status: was, mcfId };   // the same send again: nothing written
      throw new Error(`${ref} is already with Amazon as ${s(a.orderId)} — it is never marked sent a second time (not as ${mcfId}).`);
    }
    if (was !== 'Checked') throw new Error(`${ref} is ${was} — only a Checked order is sent.`);
    const lines = Array.isArray(o.lines) ? o.lines : Object.values(o.lines || {});
    if (!lines.some((l: any) => s(l && l.sku))) throw new Error(`${ref} has no product line.`);
    const amazon = { ...a, orderId: mcfId, sentAt: nowIso, sentBy: email, speed, brand: croAcct(o) };
    const changes = [
      { status: 'Sent to Amazon' }, { amazon }, { updAt: nowIso }, { updBy: email },
      { log: logOf(o, nowIso, email, `sent to Amazon as ${mcfId} (${speed})`) },
    ].map(c => { const [k, v] = Object.entries(c)[0]; return { k: 'put', p: `creator_orders/${ref}/${k}`, v, t: nowIso }; });
    await t.save(changes, 'server · creator orders');
    return { ok: true, repeat: false, reference: ref, status: 'Sent to Amazon', mcfId };
  }, email);
}

async function remove(email: string, x: CroInput, d: CroDeps): Promise<any> {
  const ref = s(x.reference), nowIso = new Date(d.now()).toISOString();
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('creator-order:' + ref);
    const o = await t.get('creator_orders/' + ref);
    if (!o || typeof o !== 'object') return { ok: true, repeat: true, reference: ref };   // already gone
    const a = o.amazon && typeof o.amazon === 'object' ? o.amazon : {};
    if (s(a.orderId)) throw new Error(`${ref} is with Amazon as ${s(a.orderId)} — it cannot be deleted. Set it to Cancelled instead.`);
    await t.save([{ k: 'put', p: 'creator_orders/' + ref, v: null, t: nowIso }], 'server · creator orders');
    return { ok: true, repeat: false, reference: ref };
  }, email);
}

export async function creatorOrders(email: string, x: CroInput, d: CroDeps): Promise<any> {
  const bad = checkCro(x);
  if (bad) throw new Error(bad);
  if (!mayShop(await d.perms(email))) throw new Error(CRO_NO_SHOP);
  return x.op === 'create' ? create(email, x, d) : x.op === 'edit' ? edit(email, x, d) : x.op === 'markSent' ? markSent(email, x, d) : remove(email, x, d);
}
