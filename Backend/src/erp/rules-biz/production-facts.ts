/* PRODUCTION ANALYSIS FACTS: the page's week study, ported (screens pa and ka).
 *
 * Source: Replenish-App/src/app/reports/production-karigar-analysis.js (paWeekFacts, paRoster, paWeeks, paTeam*, paAvgBase, paNeed,
 * paVerdict), with the weekly / mix / detail tables of masters/cloth-per-piece.js and the day / target study of
 * reports/day-by-day-target.js living in reads/karigar-analysis.ts. Pay rates come from payout-rate.ts (the port of the page's
 * rateFor), never copied.
 *
 * DAYS ARE INDIA DAYS (UTC+05:30). The page cuts days, weeks and months in the BROWSER's time zone; the people who use it are in
 * India. A date text with no zone and a time is read as India time; "dd/mm/yyyy[, hh:mm]" and a date-only "yyyy-mm-dd" give the same
 * instant as in an India browser. Everything else is the page's, line by line, quirks included.
 *
 * Pure: nothing here reads a database, a clock (the moment is given) or a page. */

import { mergeBase } from '../order-alerts.ts';
import { matchRate } from './payout-rate.ts';

type Obj = Record<string, any>;

export const DAY = 864e5;
export const IST_MS = 5.5 * 3600_000;
const NO_ZONE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;
const EMP_TYPE_NAMES = ['Company Contractor', 'External Contractor'];

/* ---- the page's small helpers ---- */
export const paN = (s: unknown): string => String(s == null ? '' : s).trim().toLowerCase();
export const ptNum = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
export const paIsKarigar = (dept: unknown): boolean => /stitch/i.test(String(dept || ''));
export const paIsSalaried = (type: unknown): boolean => /company role/i.test(String(type || ''));
export const paMedian = (a: number[]): number => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
export const paQuant = (a: number[], q: number): number => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]!; };
export const nf = (v: unknown): string => (v == null || v === '' ? '' : Number(v).toLocaleString('en-US'));

/** ptList: an array without its nulls; a keyed object as a list of its values (with _key). */
export function ptList(raw: any): any[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter(v => v != null);
  if (typeof raw !== 'object') return [];
  return Object.keys(raw).map(k => {
    const v = raw[k];
    return (v && typeof v === 'object' && !Array.isArray(v)) ? Object.assign({ _key: k }, v) : { _key: k, value: v };
  });
}
const hrRow = (r: any): any[] => (Array.isArray(r) ? r : (r && Array.isArray(r.value) ? r.value : []));

/** The page's ptDtMs, read in India time. 0 = unreadable. */
export function dtMs(s: unknown): number {
  if (!s) return 0;
  const m = String(s).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2}))?/);
  if (m) return Date.UTC(+m[3]!, +m[2]! - 1, +m[1]!, +(m[4] || 0), +(m[5] || 0)) - IST_MS;
  const t = String(s);
  const d = new Date(NO_ZONE.test(t) ? t.replace(' ', 'T') + '+05:30' : t);
  return isNaN(d.getTime()) ? 0 : d.getTime();
}
/** India midnight at or before a moment. */
export const istMidnight = (ms: number): number => Math.floor((ms + IST_MS) / DAY) * DAY - IST_MS;
/** 0 = Sunday ... 6 = Saturday, in India. */
export const istDow = (ms: number): number => new Date(ms + IST_MS).getUTCDay();
/** repWkIso(new Date(ms)): the India calendar day as yyyy-mm-dd. */
export function dayIso(ms: number): string {
  const d = new Date(ms + IST_MS);
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
}
/** paWkStartMs: India midnight of a yyyy-mm-dd text (NaN when not a date, as the page's). */
export function isoToMs(iso: unknown): number {
  const p = String(iso).split('-').map(Number);
  return Date.UTC(p[0]!, p[1]! - 1, p[2]!) - IST_MS;
}
/** paWeekStart: the Monday (India) of the week a moment is in, at midnight. */
export const weekStartMs = (ms: number): number => istMidnight(ms) - ((istDow(ms) + 6) % 7) * DAY;
/** "7 Sep", as the browser writes the day and short month (en-GB). */
const labelFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
export const weekLabel = (iso: string): string => {
  const a = isoToMs(iso);
  return labelFmt.format(new Date(a)) + ' – ' + labelFmt.format(new Date(a + 6 * DAY));
};

