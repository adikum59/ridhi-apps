/* INVENTORY CATALOGUE · reading Amazon (through the gateway, nothing else): the listings report, the FNSKU report and the catalogue
 * details. Reports are asked for the careful way (lib/reports.ts: an equal report asked for in the last hour is REUSED, so this job and
 * Apps Script do not ask Amazon twice) and are never waited for beyond the given time: not ready = "come back next run", which is not
 * an error. A report that failed is an error. Catalogue calls go 8 ASINs at a time, with a time limit; a batch that fails is counted and
 * its ASINs are NOT treated as looked up. */

import { NotOwnerError, PausedError, ThrottledError, type AmazonGateway } from '../lib/gateway.ts';
import type { Brand } from '../lib/env.ts';
import { collectReport, findOrCreateReport } from '../lib/reports.ts';
import { withTimeout } from '../lib/with-timeout.ts';
import { CAT_BATCH, itemInfo, type Info } from './inv-cat-rules.ts';

export const LISTINGS_REPORT = 'GET_MERCHANT_LISTINGS_ALL_DATA';
export const FNSKU_REPORT = 'GET_FBA_MYI_UNSUPPRESSED_INVENTORY_DATA';
/** A report document bigger than this (characters) is refused: the whole text is held in memory. */
export const MAX_REPORT_CHARS = 120_000_000;

export interface CatFetchEnv {
  gw: AmazonGateway;
  brand: Brand;
  marketplace: string;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  callMs: number;
  job: string;
}

const msg = (e: unknown): string => String((e as Error)?.message || e).slice(0, 300);
/** errors that must stop everything (the switch says no) rather than be counted */
const isStop = (e: unknown) => e instanceof PausedError || e instanceof NotOwnerError;

export interface Pending { name: string; id: string | null; text: string | null; error: string | null; throttled: boolean }

/** Ask for a report (or find the one asked for in the last hour). A failure is stored in `error`, except the switches, which stop the run. */
export async function startReport(f: CatFetchEnv, name: string, reportType: string): Promise<Pending> {
  const p: Pending = { name, id: null, text: null, error: null, throttled: false };
  try {
    const r = await withTimeout(() => findOrCreateReport(f.gw, f.brand, { reportType, marketplaceIds: [f.marketplace] }, { dataset: 'listings', job: f.job }, f.now), f.callMs, `asking for the ${name} report`);
    p.id = r.reportId;
  } catch (e) {
    if (isStop(e)) throw e;
    if (e instanceof ThrottledError) p.throttled = true; else p.error = msg(e);
  }
  return p;
}

/** Look at the reports until each has its text or failed, or `waitUntil` (ms) is reached. Not ready is left as text = null. */
export async function awaitReports(f: CatFetchEnv, ps: Pending[], waitUntil: number, pollMs: number): Promise<void> {
  for (;;) {
    for (const p of ps) {
      if (p.text !== null || p.error) continue;
      try {
        if (!p.id) {                                   // the report could not be asked for (throttled): try again now
          const again = await startReport(f, p.name, p.name === 'listings' ? LISTINGS_REPORT : FNSKU_REPORT);
          p.id = again.id; p.error = again.error; p.throttled = again.throttled;
          if (!p.id) continue;
        }
        const t = await withTimeout(() => collectReport(f.gw, f.brand, p.id as string, { dataset: 'listings', job: f.job }), f.callMs, `reading the ${p.name} report`);
        if (t !== null) {
          if (t.length > MAX_REPORT_CHARS) throw new Error(`the ${p.name} report is larger than ${MAX_REPORT_CHARS} characters`);
          p.text = t; p.throttled = false;
        }
      } catch (e) {
        if (isStop(e)) throw e;
        if (e instanceof ThrottledError) p.throttled = true; else p.error = msg(e);
      }
    }
    if (ps.every(p => p.text !== null || p.error)) return;
    if (f.now() + pollMs > waitUntil) return;
    await f.sleep(pollMs);
  }
}

export interface Lookup {
  info: Map<string, Info>;
  /** ASINs whose batch was answered (an ASIN Amazon did not return is looked up, with no details) */
  looked: Set<string>;
  failedBatches: number;
  unreached: number;
  stoppedBy: 'time' | 'throttle' | null;
  errors: string[];
}

/** Catalogue details for these ASINs, CAT_BATCH at a time, until `deadline`. */
export async function lookupAsins(f: CatFetchEnv, asins: readonly string[], deadline: number): Promise<Lookup> {
  const out: Lookup = { info: new Map(), looked: new Set(), failedBatches: 0, unreached: 0, stoppedBy: null, errors: [] };
  for (let i = 0; i < asins.length; i += CAT_BATCH) {
    const batch = asins.slice(i, i + CAT_BATCH);
    if (f.now() > deadline) { out.unreached = asins.length - i; out.stoppedBy = 'time'; break; }
    try {
      const r: any = await withTimeout(() => f.gw.call('catalog.searchCatalogItems', f.brand, {
        path: '/catalog/2022-04-01/items',
        query: { marketplaceIds: f.marketplace, identifiersType: 'ASIN', includedData: 'summaries,images,relationships,productTypes,attributes', identifiers: batch.join(',') },
      }, { dataset: 'catalog', job: f.job }), f.callMs, 'the catalogue details');
      if (!r || typeof r !== 'object' || !Array.isArray(r.items)) throw new Error('the catalogue answer had no item list');
      for (const it of r.items) if (it && typeof it.asin === 'string') out.info.set(it.asin, itemInfo(it));
      for (const a of batch) out.looked.add(a);
    } catch (e) {
      if (isStop(e)) throw e;
      if (e instanceof ThrottledError) { out.unreached = asins.length - i; out.stoppedBy = 'throttle'; break; }
      out.failedBatches++;
      if (out.errors.length < 3) out.errors.push(msg(e));
    }
  }
  return out;
}
