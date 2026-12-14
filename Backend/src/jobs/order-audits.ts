/* JOB · ORDER AUDITS (E9, Pricing-API/OrderAudits.gs). The audits of the Orders workbooks, on a timer, into a table, with an alert.
 *
 * Apps Script only ever ran these by hand from the editor (ordersDupCheck / dailyAudit / weeklyAudit, output in the log, nothing
 * stored, nobody told). This job runs the same three checks on a timer, stores the result of each as ONE document
 * (orderAudits/<SP|CPC>_<dup|daily|weekly>) and says so on Telegram when a check fails or cannot be made.
 *
 *   ORDER_AUDITS_JOB unset / 'off'   the job does nothing (the default; also any value other than the two below)
 *   ORDER_AUDITS_JOB = 'dry'         works every check out, compares with the documents ERP data holds now and reports the
 *                                    differences in the run's details. Writes NOTHING and sends NO alert.
 *   ORDER_AUDITS_JOB = 'write'       also writes the documents (one all-or-nothing-per-piece fs_docs_put) and alerts.
 *                                    Needs Umesh's yes before it is ever set anywhere.
 *
 * Not ported from OrderAudits.gs, on purpose: daySplit (a person's question about ONE day, with a day to give), mcfCheck
 * (asks Amazon whether MCF is allowed: it belongs to Mcf.gs), accCheck (reads Apps Script's scratch tabs, which will not
 * exist), shopifyCheck (a Shopify call: it moves with ShopifyCache / ShopifySkuSales).
 *
 * Where the rows come from is GIVEN (the Orders workbooks and the nightly caches are Google Sheets today): OrdersSource and
 * CacheSource. Where the documents go is GIVEN too (DocSink; SupabaseDocSink in lib/doc-sink.ts is the real one).
 *
 * The rules (each has a test):
 *   - one run at a time; a source that does not answer in time is given up on, and its check is an 'error', never 'ok';
 *   - a check that cannot be made, or compares nothing, is 'error' - not a silent "ok";
 *   - an 'error' never wipes a good stored result: the old numbers stay, only status / error / time change;
 *   - every document is size-limited and carries only plain numbers and text; nothing secret is ever in it;
 *   - alerts: a failing check is told once, again only after 24 h or when it recovered and failed again (state is in the
 *     stored document); an alert that cannot be sent never fails the run;
 *   - the job fails (shows in backend.job_runs) when a check could not be made or the documents could not be written. */

import type { JobCtx, JobDef, Task } from '../lib/tasks.ts';
import type { Brand } from '../lib/env.ts';
import type { DocSink, DocSource, FsDoc } from '../lib/doc-sink.ts';
import { withTimeout } from '../lib/with-timeout.ts';
import {
  BRAND_NAME, NIGHTLY_DAILY_DAYS, dailyAudit, dupCheck, renderDaily, renderDup, renderWeekly, verdict, weeklyAudit,
  type DailyResult, type DupResult, type Status, type WeeklyResult,
} from './order-audits-checks.ts';

export type AuditsMode = 'off' | 'dry' | 'write';
/** Only the two exact words turn it on; anything else (a typo, "on", "true") is OFF. Never write by default. */
export const auditsMode = (v: string | undefined): AuditsMode => {
  const s = String(v ?? '').trim().toLowerCase();
  return s === 'dry' || s === 'write' ? s : 'off';
};

export type Kind = 'dup' | 'daily' | 'weekly';
export const KINDS: readonly Kind[] = ['dup', 'daily', 'weekly'];
export const COLLECTION = 'orderAudits';
export const docPath = (brand: Brand, kind: Kind) => `${COLLECTION}/${brand}_${kind}`;

export const MAX_ROWS = 1_000_000;                 // a Google workbook holds at most 10 million cells = 1 million rows of 10 columns
export const MAX_DOC_BYTES = 200_000;
export const SOURCE_TIMEOUT_MS = 90_000;
export const RUN_BUDGET_MS = 4 * 60_000;
export const RENOTIFY_MS = 24 * 3_600_000;
const REPORT_LINES = 150;
const LINE_CHARS = 200;

export interface OrdersSource {
  /** The brand's Orders tab, header row removed, columns A..J (more are fine). Throws when it cannot be read. */
  rows(brand: Brand): Promise<unknown[][]>;
}
export interface CacheSource {
  /** The nightly cache "daily" or "weekly" as one parsed object; null when it was never written. Throws when it cannot be read. */
  read(name: 'daily' | 'weekly'): Promise<unknown | null>;
}

