/* ACTION · GREIGE DESK, PART 1 — the PO (raise, edit, close, cancel, reopen, the store's close request) and receiving greige (9 Dec, stock phase part 6).
 *
 * Today (Replenish-App/src/app/flow/greige-desk.js) the desk reads the whole node pt_gdTest into the browser and writes back the PO or
 * ledger rows that changed. Two people can take the same PO number or the same lot number, and a close is decided on a copy that may be old.
 * Here, as the signed-in person, in ONE transaction under ONE lock ("greige-desk"):
 *   the right, by the section the page uses: gdesk (raise, edit, receive); gdpo (close / cancel / reopen / "last challan" closes at once);
 *   gdpoappr (decide the store's close request); admin holds all. Never a vendor.
 *   the PO, the ledger and the masters are read FRESH inside the lock; numbers (PO, lot, supplement PO) are given HERE, not typed
 *   SAVE      new PO: number and date by the server (RIDHI/PO/GREIG/nnn, today in India); a supplier from Master data and fabrics the desk knows;
 *             edit: only an open PO (not received, closed or cancelled); a line cannot go below what has come; the supplier stays once anything came
 *   RECEIVE   one challan against an open PO: a ledger row per fabric, each opening its OWN lot (given by the server); the challan number is
 *             not used twice by one supplier; 10% over what is due is the most a line takes, unless the person asks for a supplement PO for the extra;
 *             a date other than today is saved on today with the typed day as a request for accounts (dateAsk)
 *   CLOSE / CANCEL / REOPEN / DECIDE   the page's rules and words; every step is added to the PO's own history (po.log)
 * A repeat of a save or a receipt (same requestId) finds what the first one wrote and writes nothing again.
 *
 * WHAT IS NOT HERE: the page asks "someone else has put this on order since — raise anyway?" when a PO is raised from PPC's shortage; that
 * question stays with the page. The history lines carry the person's e-mail, where the page wrote their display name. */

import type { Sql } from '../../lib/pg.ts';
import { txKit, requestKey } from './tx-kit.ts';
import { s, num, r1, nf, fmtD, isDay, todayIndia, rdRoom, gpoProgress, gpoStatus, gpoTotals, gpoNewNo, supNoFor, gpoClose, gpoReopen, gpoCancel,
  gpoUncancel, gpoAskClose, gpoDecideAsk, gpoClearAsk, pickedMill, knownGreige, nextLotNo, lotName } from '../greige-rules.ts';
import type { Row } from '../greige-rules.ts';

export const GD_NODE = 'pt_gdTest';
export const GD_NO_DESK = 'Open the Greige Desk once first — it has not been set up yet.';
export const GD_NO_RIGHT = 'The Greige Desk is for the store and accounts. Ask an admin to switch on "Greige Desk — open" for your account.';
export const NOT_ACCOUNTS = 'Closing, cancelling and reopening a greige PO is for the accounts department. Ask them to do it.';
export const NOT_APPROVER = 'Only the accounts head approves closing a PO.';

export interface Perms { admin?: boolean; vendor?: boolean; tabs?: string[]; replTabs?: string[]; [k: string]: unknown }
export interface GdDeps {
  tx: <T>(work: (sql: Sql) => Promise<T>, asEmail: string) => Promise<T>;
  perms: (email: string) => Promise<Perms | null>;
  now: () => number;
}
export interface PoLineIn { rfd: string; greige: string; desc?: string; due: string; metres: number | string; rate: number | string; disc?: number | string }
export type PoInput =
  | { op: 'save'; requestId: string; id?: string; mill: string; pay?: string; disp?: string; dest?: string; terms?: string; other?: string; tc?: string; lines: PoLineIn[] }
  | { op: 'receive'; requestId: string; poNo: string; no: string; date: string; invoice?: string; lr?: string; transporter?: string; close?: boolean;
      lines: { li: number; pieces: { than?: string; m: number | string }[]; supplement?: boolean }[] }
  | { op: 'close' | 'reopen' | 'cancel' | 'uncancel'; poNo: string }
  | { op: 'decide'; poNo: string; approve: boolean; reason?: string };

