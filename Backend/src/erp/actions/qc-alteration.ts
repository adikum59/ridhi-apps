/* ACTION · QC ALTERATION — issue for alteration, edit, delete, receive back (9 Dec).
 *
 * Page: Replenish-App/src/app/production/quality-control.js (qciSave, qcEditCheck, qcEditIssue, qcSaveReturn / qcWriteReturn; the
 * reasons from production/reject-reason.js). The Cutting tab and "Waiting for QC" (qc-pass.ts) are not here. Today the page works out
 * what may still be issued from its own copy and writes with ptPut / ptDelete / ptPatch; here, as the signed-in person, in ONE
 * transaction each, under the SAME per-SKU lock as qc-pass ('qc|<SKU>'), with this SKU's checks, issues and returns read fresh:
 *   issue    employment type + employee (named; checked against the employee list when the list is given), a SKU QC flagged, whole pieces
 *            above 0, never more than flagged minus already issued; id qci_<key of the request>, so a repeat writes nothing twice
 *   edit     target 'issue' (pt_qcIssuance): employee, pieces (inside flagged - issued elsewhere, never below what is already back),
 *            remarks, date (admin).  target 'check' (pt_qcChecks): checked-by, checked / alteration / rejected, the reject reason,
 *            remarks, date (admin) — checked stays inside received - checked elsewhere, alteration cannot drop below what is issued
 *   delete   ADMIN only. An issue: refused once pieces have come back on it. A check: refused when what is issued would be left standing
 *            on nothing. Spotting / touching rows and scrapped-after-alteration rows belong to something else and are refused.
 *   receive  against ONE issue: whole pieces, never more than still out, mended + still wrong = what came back, a reason for the
 *            still-wrong pieces; they are scrapped as a QC rejection on the SKU's oldest unfinished order (the page's qcAltScrapChecks),
 *            written together with the return, all or none
 * Rights: issue = admin, "Can edit production entries" (prodEdit) or the QC tab 'qcalt'; edit / receive = admin or prodEdit (the page's
 * ptCanEdit); delete = admin. Never a vendor. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey, valuesOf } from './tx-kit.ts';
import { REJ_REASONS, istStamp } from './qc-pass.ts';

export const QCA_NO_ISSUE = 'Issuing pieces for alteration needs permission. Ask an admin to give you the "QC — issue for alteration" tab or "Can edit production entries".';
export const QCA_NO_EDIT = 'Changing an entry needs permission. Ask an admin to switch on "Can edit production entries" for your account — you can still add new entries.';
export const QCA_NO_DELETE = 'Only an admin can delete a QC entry.';
export interface QcaPerms { admin?: boolean; vendor?: boolean; prodEdit?: boolean; tabs?: string[] }
export interface QcaDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<QcaPerms | null>;
  now: () => number;
  /** the employee as the list spells them (page: ptEmpsOfType(type) → emp[1]), or null when not on the type's list. Not given = any named person. */
  employeeOf?: (sql: Sql, type: string, name: string) => Promise<string | null>;
  /** the SKU's oldest unfinished order ('' when none) — where still-wrong pieces are scrapped (page: qcScrapOrderOf). Not given = a return with still-wrong pieces is refused. */
  scrapOrderOf?: (sql: Sql, sku: string) => Promise<string>;
}
export interface QcaInput {
  requestId: string; op: 'issue' | 'edit' | 'delete' | 'receive';
  target?: 'issue' | 'check'; id?: string;                       // edit / delete: which record
  sku?: string; employmentType?: string; employee?: string; pieces?: number | string;     // issue (edit issue: employee, pieces)
  issuanceId?: string; receivedBy?: string; received?: number | string; reworkedOk?: number | string; stillRejected?: number | string;   // receive
  checkedBy?: string; checked?: number | string; forAlteration?: number | string; rejected?: number | string;                          // edit check
  rejWhy?: string; rejNote?: string; remarks?: string; date?: string;                                                               // date: admin, YYYY-MM-DD
}