export interface OrderAuditsDeps {
  orders: OrdersSource;
  caches: CacheSource;
  sink: DocSink;
  /** the documents as ERP data holds them now; without it every run is "new" and a failing check is told every run */
  stored?: DocSource;
  /** Telegram (lib/alerts.ts makeAlerter); never needed in dry */
  alert?: (text: string) => Promise<unknown>;
  /** tests; otherwise ORDER_AUDITS_JOB is read at every run */
  mode?: AuditsMode;
  log?: (line: object) => void;
  sourceTimeoutMs?: number;
  budgetMs?: number;
}

interface Args { kinds: Kind[]; days?: number; weeks?: number }

/** The task's own arguments, checked. A typo is refused with a reason rather than guessed at. */
export function checkArgs(raw: unknown): Args {
  if (raw === undefined) return { kinds: [...KINDS] };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('args must be an object');
  const a = raw as Record<string, unknown>;
  for (const k of Object.keys(a)) if (!['kinds', 'days', 'weeks'].includes(k)) throw new Error(`unknown arg "${k.slice(0, 40)}"`);
  const out: Args = { kinds: [...KINDS] };
  if (a.kinds !== undefined) {
    if (!Array.isArray(a.kinds) || !a.kinds.length || a.kinds.some(k => !KINDS.includes(k as Kind))) throw new Error(`kinds must be a non-empty list of ${KINDS.join(' / ')}`);
    out.kinds = KINDS.filter(k => (a.kinds as unknown[]).includes(k));
  }
  for (const name of ['days', 'weeks'] as const) {
    if (a[name] === undefined) continue;
    const n = a[name];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 1) throw new Error(`${name} must be a number of at least 1`);
    out[name] = Math.floor(n);
  }
  if (out.days !== undefined && out.days > NIGHTLY_DAILY_DAYS) throw new Error(`days must be at most ${NIGHTLY_DAILY_DAYS}`);
  if (out.weeks !== undefined && out.weeks > 104) throw new Error('weeks must be at most 104');
  return out;
}

/** What goes into one document: the result in plain numbers and text, cut to a known size. */
export interface AuditDoc extends Record<string, unknown> {
  v: 1; brand: Brand; kind: Kind; status: Status; headline: string; at: string; summary: unknown; bad: unknown[]; report: string[];
  error?: string; alertedAt?: string;
}

const line = (s: string) => (s.length > LINE_CHARS ? s.slice(0, LINE_CHARS - 1) + '…' : s);
function cutReport(lines: string[]): string[] {
  const out = lines.slice(0, REPORT_LINES).map(line);
  if (lines.length > REPORT_LINES) out.push(`… ${lines.length - REPORT_LINES} more line(s)`);
  return out;
}
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'number' && !Number.isFinite(x) ? null : x)));

/** The document for one finished check. Refuses one that would be larger than MAX_DOC_BYTES. */
export function auditDoc(r: DupResult | DailyResult | WeeklyResult, at: string): AuditDoc {
  const v = verdict(r);
  let summary: unknown, bad: unknown[], report: string[];
  if (r.kind === 'dup') {
    summary = { back: r.back, rows: r.rows, dupRows: r.dupRows, badRows: r.badRows };
    bad = Object.keys(r.dupDay).sort().slice(-60).map(d => ({ day: d, rows: r.perDay[d], repeated: r.dupDay[d] }));
    report = renderDup(r);
  } else if (r.kind === 'daily') {
    summary = { back: r.back, days: r.days.length, bad: r.bad, totS: r.totS, totK: r.totK, offRows: r.offRows, cacheAt: r.cacheAt, cacheShape: r.cacheShape, badRows: r.badRows };
    bad = r.days.filter(x => x.off).slice(-60).map(x => ({ day: x.day, sheet: x.sheet, cache: x.cache, ratio: x.ratio }));
    report = renderDaily(r);
  } else {
    summary = { weeks: r.weeks, compared: r.rows.length, bad: r.bad.length, cacheAt: r.cacheAt, cacheShape: r.cacheShape, badRows: r.badRows };
    bad = r.bad.slice(-30).map(w => ({ week: w, ...(r.rows.find(x => x.week === w) || {}), asinsDiffer: r.asins[w].n, top: r.asins[w].top }));
    report = renderWeekly(r);
  }
  const doc = plain<AuditDoc>({ v: 1, brand: r.brand, kind: r.kind, status: v.status, headline: v.headline, at, summary, bad, report: cutReport(report) });
  if (JSON.stringify(doc).length > MAX_DOC_BYTES) throw new Error(`the ${r.brand} ${r.kind} result is larger than ${MAX_DOC_BYTES} bytes`);
  return doc;
}

