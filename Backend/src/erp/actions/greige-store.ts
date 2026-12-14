/* ACTION · GREIGE DESK, PART 2 — issue to the RFD processor, receive RFD back, and the two approvals (9 Dec, stock phase part 6).
 *
 * Same desk, same lock ("greige-desk") as part 1 (greige-po.ts), so a lot cannot be received and issued by two people at once.
 *   ISSUE      greige of one PO's lots to ONE RFD processor, bale by bale (part of a bale may go) or by metres for a lot that came without bales.
 *              OUR RFD challan number is given here (RIDHI/RFD/nnn, its own series) — never typed; issued today whatever a box says.
 *   RFD BACK   thans back against the lots of one PO, on the processor's challan number. A lot closes by itself at 95% of the metres sent
 *              or when the person says nothing more is coming; a closed lot that shrank more than 5% WAITS for approval and does not count.
 *              A date other than today is saved on today with the typed day as a request for accounts (like a greige receipt).
 *   DECIDE     approve / reject a shrinkage receipt (section gdappr); approve / refuse a changed receive date (section gdpoappr), together for
 *              the whole greige challan, refusal needs a reason.
 * Rights are the page's sections: gdesk (issue, receive), gdappr, gdpoappr; admin holds all. Never a vendor.
 * Ids come from the request, so a repeat writes nothing twice. */

import { txKit, requestKey } from './tx-kit.ts';
import { s, num, r1, nf, fmtD, isDay, todayIndia, fabQty, fabLots, lotBales, rfdChNewNo, processorsOf, fabRfdOfGreige, rrLotCloses, rrShrink, rrSentOn, RR_SHRINK_LIMIT } from '../greige-rules.ts';
import type { Row } from '../greige-rules.ts';
import { GD_NODE, GD_NO_DESK, GD_NO_RIGHT, may, rowsOf, listOf } from './greige-po.ts';
import type { GdDeps } from './greige-po.ts';

export const NOT_SHRINK_APPROVER = 'Only someone with "Greige Desk — approve shrinkage" may decide this receipt.';
export const NOT_DATE_APPROVER = 'Only Ravi, or the accounts head, can decide a changed receive date.';

export type StoreInput =
  | { op: 'issue'; requestId: string; poNo: string; processor: string; lr?: string; rate?: number | string; remark?: string;
      lots: { lot: string; bales?: { than: string; m?: number | string }[]; qty?: number | string }[] }
  | { op: 'rfd-receive'; requestId: string; poNo: string; no: string; date: string; lots: { lot: string; thans: { than?: string; m: number | string }[]; last?: boolean }[] }
  | { op: 'rfd-decide'; id: string; approve: boolean }
  | { op: 'date-decide'; id: string; approve: boolean; reason?: string };

const idOk = (v: unknown) => typeof v === 'string' && /^[\w.-]{2,100}$/.test(v);
const NUM_MAX = 9_999_999.99;

export function checkStoreInput(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (!['issue', 'rfd-receive', 'rfd-decide', 'date-decide'].includes(x.op)) return 'Pick what to do.';
  if (x.op === 'rfd-decide' || x.op === 'date-decide') {
    if (!idOk(x.id)) return 'Which receipt?';
    if (typeof x.approve !== 'boolean') return 'Approve it or turn it down.';
    return s(x.reason).length > 300 ? 'The reason is too long.' : '';
  }
  if (typeof x.requestId !== 'string' || x.requestId.length < 8 || x.requestId.length > 100) return 'The request has no id (requestId). Refresh the page and try again.';
  if (!s(x.poNo) || s(x.poNo).length > 80) return 'Which PO?';
  if (!Array.isArray(x.lots) || !x.lots.length || x.lots.length > 60) return x.op === 'issue' ? 'Tick the bales that are going out.' : 'Type at least one than with its metres.';
  for (const l of x.lots) if (!l || !s(l.lot) || s(l.lot).length > 40) return 'A lot is not valid.';
  if (x.op === 'issue') {
    if (!s(x.processor)) return 'Choose the RFD processor the greige is going to.';
    if (s(x.processor).length > 120 || s(x.lr).length > 100 || s(x.remark).length > 300) return 'A box is too long.';
    if (s(x.rate) !== '' && !(num(x.rate) > 0 && num(x.rate) <= NUM_MAX)) return 'The processing rate is a number above 0, or leave it blank.';
    for (const l of x.lots) {
      if (l.bales != null && (!Array.isArray(l.bales) || l.bales.length > 500 || l.bales.some((b: any) => !b || !s(b.than) || s(b.than).length > 40 || num(b.m) > NUM_MAX))) return 'A bale is not valid.';
      if (num(l.qty) > NUM_MAX) return 'The metres are not valid.';
    }
    return '';
  }
  if (!s(x.no)) return 'Type the processor’s challan number.';
  if (s(x.no).length > 60) return 'The challan number is too long.';
  if (!isDay(x.date)) return 'Put the date it came.';
  for (const l of x.lots) {
    if (!Array.isArray(l.thans) || l.thans.length > 500 || l.thans.some((t: any) => !t || num(t.m) > NUM_MAX || s(t.than).length > 40)) return 'A than is not valid.';
  }
  return '';
}