/** may this person use the screen's section k (admin always) */
export const may = (p: Perms | null, k: string) => !!p && !p.vendor && (p.admin === true || ([] as string[]).concat(p.tabs || [], p.replTabs || []).includes(k));

const idOk = (v: unknown) => typeof v === 'string' && /^[\w.-]{2,100}$/.test(v);
const reqOk = (x: any) => typeof x.requestId === 'string' && x.requestId.length >= 8 && x.requestId.length <= 100;
const NUM_MAX = 9_999_999.99;
const long = (v: unknown, n: number) => s(v).length > n;

export function checkPoInput(x: any): string {
  if (!x || typeof x !== 'object') return 'Nothing was sent.';
  if (!['save', 'receive', 'close', 'reopen', 'cancel', 'uncancel', 'decide'].includes(x.op)) return 'Pick what to do with the PO.';
  if (x.op === 'close' || x.op === 'reopen' || x.op === 'cancel' || x.op === 'uncancel') return s(x.poNo) && s(x.poNo).length <= 80 ? '' : 'Which PO?';
  if (x.op === 'decide') {
    if (!s(x.poNo) || s(x.poNo).length > 80) return 'Which PO?';
    if (typeof x.approve !== 'boolean') return 'Approve it or turn it down.';
    return long(x.reason, 300) ? 'The reason is too long.' : '';
  }
  if (!reqOk(x)) return 'The request has no id (requestId). Refresh the page and try again.';
  if (x.op === 'save') {
    if (x.id != null && !idOk(x.id)) return 'Which PO?';
    if (!s(x.mill)) return 'Which supplier is it on?';
    for (const k of ['mill', 'pay', 'disp', 'dest', 'terms', 'other']) if (long(x[k], 200)) return 'A box on the PO is too long.';
    if (long(x.tc, 4000)) return 'The terms and conditions are too long.';
    if (!Array.isArray(x.lines) || !x.lines.length) return 'A PO with no line is not a PO.';
    if (x.lines.length > 60) return 'Too many lines on one PO.';
    for (const l of x.lines) {
      if (!l || typeof l !== 'object') return 'A line is not valid.';
      if (!s(l.greige)) return s(l.rfd) + ' has no greige name in Master data, so there is nothing to order it by.';
      if (long(l.greige, 200) || long(l.rfd, 200) || long(l.desc, 300)) return 'A name on a line is too long.';
      if (!(num(l.metres) > 0) || num(l.metres) > NUM_MAX) return 'How many metres of ' + l.greige + '?';
      if (!(num(l.rate) > 0) || num(l.rate) > NUM_MAX) return 'What rate for ' + l.greige + '?';
      if (!isDay(l.due)) return 'Put a due date on ' + l.greige + '.';
      if (s(l.disc) !== '' && !(num(l.disc) >= 0 && num(l.disc) <= 100)) return 'The discount on ' + l.greige + ' has to be between 0 and 100%.';
    }
    return '';
  }
  // receive
  if (!s(x.poNo) || s(x.poNo).length > 80) return 'Which PO?';
  if (!s(x.no)) return 'Type the supplier’s challan number. It is printed at the top of their challan.';
  if (long(x.no, 60) || long(x.invoice, 60) || long(x.lr, 60) || long(x.transporter, 100)) return 'A box on the challan is too long.';
  if (!isDay(x.date)) return 'Put the date it came.';
  if (!Array.isArray(x.lines) || !x.lines.length) return 'Add at least one bale with its metres.';
  if (x.lines.length > 60) return 'Too many lines on one challan.';
  const seen = new Set<number>();
  for (const l of x.lines) {
    if (!l || !Number.isInteger(l.li) || l.li < 0 || seen.has(l.li)) return 'A line of the challan is not valid.';
    seen.add(l.li);
    if (!Array.isArray(l.pieces) || l.pieces.length > 500) return 'A line has too many bales.';
    for (const p of l.pieces) if (!p || num(p.m) > NUM_MAX || long(p.than, 40)) return 'A bale is not valid.';
  }
  return '';
}