/* ---- the registers, as the page holds them after ensurePa ---- */
export interface Regs {
  base: any[];           // PT.base (open + completed job work, merged as the page's ptGet does)
  cut: any[];            // PT.cut
  press: any[];          // PTG.press
  emp: any[][];          // PTE.emp: [type, name, department, phone]
  rate: any[][];         // HR.rate
  att: any[];            // ATT.rows
  team: Obj;             // PA.team
  levels: Obj;           // KA.levels
  targets: Obj;          // KA.targets
}

/** Every register this study reads (pt_baseDone is merged into pt_baseData, as the page's ptGet does). */
export const productionFactsPaths: string[] = ['pt_baseData', 'pt_baseDone', 'pt_cuttingData', 'pt_pressInventory', 'pt_empList', 'pt_rateList',
  'pt_attend', 'pt_teamSize', 'pt_articleLevel', 'pt_kaTargets'];

const asRecord = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {});

/** The page's lists from the raw registers. Throws a plain-words Error on a register that cannot be a list. */
export function productionRegisters(data: Record<string, unknown>): Regs {
  for (const p of ['pt_baseData', 'pt_cuttingData', 'pt_pressInventory', 'pt_empList', 'pt_rateList', 'pt_attend']) {
    const v = data[p];
    if (v != null && typeof v !== 'object') throw new Error(`${p} cannot be read: expected a list`);
  }
  return {
    base: ptList(mergeBase(data.pt_baseData, data.pt_baseDone)),
    cut: ptList(data.pt_cuttingData),
    press: ptList(data.pt_pressInventory),
    emp: ptList(data.pt_empList).map((r: any) => (Array.isArray(r) ? r : [r[0], r[1], r[2], r[3]]))
      .filter((e: any) => e && e[1] && !EMP_TYPE_NAMES.includes(String(e[1]).trim())),
    rate: ptList(data.pt_rateList).map(hrRow).filter((x: any) => x.length && x[1]),
    att: ptList(data.pt_attend),
    team: asRecord(data.pt_teamSize),
    levels: asRecord(data.pt_articleLevel),
    targets: asRecord(data.pt_kaTargets),
  };
}

export interface Person { name: string; type: string; dept: string; also: string[] }

/** Raised when a study runs past its time budget; the read refuses rather than answer late and half. */
export class BudgetError extends Error {}

/** One question's working state: the registers, the moment, caches of what is worked out once. */
export class Ctx {
  readonly regs: Regs;
  readonly now: number;
  readonly deadline: number;
  readonly base: any[];
  readonly roster: Map<string, Person>;
  readonly rowsOf: Map<string, any[]>;
  private weeks = new Map<string, Facts>();
  private clock: () => number;

  constructor(regs: Regs, now: number, o: { budgetMs?: number; clock?: () => number } = {}) {
    this.regs = regs; this.now = now; this.clock = o.clock || Date.now;
    this.deadline = this.clock() + (o.budgetMs ?? 20_000);
    this.base = regs.base.filter(Boolean);
    this.roster = this.makeRoster();
    this.rowsOf = new Map();
    for (const r of this.base) { const k = paN(r.empName); let l = this.rowsOf.get(k); if (!l) { l = []; this.rowsOf.set(k, l); } l.push(r); }
  }

  tick(): void { if (this.clock() > this.deadline) throw new BudgetError('the study took too long and was stopped; ask for fewer weeks'); }

  /** paRoster: every person on the employee list, by name; a stitching line wins over another role. */
  private makeRoster(): Map<string, Person> {
    const m = new Map<string, Person>();
    this.regs.emp.forEach(e => {
      if (!e || !e[1]) return;
      const k = paN(e[1]), p: Person = { name: String(e[1]).trim(), type: String(e[0] || '').trim(), dept: String(e[2] || '').trim(), also: [] };
      const was = m.get(k);
      if (!was) { m.set(k, p); return; }
      const keepNew = paIsKarigar(p.dept) && !paIsKarigar(was.dept);
      const win = keepNew ? p : was, lose = keepNew ? was : p;
      win.also = [...new Set((was.also || []).concat(lose.dept && lose.dept !== win.dept ? [lose.dept] : []))];
      m.set(k, win);
    });
    return m;
  }