export async function greigeStore(email: string, x: StoreInput, d: GdDeps): Promise<any> {
  const bad = checkStoreInput(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  // the two decisions need only their own section (the accounts head's bell opens them without the desk); issue / receive need the desk
  if ((x.op === 'issue' || x.op === 'rfd-receive') && !may(p, 'gdesk')) throw new Error(GD_NO_RIGHT);
  if (x.op === 'rfd-decide' && !may(p, 'gdappr')) throw new Error(NOT_SHRINK_APPROVER);
  if (x.op === 'date-decide' && !may(p, 'gdpoappr')) throw new Error(NOT_DATE_APPROVER);
  const nowMs = d.now(), nowIso = new Date(nowMs).toISOString(), today = todayIndia(nowMs);
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('greige-desk');
    const put = (path: string, v: unknown) => ({ k: 'put', p: path, v, t: nowIso });
    const co = await t.get(`${GD_NODE}/co`);
    if (!co || typeof co !== 'object') throw new Error(GD_NO_DESK);
    const fab = rowsOf(await t.get(`${GD_NODE}/fab`));

    // ---------- DECIDE a shrinkage receipt ----------
    if (x.op === 'rfd-decide') {
      const r = fab.find(f => f.id === x.id);
      if (!r || r.txnType !== 'RECEIVE_RFD' || !r.approval) throw new Error('That receipt is not waiting for approval.');
      if (r.approval.status !== 'pending') throw new Error('Already decided — this receipt is not waiting any more.');
      const next = { ...r, approval: { ...r.approval, status: x.approve ? 'approved' : 'rejected', by: email, on: today } };
      await t.save([put(`${GD_NODE}/fab/${r.id}`, next)], 'server · greige shrinkage decided');
      return { ok: true, op: x.op, id: r.id, text: x.approve ? `Approved: ${nf(fabQty(r))} m of RFD on ${r.lot} is in stock (${r.approval.pct}% shrinkage).` : `Rejected: the receipt on ${r.lot} does not count. Receive it again with the right thans.` };
    }

    // ---------- DECIDE a changed receive date ----------
    if (x.op === 'date-decide') {
      const r = fab.find(f => f.id === x.id);
      if (!r || !r.dateAsk || r.dateAsk.status !== 'waiting') throw new Error('Already decided — this date is not waiting any more.');
      if (!x.approve && !s(x.reason)) throw new Error('Type why the date is refused, so the store knows.');
      // a greige challan's receipts (one per lot) are decided together; an RFD receipt alone
      const rows = r.txnType === 'RECEIVE_GREIGE' && r.chId ? fab.filter(f => f.txnType === 'RECEIVE_GREIGE' && f.dateAsk && f.dateAsk.status === 'waiting' && f.chId === r.chId) : [r];
      const changes = rows.map(row => {
        const ask = row.dateAsk;
        const decided = { ...ask, status: x.approve ? 'approved' : 'refused', decidedBy: email, decidedAt: nowIso, ...(x.approve ? {} : { why: s(x.reason) }) };
        return put(`${GD_NODE}/fab/${row.id}`, { ...row, dateAsk: decided, ...(x.approve ? { date: ask.date } : {}) });
      });
      await t.save(changes, 'server · greige date decided');
      return { ok: true, op: x.op, ids: rows.map(f => f.id), text: x.approve ? 'Approved: the receipt now carries the date asked.' : 'Refused: the receipt stays on today.' };
    }

    const po = rowsOf(await t.get(`${GD_NODE}/gpo`)).find(g => g.poNo === s(x.poNo));
    if (!po) throw new Error('That PO is not on the desk any more.');
    const key = requestKey(email, 'greige-store-' + x.op, x.requestId);
    if (fab.some(f => String(f.id).startsWith(key + '-'))) return { ok: true, op: x.op, repeat: true, text: 'This request was already saved.' };
    const mst = listOf(await t.get(`${GD_NODE}/mst`));
    const lots = fabLots(fab);
    const lotOf = (name: string) => lots.find(g => g.lot === s(name));
    const poLots = lots.filter(g => s(g.poNo).toUpperCase() === s(po.poNo).toUpperCase());
    const seen = new Set<string>();
    for (const l of x.lots) { if (seen.has(s(l.lot))) throw new Error(`Lot ${s(l.lot)} is on two lines.`); seen.add(s(l.lot)); }

    // ---------- ISSUE TO RFD ----------
    if (x.op === 'issue') {
      const ven = listOf(await t.get(`${GD_NODE}/ven`));
      const proc = processorsOf(ven, fab).find(n => n.toLowerCase() === s(x.processor).toLowerCase());
      if (!proc) throw new Error(`"${s(x.processor)}" is not an RFD processor in Master data.`);
      const chNo = rfdChNewNo(co, fab);   // given here, at the moment of saving, so two windows never take one number
      const rate = s(x.rate) === '' ? 0 : num(x.rate);
      const rows: Row[] = [], errs: string[] = [];
      let n = 0;
      for (const l of x.lots) {
        const g = lotOf(l.lot);
        if (!g || !poLots.includes(g) || g.greigeLeft <= 0.05) { errs.push(`Lot ${s(l.lot)} has no greige of ${po.poNo} in the store to send.`); continue; }
        if (g.greigeIn <= 0) { errs.push(`Lot ${g.lot} has no greige against it.`); continue; }
        const bales = lotBales(fab, g.lot);
        let q = 0;
        const row: Row = { id: `${key}-${++n}`, date: today, lot: g.lot, fabricType: g.fabricType, txnType: 'ISSUE_TO_RFD', party: proc, bill: chNo, orderNo: po.poNo, done: false, by: email };
        if (bales.length) {
          const picked = (l.bales || []).filter(b => s(b.than));
          if (!picked.length) continue;   // nothing ticked on this lot
          row.bales = []; row.baleM = {};
          const dup = new Set<string>();
          for (const pk of picked) {
            const b = bales.find(x2 => x2.than === s(pk.than));
            if (!b) { errs.push(`Lot ${g.lot} · Bale ${s(pk.than)} is not in the store.`); continue; }
            if (dup.has(b.than)) { errs.push(`Lot ${g.lot} · Bale ${b.than} is ticked twice.`); continue; }
            dup.add(b.than);
            const m = s(pk.m) === '' ? b.m : num(pk.m);
            if (!(m > 0)) { errs.push(`Lot ${g.lot} · Bale ${b.than}: type the metres to send.`); continue; }
            if (m > b.m + 0.05) { errs.push(`Lot ${g.lot} · Bale ${b.than} has only ${nf(r1(b.m))} m. Send ${nf(r1(b.m))} m or less from it, and tick another bale for the rest.`); continue; }
            row.bales.push(b.than); row.baleM[b.than] = r1(m); q += m;
          }
          q = r1(q);
        } else q = r1(num(l.qty));
        if (!(q > 0)) continue;
        if (q > g.greigeLeft + 1e-9) { errs.push(`Only ${nf(g.greigeLeft)} m is left in lot ${g.lot} (${nf(g.greigeIn)} received, ${nf(g.toRfd)} already sent).`); continue; }
        row.qty = q;
        if (s(x.remark)) row.remark = s(x.remark);
        if (s(x.lr)) row.lr = s(x.lr);
        if (rate > 0) row.rate = rate;
        rows.push(row);
      }
      if (errs.length) throw new Error([...new Set(errs)].join(' '));
      if (!rows.length) throw new Error('Tick the bales that are going out.');
      await t.save(rows.map(r => put(`${GD_NODE}/fab/${r.id}`, r)), 'server · greige issued to RFD');
      const m = r1(rows.reduce((a, r) => a + r.qty, 0)), nb = rows.reduce((a, r) => a + (r.bales || []).length, 0);
      return { ok: true, op: 'issue', challan: chNo, rows: rows.map(r => r.id), lots: rows.map(r => r.lot), metres: m,
        text: `RFD challan ${chNo}: ${nb ? nf(nb) + ' bale(s), ' : ''}${nf(m)} m of greige from ${po.poNo} sent to ${proc} (${rows.map(r => r.lot).join(', ')}).` };
    }

    // ---------- RECEIVE RFD ----------
    const no = s(x.no);
    const todo = x.lots.filter(l => (l.thans || []).some(th => num(th.m) > 0));
    if (!todo.length) throw new Error('Type at least one than with its metres.');
    if (x.date > today) throw new Error(`It cannot have come after today (${fmtD(today)}).`);
    const sent = rrSentOn(fab, todo.map(l => s(l.lot)));
    if (sent && x.date < sent) throw new Error(`It cannot have come before ${fmtD(sent)}, when the greige was sent for RFD.`);
    const typed = x.date !== today ? { dateAsk: { at: nowIso, by: email, date: x.date, status: 'waiting' } } : {};
    const rows: Row[] = [], held: string[] = [], errs: string[] = [];
    let n = 0;
    for (const l of todo) {
      const g = lotOf(l.lot);
      if (!g || !poLots.includes(g)) { errs.push(`Lot ${s(l.lot)} is not a lot of ${po.poNo}.`); continue; }
      if (fab.some(f => f.lot === g.lot && f.txnType === 'RECEIVE_RFD' && f.approval && f.approval.status === 'pending')) { errs.push(`A receipt on lot ${g.lot} is waiting for approval. Nothing more can be received on this lot until it is decided.`); continue; }
      const ps = l.thans.filter(th => num(th.m) > 0).map(th => ({ than: s(th.than) || '—', m: r1(num(th.m)) }));
      const q = r1(ps.reduce((a, th) => a + th.m, 0));
      const rfd = fabRfdOfGreige(mst, g.fabricType) || g.fabricType;
      if (g.closed) { errs.push(`Lot ${g.lot} was closed when the last challan came in. Nothing more is expected back from the processor on it.`); continue; }
      if (g.withProcessor <= 1e-9) { errs.push(`Lot ${g.lot} has nothing out at a processor.`); continue; }
      if (q > g.withProcessor + 1e-9) { errs.push(`Only ${nf(g.withProcessor)} m of lot ${g.lot} is out there. More has come back than went — check the challan.`); continue; }
      const dup = new Set<string>();
      for (const th of ps) if (th.than !== '—') { if (dup.has(th.than)) errs.push(`${g.lot}: than ${th.than} is typed twice.`); dup.add(th.than); }
      const closes = rrLotCloses(g, q, l.last === true), sh = rrShrink(g, q, closes);
      const row: Row = { id: `${key}-${++n}`, lot: g.lot, fabricType: rfd, txnType: 'RECEIVE_RFD', qty: q, party: g.processor, bill: no, orderNo: g.poNo, final: closes, pieces: ps, done: false, by: email, date: today, ...typed };
      if (sh.need) { row.approval = { status: 'pending', pct: sh.pct, askedBy: email, at: today }; held.push(`${g.lot} (${sh.pct}%)`); }
      rows.push(row);
    }
    if (errs.length) throw new Error([...new Set(errs)].join(' '));
    await t.save(rows.map(r => put(`${GD_NODE}/fab/${r.id}`, r)), 'server · RFD received');
    const m = r1(rows.reduce((a, r) => a + r.qty, 0));
    return { ok: true, op: 'rfd-receive', rows: rows.map(r => r.id), metres: m, waiting: held,
      text: `${nf(m)} m of RFD received against ${po.poNo}.${held.length ? ` Waiting for approval: ${held.join(', ')} shrank more than ${RR_SHRINK_LIMIT}%.` : ''}` };
  }, email);
}
