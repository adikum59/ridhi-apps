/* ACTION · FINISHED GOODS, ASKING FOR A CORRECTION — ask, approve, reject (9 Dec, stock phase part 5).
 *
 * Page: Replenish-App/src/app/inventory/fg-corrections.js. Somebody with "Can add stock entries" (fgiEntry) cannot edit or delete; on an entry
 * they made themselves they can ASK: what should change (or that it should go) and why. Anybody who can edit finished goods approves or rejects.
 * One request per movement at pt_fgiCorrReqs/<movement id>; asking again after an answer reopens it and keeps the earlier answer in previous[].
 *   ask      the entry's own maker, who cannot edit directly; says WHY; the change as fields that differ { txnType, date (ISO), sku, qty, who,
 *            orderNo, reason } plus a snapshot of the row as it was when asked
 *   approve  applies exactly what was asked through the SAME rules an edit / delete follows (fg-change planEdit / planDelete), in ONE transaction
 *            with the answer. If the row changed since (type, SKU or pieces), the first press says so; sending `again: true` goes ahead.
 *            An entry already gone closes the request.
 *   reject   needs a note, shown on the entry
 * NOT HERE (said): the page's "with FBA lists on, no correction sends more to FBA" check (fgiCorrByListWhy) — the FBA-lists check is not on this
 * server; a correction that would send more to FBA is refused by fg-change on approval, in its words. */

import { txKit } from './tx-kit.ts';
import { planEdit, planDelete, refuseDelete, givePressBack, lockSkus, isoOf } from './fg-change.ts';
import type { ChangeDeps } from './fg-change.ts';

export const NOT_ASKER = 'Asking for a correction is for the person who made the entry, and only if they cannot edit finished goods themselves.';
export const NOT_EDITOR = 'Only somebody with "Can edit finished goods" (or an admin) can answer a correction request. Ask an admin to tick it in Sellora → Settings → Access.';
export interface CorrPerms { admin?: boolean; vendor?: boolean; fgiEdit?: boolean; fgiEntry?: boolean }
export interface CorrDeps extends Omit<ChangeDeps, 'perms'> { perms: (email: string) => Promise<CorrPerms | null> }
export type CorrInput =
  | { op: 'ask'; id: string; kind: 'edit' | 'delete'; why: string; change?: { txnType?: string; date?: string; sku?: string; qty?: number | string; who?: string; orderNo?: string; reason?: string } }
  | { op: 'approve'; id: string; again?: boolean }
  | { op: 'reject'; id: string; note: string };

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const CHANGE_FIELDS = ['txnType', 'date', 'sku', 'qty', 'who', 'orderNo', 'reason'];
const KINDS = ['RECEIVE', 'ISSUE', 'FBA'];

export function checkCorrection(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(s(x.id))) return 'Which entry?';
  if (x.op === 'reject') return !s(x.note) ? 'Say why — they asked for a reason and get one back.' : s(x.note).length > 300 ? 'The note is too long.' : '';
  if (x.op === 'approve') return '';
  if (x.op !== 'ask') return 'Pick what to do.';
  if (!s(x.why)) return 'Say why it is wrong — that is what the approver decides on.';
  if (s(x.why).length > 300) return 'The reason is too long.';
  if (x.kind !== 'edit' && x.kind !== 'delete') return 'Correct the entry, or ask for it to be removed.';
  if (x.kind === 'edit') {
    const c = x.change;
    if (!c || typeof c !== 'object' || !Object.keys(c).length) return 'Nothing is different from the entry — change what is wrong, or choose "Remove this entry".';
    for (const k of Object.keys(c)) if (!CHANGE_FIELDS.includes(k) || s(c[k]).length > 300) return 'A field of the change is not valid.';
    if (c.qty !== undefined && !(Number.isInteger(parseFloat(String(c.qty))) && parseFloat(String(c.qty)) >= 1)) return 'Pieces must be a whole number, 1 or more.';
    if (c.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(s(c.date))) return 'Put in the date.';
  }
  return '';
}