const s = (v: unknown) => String(v == null ? '' : v).trim();
const uc = (v: unknown) => s(v).toUpperCase();
const nf = (n: number) => Number(n).toLocaleString('en-US');
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const ID_OK = /^[A-Za-z0-9_-]{3,80}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PCS = 1_000_000;

/** reject-reason.js ONE NUMBER RULE: whole pieces, not below 0, above 0 unless zeroOk. '' when fine, else what to fix; value in `out`. */
function wholeErr(raw: unknown, label: string, zeroOk: boolean, out: { n: number }): string {
  const t = s(raw);
  if (!t) { out.n = 0; return zeroOk ? '' : `${label}: type a number.`; }
  const n = Number(t);
  if (!Number.isFinite(n)) return `${label}: "${t}" is not a number.`;
  if (n < 0) return `${label} cannot be below 0 — you typed ${t}.`;
  if (!Number.isInteger(n)) return `${label} must be whole pieces — you typed ${t}.`;
  if (n === 0 && !zeroOk) return `${label} must be more than 0.`;
  if (n > MAX_PCS) return `${label} is too many pieces — ${nf(MAX_PCS)} at most.`;
  out.n = n; return '';
}
const whole = (raw: unknown, label: string, zeroOk = false): number => {
  const o = { n: 0 }, e = wholeErr(raw, label, zeroOk, o);
  if (e) throw new Error(e);
  return o.n;
};

/** rejWhyErr (the page's switch lineHold is the rule now): pieces rejected need one of the listed reasons; "Other" needs a note. */
function reasonErr(pcs: number, why: string, note: string): string {
  if (!(pcs > 0)) return '';
  if (!REJ_REASONS.includes(why)) return `Pick why the ${nf(pcs)} piece(s) were rejected.`;
  if (why === 'Other' && !note) return 'Type a short note saying why — "Other" needs one.';
  return '';
}
const reasonOf = (pcs: number, why: string, note: string) => (pcs > 0 && why ? { rejWhy: why, ...(note ? { rejNote: note } : {}) } : {});

/** ptStampFrom: the picked day, the time that was already on the record. */
function stampFrom(old: unknown, day: string, nowMs: number): string {
  const m = s(old).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})[,\s]+(\d{1,2}):(\d{2})/);
  if (!m) return istStamp(nowMs, day);
  const [y, mo, d] = day.split('-').map(Number), p = (n: number) => String(n).padStart(2, '0');
  return `${p(d || 1)}/${p(mo || 1)}/${y}, ${p(+m[4]!)}:${m[5]}`;
}

export function checkQca(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!['issue', 'edit', 'delete', 'receive'].includes(x.op)) return 'Say whether to issue, edit, delete or receive back.';
  if (x.op === 'edit' || x.op === 'delete') {
    if (x.target !== 'issue' && x.target !== 'check') return 'Say whether this is an alteration issue or a QC check.';
    if (!ID_OK.test(s(x.id))) return 'Which entry is this? Press Refresh and try again.';
  }
  if (x.op === 'receive' && !ID_OK.test(s(x.issuanceId))) return 'Pick what is coming back.';
  for (const k of ['employmentType', 'employee', 'receivedBy', 'checkedBy', 'remarks', 'rejNote', 'sku']) if (s(x[k]).length > 500) return 'A text box is too long (500 letters at most).';
  if (x.date !== undefined && x.date !== null && x.date !== '' && !DAY.test(s(x.date))) return 'The date must look like 2026-12-03.';
  return '';
}

const mayIssue = (p: QcaPerms | null) => !!p && !p.vendor && !!(p.admin || p.prodEdit || (Array.isArray(p.tabs) && p.tabs.includes('qcalt')));
const mayEdit = (p: QcaPerms | null) => !!p && !p.vendor && !!(p.admin || p.prodEdit);

