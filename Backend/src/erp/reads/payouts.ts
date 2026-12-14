/* FINANCE AND HR PAYOUT TABLE, ANSWERED BY THE SERVER (screen key hr). Read only.
 *
 * The page (Replenish-App/src/app/people-pay/payouts.js, payRows + renderPayout, with rateFor in finance-hr.js) downloads the
 * Job Work base data, the rate list, advances, payout freezes and the closed correction requests, and works out the Company
 * Contractor (CC) and External Contractor (EC) payout lines in the browser. Here the server keeps those registers
 * (registers-cache) and works out the same lines for ONE month (and one fortnight or the full month), optionally for one
 * employee, using the rules-biz port of the rate matcher (payout-rate.ts) directly. No page code is loaded.
 *
 * EXACTLY THE PAGE'S (copied line by line): payRows (the live sum on receivedPieces dated by receivingDate, frozen halves
 * returned verbatim, the full month = each half frozen-or-live on its own then merged with the AMOUNTS added, a rate that
 * differs between halves reported as mixed = null), payFrozen / payFrozenRows (incl. the legacy "no frozen map" rule),
 * payAdjRows (closed correction requests), payAdvance / payAdvanceTotal, renderPayout's filter, sort and totals, and the
 * rate rule (matchRate / payoutAmount from payout-rate.ts). Nothing is rounded: amount = pieces * rate, as on the page
 * (the page only rounds when it DRAWS a figure, with rs()).
 *
 * NOT the page's, written again and said plainly:
 *  - the page dates a row in the BROWSER's time zone; here every date is read as India time (UTC+05:30), the zone the
 *    people use the page in. A date text with no zone and a time ("2026-11-05T10:00") is read as India time; a
 *    "dd/mm/yyyy[, hh:mm]" text and a date-only "yyyy-mm-dd" give the same day as in the browser.
 *  - the sort uses localeCompare of the server's locale, as the page uses the browser's; the order of lines that compare
 *    equal follows the register order the same way (stable sort), but equal-name lines can differ at the last decimal when
 *    summed in another order. Totals are over all filtered lines, in the sorted order, as the page sums them.
 *  - the page's drill-down ("which entries make up this line") and the other Finance/HR views (vendor payout, advance,
 *    salary slip, employee, rate, extra hours, vendor rates) are NOT served here.
 * Refused rather than guessed: any line or total that is not a finite number (the page would draw "Rs.0.00" or garbage
 * there), a frozen half that is not a list, and any failed or incomplete register read. A failed refresh never answers
 * with an older copy: money is not served stale. */

import type { RegistersCache } from '../registers-cache.ts';
import { mergeBase } from '../order-alerts.ts';
import { matchRate, payoutAmount, hrN } from '../rules-biz/payout-rate.ts';

/** The ERP registers this read needs. pt_rateList, pt_advances and pt_payoutFreezes are what the payout needs (the
 *  employee-list-only account never gets them); pt_baseDone is merged into pt_baseData as the page's ptGet does
 *  (job-work-split.js baseReadAll); pt_jwCorrReqs holds the closed correction requests payAdjRows puts on the bill. */
export const payoutsPaths: string[] = ['pt_baseData', 'pt_baseDone', 'pt_rateList', 'pt_advances', 'pt_payoutFreezes', 'pt_jwCorrReqs'];

export const MAX_LIMIT = 2000;
const PAY_TYPES = { cc: 'Company Contractor', ec: 'External Contractor' } as const;
export type PayKind = keyof typeof PAY_TYPES;
const IST_MS = 5.5 * 3600_000;

export interface PayoutQuery { month: string; kind: PayKind; period: 1 | 2 | 3; employee: string; q: string; offset: number; limit: number }