  /** The rate list's piece rate, 0 where none is set (rateFor(...) || 0). */
  rate(at: unknown, sub: unknown, size: unknown, forType: unknown): number { return matchRate(this.regs.rate, at, sub, size, forType).rate; }
  /** paValue: labour value of pieces at the rate the row is paid at ("the type written on the row is the one payroll pays it at"). */
  value(r: Obj, pcs: number, type: string): number { return pcs * (this.rate(r.articleType, r.articleSubtype, r.size, r.empType || type) || 0); }

  /* ---- teams ---- */
  teamSizes(key: string): Obj[] {
    const rec = this.regs.team[paN(key).replace(/[.$#\[\]\/]/g, '_')];
    const list = rec ? (Array.isArray(rec.sizes) ? rec.sizes : Object.values(rec.sizes || {})) : [];
    return (list as Obj[]).filter(s => s && /^\d{4}-\d{2}-\d{2}$/.test(String(s.from)) && parseInt(s.n, 10) > 0)
      .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  }
  teamSize(key: string, ms?: number): number {
    const day = dayIso(ms || this.now);
    const hit = this.teamSizes(key).filter(s => s.from <= day).pop();
    return hit ? parseInt(hit.n, 10) : 1;
  }

  /** paWeeks: Monday-starting weeks that hold any work, oldest first, and the week we are in. */
  weeksList(): string[] {
    const set = new Set<string>();
    const add = (s: unknown) => { const ms = dtMs(s); if (ms) set.add(dayIso(weekStartMs(ms))); };
    this.regs.base.forEach(r => { if (r) { add(r.issueDate); add(r.receivingDate); } });
    this.regs.cut.forEach(r => r && add(r.cutDate));
    set.add(dayIso(weekStartMs(this.now)));
    return [...set].sort();
  }

  facts(wk: string): Facts {
    let f = this.weeks.get(wk);
    if (!f) { this.tick(); f = weekFacts(this, wk); this.weeks.set(wk, f); }
    return f;
  }
}

export interface Who { key: string; name: string; type: string; dept: string; received: number; issued: number; rejected: number; value: number;
  recvDays: Set<string>; turn: number[]; days: number; people: number; personDays: number }
export interface Day { ms: number; iso: string; cut: number; issued: number; received: number; pressed: number; present: number }
export interface Facts {
  wk: string; from: number; to: number; days: Day[]; workDays: number; received: number; issued: number; rejected: number; cut: number; pressed: number;
  value: number; noRate: number; undated: number; people: Who[]; karigars: number; active: number;
  idle: Obj[]; stuck: Obj[]; dormant: Obj[]; salaried: Person[]; med: number; p75: number; liftMedian: number; liftP75: number; top: Who | null;
  turnMedian: number; byArt: Record<string, number>; emptyDays: number; emptyBy: [string, number][]; presentEmpty: number; attDays: number;
  wip: number; wipOld: number; partial: boolean; ccList: Who[]; ccPcs: number; ccPersonDays: number; ccPeople: number; ext: Who[];
}

/** paWeekFacts: everything about one week, from the registers. */
export function weekFacts(c: Ctx, wkIso: string): Facts {
  const from = isoToMs(wkIso), to = from + 7 * DAY;
  const now = c.now;
  const roster = c.roster, base = c.base, rowsOf = c.rowsOf;
  const inWk = (ms: number) => !!ms && ms >= from && ms < to;
  const days: Day[] = [];
  for (let i = 0; i < 7; i++) days.push({ ms: from + i * DAY, iso: dayIso(from + i * DAY), cut: 0, issued: 0, received: 0, pressed: 0, present: 0 });
  const dayOf = (ms: number) => days[Math.floor((ms - from) / DAY)]!;

  let received = 0, issued = 0, rejected = 0, cut = 0, pressed = 0, value = 0, noRate = 0, undated = 0;
  const who = new Map<string, Who>();
  const person = (r: Obj): Who => {
    const k = paN(r.empName);
    if (!who.has(k)) {
      const ro = roster.get(k);
      who.set(k, { key: k, name: ro ? ro.name : String(r.empName || '').trim(), type: ro ? ro.type : String(r.empType || ''),
        dept: ro ? ro.dept : '', received: 0, issued: 0, rejected: 0, value: 0, recvDays: new Set(), turn: [], days: 0, people: 1, personDays: 0 });
    }
    return who.get(k)!;
  };
  const turn: number[] = [], byArt: Record<string, number> = Object.create(null);
  base.forEach(r => {
    const im = dtMs(r.issueDate), rm = r.receivingDate ? dtMs(r.receivingDate) : 0;
    if (inWk(im)) { const p = ptNum(r.issuePieces); issued += p; dayOf(im).issued += p; person(r).issued += p; }
    const got = ptNum(r.receivedPieces);
    if (got > 0 && !rm && inWk(im)) undated += got;
    if (inWk(rm) && got > 0) {
      const w = person(r), v = c.value(r, got, w.type);
      received += got; dayOf(rm).received += got; w.received += got; w.recvDays.add(dayIso(rm));
      w.rejected += ptNum(r.rejectionPieces); rejected += ptNum(r.rejectionPieces);
      value += v; w.value += v; if (!v) noRate += got;
      const at = String(r.articleType || '').trim() || '(unknown)';
      byArt[at] = (byArt[at] || 0) + got;
      if (im && rm >= im) { const d = (rm - im) / DAY; turn.push(d); w.turn.push(d); }
    }
  });
  c.regs.cut.forEach(r => { const ms = r && dtMs(r.cutDate); if (inWk(ms)) { const p = ptNum(r.pieces); cut += p; dayOf(ms).cut += p; } });
  c.regs.press.forEach(r => { const ms = r && dtMs(r.entryDate); if (inWk(ms)) { const p = ptNum(r.pieces); pressed += p; dayOf(ms).pressed += p; } });

  /* THE DAYS THE FACTORY WORKED: any cutting, issue or receipt at all; days still to come are not counted. */
  const workDays = days.filter(d => d.ms <= now && (d.cut + d.issued + d.received) > 0);

  const stitchers = [...roster.values()].filter(p => paIsKarigar(p.dept));
  const salaried = stitchers.filter(p => paIsSalaried(p.type));
  const karigars = stitchers.filter(p => !paIsSalaried(p.type));
  const activeKeys = new Set([...who.values()].filter(w => w.issued > 0 || w.received > 0).map(w => w.key));

  const heldAtStart = (p: Person) => (rowsOf.get(paN(p.name)) || []).filter(r => {
    const im = dtMs(r.issueDate), rm = r.receivingDate ? dtMs(r.receivingDate) : 0;
    return im && im < from && (!rm || rm >= from);
  }).reduce((a, r) => a + ptNum(r.issuePieces), 0);
  const recentlyWorked = (p: Person) => (rowsOf.get(paN(p.name)) || []).some(r => {
    const im = dtMs(r.issueDate), rm = r.receivingDate ? dtMs(r.receivingDate) : 0;
    return (im >= from - 28 * DAY && im < from) || (rm >= from - 28 * DAY && rm < from);
  });
  const notWorking = karigars.filter(p => !activeKeys.has(paN(p.name))).map(p => Object.assign({}, p, { held: heldAtStart(p) }));
  const stuck = notWorking.filter(p => p.held > 0).sort((a, b) => b.held - a.held);
  const idle = notWorking.filter(p => !p.held && recentlyWorked(p));
  const dormant = notWorking.filter(p => !p.held && !recentlyWorked(p));
  const recvPer = [...who.values()].filter(w => w.received > 0 && paIsKarigar(w.dept) && !paIsSalaried(w.type)).map(w => w.received);
  const med = paMedian(recvPer), p75 = paQuant(recvPer, 0.75);
  const liftMedian = recvPer.filter(v => v < med).reduce((a, v) => a + (med - v), 0);
  const liftP75 = recvPer.filter(v => v < p75).reduce((a, v) => a + (p75 - v), 0);
  const top = [...who.values()].sort((a, b) => b.received - a.received)[0] || null;

  /* ATTENDANCE, where it was marked: who was present on a working day. */
  const att = c.regs.att.filter(a => a && a.day && a.status !== 'A' && paIsKarigar(a.dept || (roster.get(paN(a.empName)) || { dept: '' }).dept));
  const presentOn = new Map<string, Set<string>>();
  att.forEach(a => {
    const ms = isoToMs(a.day);
    if (inWk(ms)) { let s = presentOn.get(a.day); if (!s) { s = new Set(); presentOn.set(a.day, s); } s.add(paN(a.empName)); dayOf(ms).present++; }
  });
  const attDays = workDays.filter(d => presentOn.has(d.iso)).length;

  /* EMPTY-HANDED DAYS. */
  const emptyBy = new Map<string, number>();
  let emptyDays = 0, presentEmpty = 0;
  karigars.filter(p => activeKeys.has(paN(p.name))).forEach(p => {
    const rows = rowsOf.get(paN(p.name)) || [];
    workDays.forEach(d => {
      const start = d.ms, end = d.ms + DAY;
      const inHand = rows.some(r => { const im = dtMs(r.issueDate), rm = r.receivingDate ? dtMs(r.receivingDate) : 0; return im && im < start && (!rm || rm >= start); });
      const given = rows.some(r => { const im = dtMs(r.issueDate); return im >= start && im < end; });
      if (!inHand && !given) {
        emptyDays++; emptyBy.set(p.name, (emptyBy.get(p.name) || 0) + 1);
        if (presentOn.has(d.iso) && presentOn.get(d.iso)!.has(paN(p.name))) presentEmpty++;
      }
    });
  });

  /* DAYS WITH WORK AND PEOPLE, PER NAME. */
  who.forEach(w => {
    const rows = rowsOf.get(w.key) || [];
    w.days = workDays.filter(d => rows.some(r => {
      const im = dtMs(r.issueDate), rm = r.receivingDate ? dtMs(r.receivingDate) : 0;
      return im && im < d.ms + DAY && (!rm || rm >= d.ms);
    })).length;
    w.people = c.teamSize(w.key, from);
    w.personDays = w.people * w.days;
  });
  const working = [...who.values()].filter(w => w.received > 0 || w.issued > 0);
  const ccList = working.filter(w => /company contractor/i.test(w.type));
  const ext = working.filter(w => /external contractor/i.test(w.type));
  const ccPcs = ccList.reduce((a, w) => a + w.received, 0);
  const ccPersonDays = ccList.reduce((a, w) => a + w.personDays, 0);
  const ccPeople = ccList.reduce((a, w) => a + w.people, 0);

  /* WORK LEFT WITH KARIGARS at the end of the week, and how much of it is old. */
  const endMs = Math.min(to, now);
  let wip = 0, wipOld = 0;
  base.forEach(r => {
    const im = dtMs(r.issueDate), rm = r.receivingDate ? dtMs(r.receivingDate) : 0;
    if (!im || im >= endMs || (rm && rm < endMs)) return;
    const p = ptNum(r.issuePieces); wip += p;
    if (endMs - im > 3 * DAY) wipOld += p;
  });

  return {
    wk: wkIso, from, to, days, workDays: workDays.length, received, issued, rejected, cut, pressed, value, noRate, undated,
    people: [...who.values()], karigars: karigars.length, active: karigars.filter(p => activeKeys.has(paN(p.name))).length,
    idle, stuck, dormant, salaried, med, p75, liftMedian, liftP75, top, turnMedian: paMedian(turn), byArt, emptyDays,
    emptyBy: [...emptyBy.entries()].sort((a, b) => b[1] - a[1]), presentEmpty, attDays,
    wip, wipOld, partial: to > now, ccList, ccPcs, ccPersonDays, ccPeople, ext,
  };
}

export interface AvgBase { avg: number; pcs: number; personDays: number; weeks: number; label: string; extPer: Map<string, number> }

/** paAvgBase: what one karigar makes in a day (company contractors), from the week or pooled over the last four weeks up to it. */
export function avgBase(c: Ctx, f: Facts, basis: string): AvgBase {
  if (basis !== '4w') {
    return { avg: f.ccPersonDays ? f.ccPcs / f.ccPersonDays : 0, pcs: f.ccPcs, personDays: f.ccPersonDays, weeks: 1, label: 'this week',
      extPer: new Map(f.ext.map(x => [x.key, x.personDays ? x.received / x.personDays : 0] as [string, number])) };
  }
  const weeks = c.weeksList().filter(w => w <= f.wk).slice(-4);
  let pcs = 0, pd = 0;
  const ext = new Map<string, { pcs: number; pd: number }>();
  weeks.forEach(w => {
    const t = w === f.wk ? f : c.facts(w);
    pcs += t.ccPcs; pd += t.ccPersonDays;
    t.ext.forEach(x => { const e = ext.get(x.key) || { pcs: 0, pd: 0 }; e.pcs += x.received; e.pd += x.personDays; ext.set(x.key, e); });
  });
  return { avg: pd ? pcs / pd : 0, pcs, personDays: pd, weeks: weeks.length, label: `the last ${weeks.length} week(s)`,
    extPer: new Map([...ext].map(([k, e]) => [k, e.pd ? e.pcs / e.pd : 0] as [string, number])) };
}

export interface Need { W: number; avg: number; perWeek: number; ext: { key: string; name: string; per: number; peopleNext: number; out: number }[];
  extOut: number; fromCC: number; need: number; have: number; diff: number; perDayToHit: number }

/** paNeed: how many company contractors the target needs, from the per-day average. */
export function needFor(c: Ctx, f: Facts, target: number, base: AvgBase): Need {
  const W = 6;
  const perWeek = base.avg * W;
  const ext = f.ext.map(x => {
    const per = base.extPer.has(x.key) ? base.extPer.get(x.key)! : (x.personDays ? x.received / x.personDays : 0);
    const peopleNext = c.teamSize(x.key, f.to);
    return { key: x.key, name: x.name, per, peopleNext, out: Math.round(peopleNext * per * W) };
  });
  const extOut = ext.reduce((a, x) => a + x.out, 0);
  const fromCC = Math.max(0, target - extOut);
  const need = perWeek > 0 ? Math.ceil(fromCC / perWeek) : 0;
  const have = f.ccPeople;
  return { W, avg: base.avg, perWeek, ext, extOut, fromCC, need, have, diff: need - have, perDayToHit: have ? fromCC / (have * W) : 0 };
}

/** paVerdict: the one sentence the week comes down to. */
export function verdictFor(f: Facts, need: Need, target: number): { key: string; head: string; why: string } {
  const gap = target - f.received;
  const avg = need.avg.toFixed(1);
  if (gap <= 0) {
    return { key: 'reached', head: `${nf(-gap)} above target`,
      why: `${nf(need.have)} company contractor(s) worked; at ${avg} pieces a day ${nf(need.need)} are enough for ${nf(target)}.` };
  }
  if (need.diff > 0) {
    return { key: 'hire', head: `${nf(need.diff)} more karigar(s) needed`,
      why: `One company contractor makes ${avg} pieces a day. ${nf(target)} needs ${nf(need.need)} of them working; ${nf(need.have)} worked this week.`
        + (f.dormant.length ? ` ${nf(f.dormant.length)} contractor(s) on your list have had no work for a month — start with them.` : '') };
  }
  return { key: 'output', head: 'Enough karigars — not enough pieces a day',
    why: `${nf(need.have)} worked and ${nf(need.need)} are enough at ${avg} a day, but this week fell short. To reach ${nf(target)} with them, each needs ${need.perDayToHit.toFixed(1)} a day.` };
}

/** A shared, refreshed copy of the registers worked into the page's lists (30 s, one refresh shared, a failed refresh never answers). */
export interface FeedDeps {
  cache: { refresh: () => Promise<string[]>; data: Record<string, any>; complete: boolean };
  now?: () => number;
  maxAgeMs?: number;
}
export class RegsFeed<T = Regs> {
  private d: FeedDeps;
  private build: (data: Record<string, unknown>) => T;
  private regs: T | null = null;
  private at = 0;
  private running: Promise<void> | null = null;
  lastError = '';
  constructor(d: FeedDeps, build: (data: Record<string, unknown>) => T = productionRegisters as unknown as (data: Record<string, unknown>) => T) { this.d = d; this.build = build; }
  private async refresh(): Promise<void> {
    const failed = await this.d.cache.refresh();
    if (failed.length || !this.d.cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
    this.regs = this.build({ ...this.d.cache.data });
    this.at = (this.d.now || Date.now)();
  }
  async current(what: string): Promise<{ regs: T; at: number }> {
    const now = (this.d.now || Date.now)(), max = this.d.maxAgeMs ?? 30_000;
    if (!this.regs || now - this.at > max) {
      if (!this.running) this.running = this.refresh().then(() => { this.lastError = ''; }, e => { this.lastError = String(e?.message || e).slice(0, 200); })
        .finally(() => { this.running = null; });
      await this.running;
      if (this.lastError) { this.regs = null; throw new Error(`The ${what} could not be worked out because the registers could not be read just now (${this.lastError}). Try again in a minute.`); }
    }
    if (!this.regs) throw new Error(`The ${what} is not ready yet: ${this.lastError || 'still reading'}`);
    return { regs: this.regs, at: this.at };
  }
}

/** A figure that is not a number is a broken result: refuse it. */
export function assertFinite(label: string, ...vals: unknown[]): void {
  for (const v of vals) if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${label} has a figure that is not a number, so nothing is shown`);
}