export async function qcAlteration(email: string, x: QcaInput, d: QcaDeps): Promise<any> {
  const bad = checkQca(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (x.op === 'issue' ? !mayIssue(p) : !mayEdit(p)) throw new Error(x.op === 'issue' ? QCA_NO_ISSUE : QCA_NO_EDIT);
  if (x.op === 'delete' && p!.admin !== true) throw new Error(QCA_NO_DELETE);
  if (s(x.date) && p!.admin !== true) throw new Error('Only an admin can change the date of an entry.');
  const nowMs = d.now(), nowIso = new Date(nowMs).toISOString();

  return d.tx(async sql => {
    const t = txKit(sql);
    const listOf = async (path: string, sku: string) => valuesOf(await t.get(path, 'sku', sku)).filter(r => uc(r.sku) === sku);
    /** this SKU's checks and issues, fresh, and the totals the page counts (qcAltTotal, qcIssuedTotal) */
    const figures = async (sku: string) => {
      const checks = await listOf('pt_qcChecks', sku), issues = await listOf('pt_qcIssuance', sku);
      return { checks, issues, alt: checks.reduce((a, r) => a + num(r.forAlteration), 0), iss: issues.reduce((a, r) => a + num(r.pieces), 0) };
    };
    const backOf = async (issuanceId: string) =>
      valuesOf(await t.get('pt_qcReturns', 'issuanceId', issuanceId)).filter(r => s(r.issuanceId) === issuanceId).reduce((a, r) => a + num(r.received), 0);

    /* ---- issue ---- */
    if (x.op === 'issue') {
      const type = s(x.employmentType), name = s(x.employee), sku = uc(x.sku);
      if (!type) throw new Error('Select the employment type.');
      if (!name) throw new Error('Select the employee.');
      const emp = d.employeeOf ? await d.employeeOf(sql, type, name) : name;
      if (!emp) throw new Error(`"${name}" is not on the ${type} list.`);
      if (!sku) throw new Error('Select a QC-flagged article.');
      const pcs = whole(x.pieces, 'Pieces', false);
      await t.lock('qc|' + sku);
      const id = 'qci_' + requestKey(email, 'qc-alteration', x.requestId);
      const had: any = await t.get('pt_qcIssuance/' + id);
      if (had && had.sku) return { ok: true, repeat: true, id, sku: uc(had.sku), pieces: num(had.pieces) };
      const f = await figures(sku), avail = f.alt - f.iss;
      if (f.alt <= 0) throw new Error(`Nothing has been flagged for alteration on ${sku} — record a QC check first.`);
      if (pcs > avail) throw new Error(`Only ${nf(avail)} piece(s) available to issue for ${sku} — identified ${nf(f.alt)}, already issued ${nf(f.iss)}.`);
      const like = f.checks.find(r => s(r.articleType) || s(r.color)) || {};     // what the SKU is, as its own checks spell it
      const rec = { id, date: istStamp(nowMs), employee: emp, employmentType: type, brand: s(like.brand), articleType: s(like.articleType), subtype: s(like.subtype),
        color: s(like.color), size: s(like.size), sku, pieces: pcs, remarks: s(x.remarks), addedBy: email, addedAt: nowIso };
      await t.save([{ k: 'put', p: 'pt_qcIssuance/' + id, v: rec, t: nowIso }], 'server · QC alteration issue');
      return { ok: true, repeat: false, id, sku, pieces: pcs, employee: emp, left: avail - pcs };
    }

    /* ---- receive back ---- */
    if (x.op === 'receive') {
      const issuanceId = s(x.issuanceId), iss: any = await t.get('pt_qcIssuance/' + issuanceId);
      if (!iss || !s(iss.sku)) throw new Error('That issue is not on the list any more — press Refresh.');
      const sku = uc(iss.sku);
      await t.lock('qc|' + sku);
      const id = 'qcr_' + requestKey(email, 'qc-alteration', x.requestId);
      const had: any = await t.get('pt_qcReturns/' + id);
      if (had && had.issuanceId) return { ok: true, repeat: true, id, sku, received: num(had.received) };
      const by = s(x.receivedBy);
      if (!by) throw new Error('Say who received them.');
      const got = whole(x.received, 'Pieces back', false), ok = whole(x.reworkedOk, 'Mended', true), badPcs = whole(x.stillRejected, 'Still wrong', true);
      const pend = Math.max(0, num(iss.pieces) - await backOf(issuanceId));
      if (got > pend) throw new Error(`Only ${nf(pend)} piece(s) are still out with ${s(iss.employee) || 'them'} on this issue.`);
      if ((ok || badPcs) && ok + badPcs !== got) throw new Error(`Mended + still wrong (${nf(ok + badPcs)}) must equal what came back (${nf(got)}).`);
      const why = s(x.rejWhy), note = s(x.rejNote), whyErr = reasonErr(badPcs, why, note);
      if (whyErr) throw new Error(whyErr);
      let order = '';
      if (badPcs > 0) {
        if (!d.scrapOrderOf) throw new Error('The order for scrapped pieces cannot be worked out on this server yet, so pieces that are still wrong cannot be received back here — nothing was saved.');
        order = s(await d.scrapOrderOf(sql, sku)).toUpperCase();
      }
      const ret = { id, date: istStamp(nowMs), issuanceId, receivedBy: by, employee: s(iss.employee), employmentType: s(iss.employmentType), brand: s(iss.brand),
        articleType: s(iss.articleType), subtype: s(iss.subtype), color: s(iss.color), size: s(iss.size), sku, received: got, reworkedOk: ok, stillRejected: badPcs,
        remarks: s(x.remarks), addedBy: email, addedAt: nowIso };
      const changes: object[] = [{ k: 'put', p: 'pt_qcReturns/' + id, v: ret, t: nowIso }];
      if (order) {      // qcAltScrapChecks: checked and passed stay 0 — these pieces were counted when first checked
        const scrap = { id: 'qc_' + id, date: istStamp(nowMs), checkedBy: by, brand: ret.brand, articleType: ret.articleType, subtype: ret.subtype, color: ret.color, size: ret.size,
          sku, orderNo: order, checked: 0, ok: 0, forAlteration: 0, rejected: badPcs, altReturnId: id, from: 'alteration', remarks: 'Still wrong after alteration — scrapped',
          addedBy: email, addedAt: nowIso, ...reasonOf(badPcs, why, note) };
        changes.push({ k: 'put', p: 'pt_qcChecks/' + scrap.id, v: scrap, t: nowIso });
      }
      await t.save(changes, 'server · QC alteration receive back');      // the return and its rejection, all or none
      return { ok: true, repeat: false, id, sku, received: got, mended: ok, stillWrong: badPcs, stillOut: pend - got, scrappedOn: order };
    }

    /* ---- edit / delete ---- */
    const isIssue = x.target === 'issue', path = (isIssue ? 'pt_qcIssuance/' : 'pt_qcChecks/') + s(x.id);
    const r: any = await t.get(path);
    if (!r || !s(r.sku)) {
      if (x.op === 'delete') return { ok: true, repeat: true, id: s(x.id), removed: 0 };       // already gone: a second press is not an error
      throw new Error('That entry is not on the list any more — press Refresh.');
    }
    const sku = uc(r.sku);
    await t.lock('qc|' + sku);
    const cur: any = await t.get(path);                // read again under the lock
    if (!cur || !s(cur.sku)) { if (x.op === 'delete') return { ok: true, repeat: true, id: s(x.id), removed: 0 }; throw new Error('That entry is not on the list any more — press Refresh.'); }
    const f = await figures(sku);
    if (!isIssue) {
      if (cur.dept || cur.refId) throw new Error('This one belongs to Spotting & touching — it cannot be edited here.');
      if (cur.altReturnId) throw new Error('These pieces were scrapped when they came back from alteration — this one cannot be edited here.');
    }

    if (x.op === 'delete') {
      if (isIssue) {
        const back = await backOf(s(cur.id) || s(x.id));
        if (back > 0) throw new Error(`${nf(back)} piece(s) have already come back on this issue — delete those returns first (they cannot be deleted here).`);
      } else if (f.alt - num(cur.forAlteration) < f.iss) {
        throw new Error(`${nf(f.iss)} piece(s) of ${sku} have already been issued for alteration — deleting this check would leave that standing on nothing.`);
      }
      await t.save([{ k: 'put', p: path, v: null, t: nowIso }], 'server · QC alteration delete ' + (isIssue ? 'issue' : 'check'));
      return { ok: true, repeat: false, id: s(x.id), removed: 1 };
    }

    // edit
    const day = s(x.date), date = day ? stampFrom(cur.date, day, nowMs) : cur.date;
    if (isIssue) {
      const pcs = whole(x.pieces, 'Pieces', false), employee = s(x.employee);
      if (!employee) throw new Error('Enter the employee.');
      const avail = f.alt - f.iss + num(cur.pieces);
      if (pcs > avail) throw new Error(`Only ${nf(avail)} piece(s) available to issue for ${sku} — identified ${nf(f.alt)}, already issued elsewhere ${nf(f.iss - num(cur.pieces))}.`);
      const back = await backOf(s(cur.id) || s(x.id));
      if (pcs < back) throw new Error(`${nf(back)} piece(s) have already come back on this issue — pieces cannot drop to ${nf(pcs)}.`);
      const next = { ...cur, employee, pieces: pcs, remarks: s(x.remarks), date, editedBy: email, editedAt: nowIso };
      await t.save([{ k: 'put', p: path, v: next, t: nowIso }], 'server · QC alteration edit issue');
      return { ok: true, repeat: false, id: s(x.id), sku, pieces: pcs };
    }
    const ch = whole(x.checked, 'Pieces checked', false), al = whole(x.forAlteration, 'For alteration', true), rj = whole(x.rejected, 'Rejected', true);
    if (al + rj > ch) throw new Error(`For alteration + rejected (${nf(al + rj)}) is more than the ${nf(ch)} checked.`);
    const why = s(x.rejWhy), note = s(x.rejNote), wasOld = num(cur.rejected) > 0 && !cur.rejWhy;
    if (wasOld && (rj > num(cur.rejected) || why))      // rejOldErr: a rejection from before reasons were asked may not grow or turn into scrap
      throw new Error(`These ${nf(num(cur.rejected))} rejected pieces were recorded before a reason was asked and count as before — record any more rejected pieces as a new QC check, with their reason.`);
    const needReason = rj > num(cur.rejected) || cur.rejWhy || why ? rj : 0;      // rejEditPcs
    const whyErr = reasonErr(needReason, why, note);
    if (whyErr) throw new Error(whyErr);
    const base = valuesOf(await t.get('pt_baseData', 'sku', sku)).filter(b => uc(b.sku) === sku);
    const received = base.reduce((a, b) => a + num(b.receivedPieces), 0), checkedAll = f.checks.reduce((a, c) => a + num(c.checked), 0);
    const avail = received - checkedAll + num(cur.checked);       // this row's own pieces come out of the ceiling
    if (ch > avail) throw new Error(`Only ${nf(avail)} piece(s) available to check for ${sku}.`);
    const altAfter = f.alt - num(cur.forAlteration) + al;
    if (altAfter < f.iss) throw new Error(`${nf(f.iss)} piece(s) of ${sku} have already been issued for alteration — for-alteration cannot drop to ${nf(altAfter)}.`);
    const next: any = { ...cur, checkedBy: s(x.checkedBy) || cur.checkedBy, checked: ch, forAlteration: al, rejected: rj, ok: ch - al - rj, remarks: s(x.remarks), date, editedBy: email, editedAt: nowIso };
    delete next.rejWhy; delete next.rejNote;
    Object.assign(next, reasonOf(rj, why, note));
    await t.save([{ k: 'put', p: path, v: next, t: nowIso }], 'server · QC alteration edit check');
    return { ok: true, repeat: false, id: s(x.id), sku, checked: ch };
  }, email);
}