/** a stored list as a list of rows, an id taken from the key when the row has none (page: gdFromStore) */
export const rowsOf = (v: any): Row[] => (v && typeof v === 'object' ? Object.entries<any>(v).map(([k, x]) => (x && typeof x === 'object' ? (x.id ? x : { ...x, id: k }) : null)).filter(Boolean) as Row[] : []);
export const listOf = (v: any): Row[] => (Array.isArray(v) ? v.filter(Boolean) : rowsOf(v));

export async function greigePo(email: string, x: PoInput, d: GdDeps): Promise<any> {
  const bad = checkPoInput(x);
  if (bad) throw new Error(bad);
  const p = await d.perms(email);
  if (!may(p, 'gdesk')) throw new Error(GD_NO_RIGHT);
  const canClose = may(p, 'gdpo'), canDecide = may(p, 'gdpoappr');
  const nowMs = d.now(), nowIso = new Date(nowMs).toISOString(), today = todayIndia(nowMs);
  return d.tx(async sql => {
    const t = txKit(sql);
    await t.lock('greige-desk');
    const put = (path: string, v: unknown) => ({ k: 'put', p: path, v, t: nowIso });
    const co = await t.get(`${GD_NODE}/co`);
    if (!co || typeof co !== 'object') throw new Error(GD_NO_DESK);
    const gpos = rowsOf(await t.get(`${GD_NODE}/gpo`));
    const fab = rowsOf(await t.get(`${GD_NODE}/fab`));
    const byNo = (no: string) => gpos.find(g => g.poNo === no);

    // ---------- SAVE (raise or edit) ----------
    if (x.op === 'save') {
      const mst = listOf(await t.get(`${GD_NODE}/mst`)), ven = listOf(await t.get(`${GD_NODE}/ven`));
      const key = requestKey(email, 'greige-po', x.requestId);
      const was = x.id ? gpos.find(g => g.id === x.id) : null;
      if (x.id && !was) throw new Error('That PO is not on the desk any more.');
      if (!was) { const again = gpos.find(g => g.id === 'GPO-' + key); if (again) return { ok: true, op: 'save', repeat: true, id: again.id, poNo: again.poNo, text: `PO ${again.poNo} was already raised by this request.` }; }
      if (was) {
        const st = gpoStatus(was, fab);
        if (['received', 'closed', 'cancelled'].includes(st)) throw new Error(`${was.poNo} is ${st}, so it is no longer edited.`);
      }
      const got = was ? gpoProgress(was, fab) : null;
      const receivedAny = !!got && got.received > 0;
      // the supplier: one from Master data; an open PO keeps the one it was saved with, and keeps it once greige has come
      const typed = s(x.mill), picked = pickedMill(ven, typed);
      let mill = picked;
      if (receivedAny && was) {
        if (typed.toLowerCase() !== s(was.mill).toLowerCase()) throw new Error('Greige has come from this supplier on this PO, so the supplier stays.');
        mill = s(was.mill);
      } else if (!mill && was && typed.toLowerCase() === s(was.mill).toLowerCase()) mill = s(was.mill);
      if (!mill) throw new Error(`"${typed}" is not a supplier in Master data. Pick one from the list (a new supplier is added in Master data first).`);
      // the fabrics: each line's greige name must be one the desk knows (a line the PO already carried may stay)
      const oldPairs = new Set(((was && was.lines) || []).map((l: Row) => s(l.greige).toLowerCase() + '|' + s(l.rfd).toLowerCase()));
      for (const l of x.lines) {
        const pair = s(l.greige).toLowerCase() + '|' + s(l.rfd).toLowerCase();
        if (!oldPairs.has(pair) && !knownGreige(mst, l.greige, l.rfd)) throw new Error(`${l.greige}: Master data has no fabric with this greige name${s(l.rfd) ? ' and RFD name ' + s(l.rfd) : ''}.`);
      }
      // what has come on a greige name is the least that name can be ordered for
      if (got) {
        const sum: Record<string, number> = {};
        for (const l of x.lines) { const k = s(l.greige).toLowerCase(); sum[k] = (sum[k] || 0) + num(l.metres); }
        const rec: Record<string, number> = {};
        for (const l of got.lines) { const k = s(l.greige).toLowerCase(); rec[k] = l.received; }
        for (const [k, r] of Object.entries(rec)) if (r > 0.05 && (sum[k] || 0) < r - 0.05) throw new Error(`${nf(r)} m of ${x.lines.find(l => s(l.greige).toLowerCase() === k)?.greige || k} has already come in, so the line cannot be less than that.`);
      }
      const lines = x.lines.map(l => {
        const o: Row = { rfd: s(l.rfd), greige: s(l.greige), desc: s(l.desc) || 'RFD ready: ' + s(l.rfd), due: l.due, metres: num(l.metres), rate: num(l.rate) };
        if (num(l.disc) > 0) o.disc = num(l.disc);
        return o;
      });
      let po: Row;
      if (was) {
        po = { ...was, mill, pay: s(x.pay), disp: s(x.disp), dest: s(x.dest), terms: s(x.terms), other: s(x.other), tc: s(x.tc), lines, edited: { at: today } };
      } else {
        po = { id: 'GPO-' + key, poNo: gpoNewNo(co, gpos), date: today, sent: { at: today }, mill, pay: s(x.pay), disp: s(x.disp), dest: s(x.dest), terms: s(x.terms), other: s(x.other), tc: s(x.tc), lines };
      }
      await t.save([put(`${GD_NODE}/gpo/${po.id}`, po)], 'server · greige PO');
      const tot = gpoTotals(po);
      return { ok: true, op: 'save', id: po.id, poNo: po.poNo, po, text: `${was ? po.poNo + ' updated' : 'PO ' + po.poNo + ' raised on ' + po.mill} — ${nf(tot.metres)} m, ₹ ${nf(tot.amount)}.` };
    }

    // ---------- RECEIVE ----------
    if (x.op === 'receive') {
      const key = requestKey(email, 'greige-receive', x.requestId);
      const chId = 'CH-' + key;
      if (fab.some(r => r.chId === chId)) return { ok: true, op: 'receive', repeat: true, chId, text: `Challan ${x.no} was already saved by this request.` };
      const po = byNo(s(x.poNo));
      if (!po) throw new Error('That PO is not on the desk any more.');
      const st = gpoStatus(po, fab);
      if (st === 'received' || st === 'cancelled') throw new Error(`${po.poNo} is ${st === 'received' ? 'received' : 'cancelled'}. Nothing more is expected on it.`);
      const no = s(x.no);
      if (fab.some(r => r.txnType === 'RECEIVE_GREIGE' && s(r.party).toLowerCase() === s(po.mill).toLowerCase() && s(r.bill).toLowerCase() === no.toLowerCase()))
        throw new Error(`Challan ${no} from ${po.mill} is already in. Check the number.`);
      if (x.date > today) throw new Error(`It cannot have come after today (${fmtD(today)}).`);
      if (po.date && x.date < po.date) throw new Error(`It cannot have come before ${fmtD(po.date)}, when the PO was raised.`);
      const pg = gpoProgress(po, fab);
      const errs: string[] = [];
      const lines = [...x.lines].sort((a, b) => a.li - b.li).map(l => ({ li: l.li, supplement: l.supplement === true,
        pieces: l.pieces.filter(pc => num(pc.m) > 0).map(pc => ({ than: s(pc.than) || '—', m: r1(num(pc.m)), chk: null })) })).filter(l => l.pieces.length);
      if (!lines.length) throw new Error('Add at least one bale with its metres.');
      let lot = nextLotNo(fab);
      const planned = lines.map(l => {
        const pl = pg.lines[l.li];
        if (!pl) { errs.push('A line of the challan is not on the PO.'); return null; }
        if (pl.pending <= 0.05) { errs.push(`${pl.rfd || pl.greige} is complete on this PO — nothing more is due on it.`); return null; }
        const got = r1(l.pieces.reduce((a, pc) => a + pc.m, 0)), room = rdRoom(pl);
        const over = got > room + 0.05, sup = over && l.supplement ? r1(got - pl.pending) : 0;
        if (over && !sup) errs.push(`${pl.rfd || pl.greige}: ${nf(r1(got))} m is over the 10% allowance (${nf(room)} m can still come on this PO). Take bales off, or add a supplement PO.`);
        const dup = new Set<string>();
        for (const pc of l.pieces) if (pc.than !== '—') { if (dup.has(pc.than)) errs.push(`${pl.rfd || pl.greige}: bale ${pc.than} is typed twice.`); dup.add(pc.than); }
        return { l, pl, got, sup, lot: lotName(lot++) };
      });
      if (errs.length) throw new Error([...new Set(errs)].join(' '));
      const plan = planned.filter(Boolean) as { l: typeof lines[0]; pl: (typeof pg.lines)[0]; got: number; sup: number; lot: string }[];
      const typed = x.date !== today ? { dateAsk: { at: nowIso, by: email, date: x.date, status: 'waiting' } } : {};
      const common = { chId, party: po.mill, bill: no, lr: s(x.lr), invoice: s(x.invoice), transporter: s(x.transporter), done: false, date: today, ...typed };
      const next = { ...po };
      const changes: object[] = [];
      let supPo: Row | null = null;
      if (plan.some(q => q.sup > 0)) {
        supPo = { id: 'GPO-' + key + '-S', poNo: supNoFor(po, gpos), date: today, mill: po.mill, sent: { at: today }, supplementOf: po.poNo,
          pay: po.pay || '', disp: po.disp || '', dest: po.dest || '', terms: po.terms || '', tc: po.tc || '', other: `Supplement to ${po.poNo}, challan ${no}`,
          lines: plan.filter(q => q.sup > 0).map(q => { const pl = po.lines[q.l.li]; return { rfd: pl.rfd, greige: pl.greige, desc: pl.desc || 'RFD ready: ' + pl.rfd, due: today, metres: q.sup, rate: pl.rate, disc: pl.disc }; }) };
        changes.push(put(`${GD_NODE}/gpo/${supPo.id}`, supPo));
      }
      const rows: Row[] = [];
      let n = 0;
      for (const q of plan) {
        const row = { id: `${key}-${++n}`, ...common, lot: q.lot, fabricType: q.pl.greige, txnType: 'RECEIVE_GREIGE', qty: r1(q.got - q.sup), orderNo: po.poNo, pieces: q.l.pieces };
        rows.push(row); changes.push(put(`${GD_NODE}/fab/${row.id}`, row));
        if (q.sup && supPo) {
          const sr = { id: `${key}-${++n}`, ...common, lot: q.lot, fabricType: q.pl.greige, txnType: 'RECEIVE_GREIGE', qty: q.sup, orderNo: supPo.poNo, supplementOf: po.poNo };
          rows.push(sr); changes.push(put(`${GD_NODE}/fab/${sr.id}`, sr));
        }
      }
      // the last challan: accounts close the PO now; anyone else asks the accounts head (the PO is read as the new rows leave it)
      const after = fab.concat(rows);
      const left = Math.max(0, r1(pg.pending - plan.reduce((a, q) => a + q.got, 0)));
      let endWords = '';
      if (x.close === true && left > 0.05) {
        if (canClose) endWords = ` ${po.poNo} closed with ${nf(gpoClose(next, after, email, 'on challan ' + no, today, nowIso))} m not supplied.`;
        else { gpoAskClose(next, after, email, no, nowIso); endWords = ` Accounts are asked to close ${po.poNo}; until then it stays open.`; }
      } else if (po.closeAsk && gpoStatus(next, after) === 'received') gpoClearAsk(next, email, 'everything has come', nowIso);
      if (JSON.stringify(next) !== JSON.stringify(po)) changes.push(put(`${GD_NODE}/gpo/${po.id}`, next));
      await t.save(changes, 'server · greige received');
      const m = r1(plan.reduce((a, q) => a + q.got, 0)), pcs = plan.reduce((a, q) => a + q.l.pieces.length, 0);
      return { ok: true, op: 'receive', chId, lots: plan.map(q => q.lot), rows: rows.map(r => r.id), supplement: supPo ? supPo.poNo : null, closed: !!next.closed && !po.closed, asked: !!next.closeAsk && !po.closeAsk,
        text: `Challan ${no} in against ${po.poNo}: ${nf(pcs)} bale(s), ${nf(m)} m, as ${plan.map(q => q.lot).join(', ')}.${endWords}${supPo ? ` Supplement PO ${supPo.poNo} raised and received for ${nf(gpoTotals(supPo).metres)} m.` : ''}` };
    }

    // ---------- CLOSE / REOPEN / CANCEL / UNCANCEL / DECIDE ----------
    const po0 = byNo(s(x.poNo));
    if (!po0) throw new Error('That PO is not on the desk any more.');
    const po: Row = JSON.parse(JSON.stringify(po0));
    const save = async (text: string, extra: object = {}) => { await t.save([put(`${GD_NODE}/gpo/${po.id}`, po)], 'server · greige PO ' + x.op); return { ok: true, op: x.op, poNo: po.poNo, po, text, ...extra }; };
    if (x.op === 'decide') {
      if (!canDecide) throw new Error(NOT_APPROVER);
      const why = gpoDecideAsk(po, fab, email, x.approve, s(x.reason), today, nowIso);
      if (why) throw new Error(why);
      return save(x.approve ? `${po.poNo} closed. ${nf(gpoProgress(po, fab).pending)} m was not supplied.` : `Turned down: ${po.poNo} stays open. The reason is on the PO.`);
    }
    if (!canClose) throw new Error(NOT_ACCOUNTS);
    if (x.op === 'close') {
      if (po.closed) throw new Error(`${po.poNo} is already closed.`);
      if (po.status === 'cancelled') throw new Error(`${po.poNo} is cancelled, so there is nothing to close.`);
      const due = gpoClose(po, fab, email, 'by hand', today, nowIso);
      return save(`${po.poNo} closed. ${nf(due)} m was not supplied.`);
    }
    if (x.op === 'reopen') {
      if (!po.closed) throw new Error(`${po.poNo} is not closed.`);
      gpoReopen(po, fab, email, nowIso);
      return save(`${po.poNo} is open again: ${nf(gpoProgress(po, fab).pending)} m due.`);
    }
    if (x.op === 'cancel') {
      if (po.status === 'cancelled') throw new Error(`${po.poNo} is already cancelled.`);
      const why = gpoCancel(po, fab, email, today, nowIso);
      if (why) throw new Error(why);
      return save(`${po.poNo} cancelled. It no longer counts as due.`);
    }
    if (po.status !== 'cancelled') throw new Error(`${po.poNo} is not cancelled.`);
    gpoUncancel(po, email, nowIso);
    return save(`${po.poNo} is back: ${nf(gpoProgress(po, fab).pending)} m due.`);
  }, email);
}