export async function fgCorrection(email: string, x: CorrInput, d: CorrDeps): Promise<any> {
  const bad = checkCorrection(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!p || p.vendor) throw new Error(x.op === 'ask' ? NOT_ASKER : NOT_EDITOR);
  const editor = p.admin === true || p.fgiEdit === true;
  if (x.op === 'ask' ? (editor || p.fgiEntry !== true) : !editor) throw new Error(x.op === 'ask' ? NOT_ASKER : NOT_EDITOR);
  const nowIso = new Date(d.now()).toISOString();
  const path = (id: string) => 'pt_fgiCorrReqs/' + id;
  return d.tx(async sql => {
    const t = txKit(sql);
    const put = (p2: string, v: unknown) => ({ k: 'put', p: p2, v, t: nowIso });

    if (x.op === 'ask') {
      await t.lock('fg-corr:' + x.id);
      const r = await t.get('pt_fgiLedger/' + x.id);
      if (!r || !r.txnType) throw new Error('That entry is gone.');
      if (s(r.createdBy).toLowerCase() !== email.toLowerCase() || !KINDS.includes(r.txnType)) throw new Error('You can ask for a correction only on an entry you made yourself.');
      const cur = await t.get(path(x.id));
      if (cur && cur.status === 'pending') throw new Error('A correction for this entry is already waiting.');
      const change: Record<string, string> = {};
      if (x.kind === 'edit') {
        const was: Record<string, string> = { txnType: r.txnType, date: isoOf(r.date) || s(r.createdAt).slice(0, 10), sku: uc(r.sku), qty: String(Number(r.qty) || 0),
          who: s(r.issuedFor || r.receivedFrom), orderNo: s(r.orderNo), reason: s(r.reason) };
        for (const f of CHANGE_FIELDS) {
          const v = (x.change as any)[f];
          if (v === undefined) continue;
          const now = f === 'sku' || f === 'orderNo' ? uc(v) : s(v);
          if (now !== was[f]) change[f] = now;
        }
        if (!Object.keys(change).length) throw new Error('Nothing is different from the entry — change what is wrong, or choose "Remove this entry".');
      }
      const snap = { ...r }; delete snap._key; delete snap.edits;
      const rec: any = { id: x.id, status: 'pending', kind: x.kind, change, why: s(x.why), by: email, at: nowIso, sku: uc(r.sku), txnType: r.txnType, qty: Number(r.qty) || 0, snapshot: snap };
      if (cur) rec.previous = (Array.isArray(cur.previous) ? cur.previous : []).concat({ status: cur.status, kind: cur.kind, why: cur.why || '', at: cur.at || '',
        answeredBy: cur.answeredBy || '', answeredAt: cur.answeredAt || '', note: cur.note || '' });
      await t.save([put(path(x.id), rec)], 'server · finished goods correction asked');
      return { ok: true, op: 'ask', id: x.id, text: `Correction requested for ${uc(r.sku)} — it is waiting for approval. The entry stays as it is until then.` };
    }

    if (x.op === 'reject') {
      await t.lock('fg-corr:' + x.id);
      const q = await t.get(path(x.id));
      if (!q || q.status !== 'pending') throw new Error('That request is no longer waiting.');
      await t.save([put(path(x.id) + '/status', 'rejected'), put(path(x.id) + '/note', s(x.note)), put(path(x.id) + '/answeredBy', email), put(path(x.id) + '/answeredAt', nowIso)], 'server · finished goods correction rejected');
      return { ok: true, op: 'reject', id: x.id };
    }

    // approve
    await t.lock('fg-corr:' + x.id);
    const q = await t.get(path(x.id));
    if (!q || q.status !== 'pending') throw new Error('That request is no longer waiting.');
    const answer = (status: string, note?: string) => [put(path(x.id) + '/status', status), ...(note ? [put(path(x.id) + '/note', note)] : []),
      put(path(x.id) + '/answeredBy', email), put(path(x.id) + '/answeredAt', nowIso)];
    const first = await t.get('pt_fgiLedger/' + x.id);
    if (!first || !first.txnType) {
      await t.save(answer('closed', 'the entry was already gone'), 'server · finished goods correction closed');
      return { ok: true, op: 'approve', id: x.id, closed: true, text: 'That entry has already been deleted — the request has been closed.' };
    }
    const c = (q.change && typeof q.change === 'object' ? q.change : {}) as Record<string, any>;
    await lockSkus(t, [s(first.sku), s(c.sku)]);
    const r = await t.get('pt_fgiLedger/' + x.id);
    if (!r || !r.txnType) throw new Error('That entry was deleted a moment ago — press Approve again to close the request.');
    r._id = r._id || x.id;
    // changed since it was asked? then what the request says it "was" is no longer true
    const snap = q.snapshot || {};
    if (['txnType', 'sku', 'qty'].some(f => String(snap[f]) !== String(r[f])) && !x.again)
      throw new Error('That entry has been changed since the request was made. Approve again to apply the request on top of it.');
    if (q.kind === 'delete') {
      const plan = await planDelete(t, [x.id], d, nowIso);
      refuseDelete(plan);
      await givePressBack(t, plan);
      await t.save(plan.changes.concat(answer('approved')), 'server · finished goods correction approved (removed)');
      return { ok: true, op: 'approve', id: x.id, removed: plan.gone, notes: plan.notes, text: `Correction approved for ${q.sku} (asked by ${s(q.by).split('@')[0]}) — the entry is removed.` };
    }
    const e = await planEdit(t, sql, r, c, d, email, nowIso, { requestedBy: q.by });
    await t.save(e.changes.concat(answer('approved')), 'server · finished goods correction approved');
    return { ok: true, op: 'approve', id: x.id, changed: Object.keys(e.was), text: `Correction approved for ${q.sku} (asked by ${s(q.by).split('@')[0]}) · ${e.sku} now reads ${e.stockAfter}.` };
  }, email);
}