/** The question as the screen asks it, or a plain reason it cannot be answered. */
export function checkQuery(x: unknown): { q: PayoutQuery } | { error: string } {
  if (x == null || typeof x !== 'object' || Array.isArray(x)) return { error: 'The question must be an object with a month.' };
  const o = x as Record<string, unknown>;
  const month = o.month == null ? '' : String(o.month).trim();
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!m) return { error: 'month is needed and must look like 2026-11.' };
  if (Number(m[1]) < 2000 || Number(m[1]) > 2100) return { error: 'month must be a year from 2000 to 2100.' };
  const kind = o.kind == null || o.kind === '' ? 'cc' : String(o.kind).trim().toLowerCase();
  if (kind !== 'cc' && kind !== 'ec') return { error: 'kind must be "cc" (Company Contractor) or "ec" (External Contractor).' };
  const per = o.period == null || o.period === '' ? 3 : Number(o.period);
  if (per !== 1 && per !== 2 && per !== 3) return { error: 'period must be 1 (1st to 15th), 2 (16th to the end) or 3 (full month).' };
  const employee = o.employee == null ? '' : String(o.employee);
  if (employee.length > 200) return { error: 'The employee name is too long.' };
  if (employee && kind !== 'cc') return { error: 'An employee can be asked for on the Company Contractor payout only; the External Contractor payout is not by person.' };
  const q = o.q == null ? '' : String(o.q);
  if (q.length > 200) return { error: 'The search is too long.' };
  const offset = Number(o.offset ?? 0), limit = Number(o.limit ?? MAX_LIMIT);
  if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { error: `limit must be 1 to ${MAX_LIMIT}.` };
  return { q: { month, kind, period: per, employee, q: q.trim().toLowerCase(), offset, limit } };
}

/* ---- the page's small helpers (database-read.js, finance-hr.js), with dates read in India time ---- */