/** A check that could not be made. It keeps the old numbers (if any): only the status, the reason and the time change. */
export function errorDoc(brand: Brand, kind: Kind, at: string, why: string, prev: Record<string, unknown> | null): AuditDoc {
  const keep = prev && prev.v === 1 ? prev : {};
  return plain<AuditDoc>({ summary: null, bad: [], report: [], ...keep, v: 1, brand, kind, status: 'error', headline: 'the check could not be made', at, error: why.slice(0, 300) });
}

/** Which of the document's facts differ from the stored one: 'new' (none stored), 'same', or the names that changed. */
export function diffDoc(prev: Record<string, unknown> | null, next: AuditDoc): { change: 'new' | 'same' | 'changed'; fields: string[] } {
  if (!prev) return { change: 'new', fields: [] };
  const fields: string[] = [];
  if (prev.status !== next.status) fields.push('status');
  const ps: any = prev.summary && typeof prev.summary === 'object' ? prev.summary : {}, ns: any = next.summary && typeof next.summary === 'object' ? next.summary : {};
  for (const k of new Set([...Object.keys(ps), ...Object.keys(ns)])) if (JSON.stringify(ps[k]) !== JSON.stringify(ns[k])) fields.push('summary.' + k);
  if (JSON.stringify(prev.bad ?? null) !== JSON.stringify(next.bad)) fields.push('bad');
  if (prev.error !== next.error) fields.push('error');
  return fields.length ? { change: 'changed', fields } : { change: 'same', fields };
}

/** Tell about this document now? A failing check: the first time, after it recovered, or again after RENOTIFY_MS. */
export function shouldAlert(next: AuditDoc, prev: Record<string, unknown> | null, nowMs: number, renotifyMs = RENOTIFY_MS): boolean {
  if (next.status === 'ok') return false;
  if (!prev || prev.status === 'ok') return true;
  const was = Date.parse(String(prev.alertedAt ?? ''));
  return !Number.isFinite(was) || nowMs - was >= renotifyMs;
}

export function alertText(docs: AuditDoc[]): string {
  const lines = docs.map(d => `${BRAND_NAME[d.brand]} ${d.kind}: ${d.status.toUpperCase()} - ${d.error ? d.error : d.headline}`);
  return ('Order audits need a look:\n' + lines.join('\n')).slice(0, 3000);
}