/** ptList: an array without its nulls; a keyed object as a list of its values (with _key). */
function ptList(raw: any): any[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter(v => v != null);
  if (typeof raw !== 'object') return [];
  return Object.keys(raw).map(k => {
    const v = raw[k];
    return (v && typeof v === 'object' && !Array.isArray(v)) ? Object.assign({ _key: k }, v) : { _key: k, value: v };
  });
}
const ptNum = (v: unknown): number => { const n = Number(v); return isFinite(n) ? n : 0; };
const hrRow = (r: any): any[] => (Array.isArray(r) ? r : (r && Array.isArray(r.value) ? r.value : []));
const NO_ZONE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;
/** A date text or moment as milliseconds: the page's ptDtMs (day first "26/08/2026, 15:20"), read in India time. 0 = unreadable. */
function dtMs(s: unknown): number {
  if (!s) return 0;
  const m = String(s).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2}))?/);
  if (m) return Date.UTC(+m[3]!, +m[2]! - 1, +m[1]!, +(m[4] || 0), +(m[5] || 0)) - IST_MS;
  const t = String(s);
  const d = new Date(NO_ZONE.test(t) ? t.replace(' ', 'T') + '+05:30' : t);
  return isNaN(d.getTime()) ? 0 : d.getTime();
}
/** The India calendar year, month (1-12) and day of a moment. */
const istParts = (ms: number) => { const d = new Date(ms + IST_MS); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() }; };
/** new Date(v) as the page's payAdjRows reads closedAt || answeredAt || 0: a number, an ISO text, or nothing. NaN when unreadable. */
function momentMs(v: unknown): number {
  if (typeof v === 'string') { const t = v; return new Date(NO_ZONE.test(t) ? t.replace(' ', 'T') + '+05:30' : t).getTime(); }
  return new Date(v as any).getTime();
}
const rs = (v: unknown) => 'Rs.' + (Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/* ---- the registers, as the page holds them after ensureHr ---- */

export interface PayRegs {
  base: any[];                       // PT.base
  rate: any[][];                     // HR.rate: rows with a subtype, positional
  adv: any[];                        // HR.adv
  freezes: Record<string, any>;      // HR.freezes
  jwAdj: any[];                      // HR.jwAdj: closed correction requests that carry a debit
}

/** The page's HR / PT lists from the raw registers (ensureHr lines 81-94, job-work-split.js baseReadAll). */
export function payoutRegisters(data: Record<string, unknown>): PayRegs {
  const pf = data.pt_payoutFreezes;
  const jc = data.pt_jwCorrReqs;
  return {
    base: ptList(mergeBase(data.pt_baseData, data.pt_baseDone)),
    rate: ptList(data.pt_rateList).map(hrRow).filter(x => x.length && x[1]),
    adv: ptList(data.pt_advances),
    freezes: pf && typeof pf === 'object' && !Array.isArray(pf) ? pf as Record<string, any> : {},
    jwAdj: Object.values((jc && typeof jc === 'object' ? jc : {}) as Record<string, any>).filter((q: any) => q && q.status === 'closed' && q.debit && q.debit.amount),
  };
}

const payFreezeKey = (empType: string, yr: number, mo: number) => empType + '|' + yr + '-' + String(mo).padStart(2, '0');

/** Is this half (1 or 2), or the whole month (3), frozen? Legacy records with no `frozen` map count as frozen. (payFrozen) */
export function payFrozen(regs: PayRegs, empType: string, yr: number, mo: number, period: number): boolean {
  const r = (regs.freezes || {})[payFreezeKey(empType, yr, mo)];
  if (!r) return false;
  if (period === 3) return payFrozen(regs, empType, yr, mo, 1) && payFrozen(regs, empType, yr, mo, 2);
  if (r.frozen) return !!r.frozen[period];
  return !!(r.periods && r.periods[period]);
}

/** The locked rows for a half, or null when that half is still live. (payFrozenRows) */
function payFrozenRows(regs: PayRegs, empType: string, yr: number, mo: number, period: number): any[] | null {
  const r = (regs.freezes || {})[payFreezeKey(empType, yr, mo)];
  if (!r || !r.periods) return null;
  if (r.frozen && !r.frozen[period]) return null;
  return r.periods[period] || null;
}

/** A closed correction: a line of its own in the fortnight it was closed. (payAdjRows) */
function payAdjRows(regs: PayRegs, empType: string, yr: number, mo: number, ds: number, de: number): any[] {
  return (regs.jwAdj || []).filter((q: any) => q.debit.empType === empType).filter((q: any) => {
    const ms = momentMs(q.closedAt || q.answeredAt || 0);
    if (isNaN(ms)) return false;
    const p = istParts(ms);
    return p.y === yr && p.m === mo && p.d >= ds && p.d <= de;
  }).map((q: any) => {
    const x = q.debit, minus = x.amount < 0;
    return { adj: q.id, empName: x.empName, articleType: minus ? 'Debit — paid more earlier' : 'Credit — paid less earlier',
      subtype: `${x.sku} · received ${x.oldRecv} → ${x.newRecv}`, size: x.size, recvPcs: x.pcs, rate: x.rate, amount: x.amount,
      note: `${x.sku} (${x.subtype || x.articleType} ${x.size || ''}) was entered as ${x.oldRecv} received but ${x.newRecv} was right — `
        + (minus ? `paid ${Math.abs(x.pcs)} piece(s) more earlier, so ${rs(Math.abs(x.amount))} is taken off.` : `paid ${x.pcs} piece(s) less earlier, so ${rs(x.amount)} is added.`) };
  });
}

/** The payout rows for one employer type and period: 1 = 1st to 15th, 2 = 16th to the end, 3 = both halves merged. (payRows) */
export function payRows(regs: PayRegs, empType: string, period: number, yr: number, mo: number): any[] {
  if (period === 3) {
    const merged: Record<string, any> = {};
    [1, 2].forEach(p => payRows(regs, empType, p, yr, mo).forEach(x => {
      const key = (x.adj ? 'adj|' + x.adj + '|' : '') + (empType === PAY_TYPES.cc
        ? `${x.empName}|${x.articleType}|${x.subtype}|${x.size}`
        : `${x.articleType}|${x.subtype}|${x.size}`);
      if (!merged[key]) merged[key] = { empName: x.empName, articleType: x.articleType, subtype: x.subtype, size: x.size, recvPcs: 0, amount: 0, rate: x.rate, _mixed: false, ...(x.adj ? { adj: x.adj, note: x.note } : {}) };
      merged[key].recvPcs += x.recvPcs;
      merged[key].amount += x.amount;       // the AMOUNTS are added, never re-multiplied (a frozen half keeps its settled figure)
      if (merged[key].rate !== x.rate) merged[key]._mixed = true;
    }));
    return Object.values(merged).map(x => Object.assign({}, x, { rate: x._mixed ? null : x.rate }));
  }

  const frozen = payFrozenRows(regs, empType, yr, mo, period);
  if (frozen) {
    if (!Array.isArray(frozen)) throw new Error('the frozen figures for this fortnight are not a list, so the payout is not worked out');
    return frozen.map(x => Object.assign({}, x));
  }

  const lastDay = new Date(Date.UTC(yr, mo, 0)).getUTCDate();
  const [ds, de] = period === 1 ? [1, 15] : [16, lastDay] as [number, number];
  const g: Record<string, any> = {};
  (regs.base || []).forEach((r: any) => {
    if (!r || r.empType !== empType) return;
    if (!r.receivingDate || !ptNum(r.receivedPieces)) return;
    const ms = dtMs(r.receivingDate); if (!ms) return;
    const d = istParts(ms);
    if (d.y !== yr || d.m !== mo) return;
    if (d.d < ds! || d.d > de!) return;
    const rate = matchRate(regs.rate, r.articleType, r.articleSubtype, r.size, empType).rate;   // = the page's rateFor
    const key = empType === PAY_TYPES.cc
      ? `${r.empName}|${r.articleType}|${r.articleSubtype}|${r.size}`
      : `${r.articleType}|${r.articleSubtype}|${r.size}`;
    if (!g[key]) g[key] = { empName: r.empName, articleType: r.articleType, subtype: r.articleSubtype, size: r.size, recvPcs: 0, rate };
    g[key].recvPcs += ptNum(r.receivedPieces);
  });
  return Object.values(g).map(x => Object.assign({}, x, { amount: payoutAmount(x.recvPcs, x.rate) })).concat(payAdjRows(regs, empType, yr, mo, ds!, de!));
}

/** Advances recorded for one person in one month (YYYY-MM). (payAdvance) */
export const payAdvance = (regs: PayRegs, name: unknown, ym: string): number => (regs.adv || [])
  .filter(a => hrN(a.empName) === hrN(name) && a.ym === ym)
  .reduce((s, a) => s + (parseFloat(a.amount) || 0), 0);
/** Advances recorded for everybody in one month. (payAdvanceTotal) */
export const payAdvanceTotal = (regs: PayRegs, ym: string): number => (regs.adv || []).filter(a => a.ym === ym)
  .reduce((s, a) => s + (parseFloat(a.amount) || 0), 0);

export interface PayLine { empName?: string; articleType?: string; subtype?: string; size?: string; recvPcs: number; rate: number | null; amount: number; adj?: string; note?: string }

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The answer for one question from plain registers (renderPayout without the DOM). Throws a plain-words Error when a figure is broken. */
export function buildPayouts(regs: PayRegs, q: PayoutQuery) {
  const empType = PAY_TYPES[q.kind];
  const [yr, mo] = q.month.split('-').map(Number) as [number, number];
  const all = payRows(regs, empType, q.period, yr, mo);
  const employees = q.kind === 'cc' ? [...new Set(all.map(r => r.empName).filter(Boolean))].sort() : [];
  const who = q.kind === 'cc' ? q.employee : '';
  const rows = all.filter(r => !who || r.empName === who)
    .filter(r => !q.q || [r.empName, r.articleType, r.subtype, r.size].join(' ').toLowerCase().includes(q.q))
    .sort((a, b) => String(a.empName || '').localeCompare(String(b.empName || ''))
      || String(a.articleType || '').localeCompare(String(b.articleType || '')));

  for (const r of rows) {
    if (!finite(r.recvPcs) || !finite(r.amount) || !(r.rate == null || finite(r.rate)))
      throw new Error('a payout line has a figure that is not a number (' + [r.empName, r.articleType, r.subtype, r.size].filter(Boolean).join(' / ').slice(0, 120) + '), so nothing is shown');
  }
  const pieces = rows.reduce((s, r) => s + r.recvPcs, 0);
  const payout = rows.reduce((s, r) => s + r.amount, 0);
  if (!finite(pieces) || !finite(payout)) throw new Error('the payout total is not a number, so nothing is shown');
  const frozen = payFrozen(regs, empType, yr, mo, q.period);
  const noRate = rows.filter(r => r.rate === 0).length;
  // Advances are per month, so they come off the full month and nothing else.
  let advance: number | null = null, net: number | null = null;
  if (q.kind === 'cc' && q.period === 3) {
    const adv = payAdvanceTotal(regs, q.month);
    if (adv > 0) { advance = adv; net = payout - adv; }
  }
  const lines: PayLine[] = rows.map(r => ({ empName: r.empName, articleType: r.articleType, subtype: r.subtype, size: r.size,
    recvPcs: r.recvPcs, rate: r.rate == null ? null : r.rate, amount: r.amount, ...(r.adj ? { adj: String(r.adj), note: r.note } : {}) }));
  const employeeAdvance = q.kind === 'cc' && q.employee ? payAdvance(regs, q.employee, q.month) : null;
  return { all: all.length, employees, frozen, noRate, advance, net, employeeAdvance,
    summary: { lines: rows.length, pieces, payout }, rows: lines };
}

export interface PayoutsDeps {
  cache: Pick<RegistersCache, 'refresh' | 'data' | 'complete'>;
  now?: () => number;
  maxAgeMs?: number;
}

export class PayoutsService {
  private d: PayoutsDeps;
  private regs: PayRegs | null = null;
  private at = 0;
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: PayoutsDeps) { this.d = d; }

  private async refresh(): Promise<void> {
    const failed = await this.d.cache.refresh();
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    this.regs = payoutRegisters({ ...this.d.cache.data });
    this.at = (this.d.now || Date.now)();
  }

  /** The registers, read again when older than maxAgeMs (default 30 s). Two requests at once share one refresh.
   *  A failed refresh throws: an older copy is never served for money. */
  private async current(): Promise<{ regs: PayRegs; at: number }> {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.regs || now - this.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 200); })
        .finally(() => { this.running = null; });
      await this.running;
      if (this.lastError) throw new Error('The payout could not be worked out because the registers could not be read just now (' + this.lastError + '). Try again in a minute.');
    }
    if (!this.regs) throw new Error('The payout is not ready yet: ' + (this.lastError || 'still reading'));
    return { regs: this.regs, at: this.at };
  }

  /** The payout lines for one month. Never throws: a failure is { ok: false, error }. */
  async query(raw: unknown) {
    try {
      const chk = checkQuery(raw);
      if ('error' in chk) return { ok: false as const, error: chk.error };
      const { q } = chk;
      const cur = await this.current();
      const a = buildPayouts(cur.regs, q);
      return { ok: true as const, month: q.month, kind: q.kind, period: q.period, at: new Date(cur.at).toISOString(),
        frozen: a.frozen, employees: a.employees, summary: a.summary, noRate: a.noRate, advance: a.advance, net: a.net,
        employeeAdvance: a.employeeAdvance, total: a.rows.length, offset: q.offset, rows: a.rows.slice(q.offset, q.offset + q.limit) };
    } catch (e: any) {
      return { ok: false as const, error: String(e?.message || e).slice(0, 300) };
    }
  }
}