export function makeOrderAuditsJob(d: OrderAuditsDeps): JobDef {
  let busy = false;
  const sourceMs = d.sourceTimeoutMs ?? SOURCE_TIMEOUT_MS;
  const budgetMs = d.budgetMs ?? RUN_BUDGET_MS;

  return {
    name: 'order-audits',
    async run(task: Task, ctx: JobCtx) {
      const mode = d.mode ?? auditsMode(ctx.env('ORDER_AUDITS_JOB'));
      if (mode === 'off') return { rows: 0, details: { skipped: 'ORDER_AUDITS_JOB is off' } };
      if (busy) return { rows: 0, details: { skipped: 'the last run is still going' } };
      busy = true;
      try {
        const args = checkArgs(task.args);
        const brands: Brand[] = task.brand ? [task.brand] : ['SP', 'CPC'];
        const t0 = ctx.now();
        const at = new Date(t0).toISOString();
        const docs: AuditDoc[] = [];
        const prevOf = new Map<string, Record<string, unknown> | null>();
        const problems: string[] = [];

        const prev = async (brand: Brand, kind: Kind) => {
          const p = docPath(brand, kind);
          if (!prevOf.has(p)) {
            let got: Record<string, unknown> | null = null;
            if (d.stored) { try { got = await withTimeout(() => d.stored!.get(p), sourceMs, `reading ${p}`); } catch (e) { problems.push(`${p}: ${msg(e)}`); } }
            prevOf.set(p, got);
          }
          return prevOf.get(p) ?? null;
        };

        // each nightly cache is read once per run, only if a check needs it
        const cacheMemo = new Map<string, Promise<{ ok: true; v: unknown } | { ok: false; why: string }>>();
        const cache = (name: 'daily' | 'weekly') => {
          if (!cacheMemo.has(name)) cacheMemo.set(name, withTimeout(() => d.caches.read(name), sourceMs, `reading the ${name} cache`)
            .then(v => ({ ok: true as const, v }), e => ({ ok: false as const, why: msg(e) })));
          return cacheMemo.get(name)!;
        };

        for (const brand of brands) {
          let rows: unknown[][] | null = null, why = '';
          if (ctx.now() - t0 > budgetMs) why = 'the run was out of time before this brand';
          else {
            try {
              const got = await withTimeout(() => d.orders.rows(brand), sourceMs, `reading the ${BRAND_NAME[brand]} orders`);
              if (!Array.isArray(got)) throw new Error('the orders rows were not a list');
              if (got.length > MAX_ROWS) throw new Error(`more than ${MAX_ROWS} order rows`);
              if (!got.length) throw new Error('the orders tab has no rows');     // a workbook that reads empty is a failure to read, not a clean book
              rows = got;
            } catch (e) { why = msg(e); }
          }
          for (const kind of args.kinds) {
            const pv = await prev(brand, kind);
            try {
              if (!rows) throw new Error(why);
              let r: DupResult | DailyResult | WeeklyResult;
              if (kind === 'dup') r = dupCheck(rows, brand, ctx.now(), args.days);
              else {
                const c = await cache(kind);
                if (!c.ok) throw new Error(c.why);
                r = kind === 'daily' ? dailyAudit(rows, c.v, brand, ctx.now(), args.days) : weeklyAudit(rows, c.v, brand, ctx.now(), args.weeks);
              }
              docs.push(auditDoc(r, at));
            } catch (e) {
              docs.push(errorDoc(brand, kind, at, msg(e), pv));
            }
          }
        }

        const facts: Record<string, unknown>[] = [];
        const toTell: AuditDoc[] = [];
        for (const doc of docs) {
          const pv = prevOf.get(docPath(doc.brand, doc.kind)) ?? null;
          const tell = shouldAlert(doc, pv, ctx.now());
          if (tell) { toTell.push(doc); doc.alertedAt = new Date(ctx.now()).toISOString(); }
          else if (doc.status !== 'ok' && pv?.alertedAt && pv.status !== 'ok') doc.alertedAt = String(pv.alertedAt);
          facts.push({ path: docPath(doc.brand, doc.kind), status: doc.status, headline: doc.headline, ...(doc.error ? { error: doc.error } : {}), ...diffDoc(pv, doc), tell });
        }
        const errors = docs.filter(x => x.status === 'error');
        const details: Record<string, unknown> = { mode, collection: COLLECTION, docs: facts, failing: docs.filter(x => x.status === 'fail').length, errors: errors.length, problems: problems.slice(0, 10), ms: ctx.now() - t0 };

        if (mode === 'dry') {
          d.log?.({ job: 'order-audits', mode, docs: docs.length, wouldAlert: toTell.length });
          return { rows: 0, details: { ...details, wouldWrite: docs.length, wouldAlert: toTell.map(x => docPath(x.brand, x.kind)) } };
        }

        const now = new Date(ctx.now()).toISOString();
        const fsDocs: FsDoc[] = docs.map(x => ({ k: 'put', p: docPath(x.brand, x.kind), v: x, t: now }));
        let putError: unknown = null;
        try { await d.sink.put(fsDocs); } catch (e) { putError = e; }
        let alerted = 0;
        if (toTell.length && d.alert) {
          try { await withTimeout(() => d.alert!(alertText(toTell)), 15_000, 'the alert'); alerted = toTell.length; } catch { /* an alert that cannot be sent never fails the run */ }
        }
        d.log?.({ job: 'order-audits', mode, docs: docs.length, written: putError ? 0 : docs.length, alerted, errors: errors.length });
        if (putError) throw new Error(`the audit documents were not written: ${msg(putError)}`);
        if (errors.length) throw new Error(`${errors.length} check(s) could not be made: ${errors.slice(0, 3).map(x => `${x.brand} ${x.kind} (${x.error})`).join('; ')}`.slice(0, 480));
        return { rows: docs.length, details: { ...details, written: docs.length, alerted } };
      } finally { busy = false; }
    },
  };
}

function msg(e: unknown): string { return String((e as Error)?.message || e).slice(0, 300); }
