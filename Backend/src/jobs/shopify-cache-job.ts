/* JOB · SHOPIFY CACHE (port of Pricing-API/ShopifyCache.gs): the shared copy of both stores' orders.
 *
 *   SHOPIFY_CACHE_JOB unset / 'off'   the job does nothing (the default)
 *   SHOPIFY_CACHE_JOB = 'dry'         fetches from Shopify, works out what it WOULD write, compares with the copy ERP data
 *                                     holds now, reports the differences; writes NOTHING
 *   SHOPIFY_CACHE_JOB = 'write'       also writes (needs Umesh's yes before it is ever set anywhere; switch the Apps Script
 *                                     trigger off FIRST, see below)
 *
 * The documents, exactly as the Apps Script kept them (collection / id, value { json: '<text>', at: <ms> }):
 *   shopify_cache/meta             the contents page { v, stores: { SP|CPC: { cursor, syncedAt, filledFrom, days } }, log, writes, prunedDay, countedDay }
 *   shopify_cache_days/SP_<day>    one day's orders { store, day, orders: { id: order } }
 *
 * Every run (a timer every 5 minutes, 08:00-22:00 IST; task.args.force = true runs outside hours too):
 *   1. read the contents page (a store with no cursor is FILLED with 30 days; the others ask "what changed since");
 *   2. per store: fetch, group by day placed, merge into that day's stored orders, put the day documents;
 *   3. once a day: prune (days past 90 leave, details leave at 60) and the count check (Shopify's ids per day against the copy);
 *   4. put the contents page LAST, so a screen that reads it never sees half a save.
 *
 * Differences from the Apps Script, all on the safe side:
 *   - a store's cursor moves only after ITS day documents were taken (the old code moved the shared object first, so a failed
 *     day write could still advance the cursor in the contents page and lose the changes);
 *   - a failing prune or count check no longer stops the contents page being written; it is reported and tried again;
 *   - a "changed since" that was cut short by the page loop (not by the clock) counts as partial too;
 *   - a stored contents page of ANOTHER format version is refused in 'write' (the old code started again over it);
 *   - a stored cursor that is not a time is refused (it would ask Shopify for every order ever);
 *   - one run at a time (a second one is skipped, no waiting for a lock); the failure count for the alert is kept in memory.
 * Same as before: working hours, the 5000-writes-a-day slowdown, the alert after 3 failed syncs in a row, 20 log entries.
 *
 * SWITCH-OVER: never let the Apps Script trigger (shopCacheTick) and this job write at the same time: two writers advance
 * two cursors over the same days. Order: 'dry' until the report is clean, remove the Apps Script trigger (shopCacheRemove),
 * set 'write'. */

import type { JobDef } from '../lib/tasks.ts';
import type { Env } from '../lib/env.ts';
import { createShopifyClient, ShopifyError, type ShopifyClient, type ShopifyStore } from '../lib/shopify.ts';
import type { DocSink, DocSource, SinkDoc } from '../lib/doc-sink.ts';
import { fetchOrders, fetchOrderIds } from './shopify-orders.ts';
import { clockIn, istDay, TZ_IST } from './shopify-time.ts';
import { SC, CACHE_BRANDS, META_COLL, DAYS_COLL, META_PATH, dayPath, scMs, scDone, scStrip, scMerge, putDoc, delDoc, canon, type Meta, type StoreState } from './shopify-cache-rules.ts';

export type CacheMode = 'off' | 'dry' | 'write';
export const cacheMode = (v: string | undefined): CacheMode => (v === 'dry' || v === 'write' ? v : 'off');

export interface CacheJobDeps {
  mode: CacheMode;
  sink: DocSink;
  source: DocSource;
  /** One client per run (it carries the request budget). Default: from the server's settings. */
  client?: (env: Env) => ShopifyClient;
  now?: () => number;
  /** Told once when the alert threshold of failed syncs in a row is reached (write mode only). */
  alert?: (subject: string, body: string) => Promise<void> | void;
  log?: (line: object) => void;
  /** Writes a day before the job slows down (default 5000, as before). */
  budget?: number;
  /** Most Shopify requests one run may make. */
  requestBudget?: number;
}

/** What a day's stored orders look like next to what would be written, for the dry report. */
export interface DayCompare {
  incoming: number; same: number; missingInStored: number; newerOnShopify: number; storedIsNewer: number; contentDiffers: number;
  /** Only when the whole day was loaded (fill / reload): orders the copy has that Shopify no longer sends. */
  onlyStored: number;
  samples: string[];
}
const newCompare = (): DayCompare => ({ incoming: 0, same: 0, missingInStored: 0, newerOnShopify: 0, storedIsNewer: 0, contentDiffers: 0, onlyStored: 0, samples: [] });

/** Compare the day's merged orders with the stored ones, for the orders just fetched (the others are untouched by merge). */
export function compareDay(stored: Record<string, any> | null, merged: Record<string, any>, ids: string[], whole: boolean, label: string, into: DayCompare): void {
  const st = stored || {};
  for (const id of ids) {
    into.incoming++;
    const had = Object.hasOwn(st, id) ? st[id] : undefined;
    const now = Object.hasOwn(merged, id) ? merged[id] : undefined;
    if (!now) continue;                                     // a removal: nothing to compare
    if (!had) { into.missingInStored++; continue; }
    const a = scMs(had.upd), b = scMs(now.upd);
    if (a === b && canon(had) === canon(now)) into.same++;
    else if (a === b) {
      into.contentDiffers++;
      if (into.samples.length < 6) into.samples.push(`${label} #${id}: ${Object.keys(now).filter(k => canon(now[k]) !== canon(had[k])).join(',')} differ at the same update time`);
    } else if (a < b) into.newerOnShopify++;
    else into.storedIsNewer++;
  }
  if (whole) for (const id of Object.keys(st)) if (!Object.hasOwn(merged, id)) into.onlyStored++;
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const plain = (e: unknown): string => (e instanceof ShopifyError ? e.message : String((e as Error)?.message || e)).slice(0, 200);

export function makeShopifyCacheJob(d: CacheJobDeps): JobDef {
  let busy = false;
  let fails = 0;
  const dryDone: { prunedDay?: string; countedDay?: string } = {};
  return {
    name: 'shopify-cache',
    async run(task, ctx) {
      if (d.mode === 'off') return { rows: 0, details: { skipped: 'SHOPIFY_CACHE_JOB is off' } };
      if (busy) return { rows: 0, details: { skipped: 'the last run is still going' } };
      busy = true;
      try {
        const now = d.now || ctx.now || Date.now;
        const write = d.mode === 'write';
        const force = task.args?.force === true;
        const nowMs = now();
        const { hour, minute } = clockIn(nowMs, TZ_IST);
        if (!force && (hour < SC.startH || hour >= SC.endH)) return { rows: 0, details: { skipped: 'outside working hours' } };

        const client = (d.client || ((env) => createShopifyClient({ env, now, budget: d.requestBudget ?? 300 })))(ctx.env);
        const readJson = async (coll: string, id: string): Promise<any | null> => {
          const v: any = await d.source.get(`${coll}/${id}`);
          if (v == null || typeof v.json !== 'string' || !v.json) return null;
          try { return JSON.parse(v.json); } catch { throw new Error(`${coll}/${id}: the stored copy cannot be read`); }
        };
        /** Put documents (write mode) and say how many; in dry nothing is sent. */
        let wouldWrite = 0;
        const commit = async (docs: SinkDoc[]): Promise<number> => {
          wouldWrite += docs.length;
          if (!write || !docs.length) return 0;
          await d.sink.put(docs);
          return docs.length;
        };

        /* 1. the contents page */
        const stored = await readJson(META_COLL, 'meta');
        let meta: Meta = stored ? clone(stored) : ({} as Meta);
        if (meta.v !== SC.ver) {
          if (stored && write) throw new Error(`the stored contents page is format ${String(stored.v)}; this job writes format ${SC.ver}. Refused.`);
          meta = { v: SC.ver, stores: {}, log: [] };           // another format (or none yet): start again
        }
        meta.stores = meta.stores || {};
        meta.log = Array.isArray(meta.log) ? meta.log : [];
        const today = istDay(nowMs);
        if (!meta.writes || meta.writes.day !== today) meta.writes = { day: today, n: 0 };
        /* BUDGET GUARD: near the day's ceiling it runs every 30 minutes instead of every 5. */
        if (!force && meta.writes.n > (d.budget ?? SC.budget) && minute % SC.slowEvery >= 5) return { rows: 0, details: { skipped: "over the day's write budget — slowed" } };

        const deadline = nowMs + SC.deadlineMs;
        const out: { ok: boolean; stores: Record<string, any>; writes: number; count?: any; prune?: any } = { ok: true, stores: {}, writes: 0 };
        const cmp: Record<string, DayCompare> = {};

        /* 2. each store: a fill or "changed since" */
        for (const b of CACHE_BRANDS) {
          const t0 = now(), r: Record<string, any> = { store: b };
          try {
            if (!client.configured(b)) throw new Error('the Shopify settings for this store are missing');
            const st: StoreState = clone(meta.stores[b] || { days: {} });
            st.days = st.days || {};
            const c = (cmp[b] = newCompare());
            const res = await syncStore(b, st, deadline, nowMs, c);
            r.mode = res.mode; r.orders = res.orders; r.days = res.dayCount; r.partial = res.partial;
            out.writes += await commit(res.docs);               // the days first…
            meta.stores[b] = res.st;                            // …and the store's place only once they are taken
          } catch (e) { r.err = plain(e); out.ok = false; }
          r.ms = now() - t0;
          out.stores[b] = r;
        }

        /* 3. the daily jobs; a failure here is reported, not allowed to stop the contents page */
        const prunedDay = write ? meta.prunedDay : dryDone.prunedDay;
        if (prunedDay !== today) {
          try {
            const p = await planPrune(meta, nowMs);
            out.writes += await commit(p.docs);
            for (const b of Object.keys(p.days)) meta.stores[b].days = p.days[b];
            if (write) meta.prunedDay = today; else dryDone.prunedDay = today;
            out.prune = { docs: p.docs.length };
          } catch (e) { out.prune = { err: plain(e) }; out.ok = false; }
        }
        const countedDay = write ? meta.countedDay : dryDone.countedDay;
        if (now() < deadline && countedDay !== today) {
          try {
            const c = await planCount(meta, nowMs, deadline);
            out.writes += await commit(c.docs);
            for (const b of Object.keys(c.days)) meta.stores[b].days = c.days[b];
            if (write) meta.countedDay = today; else dryDone.countedDay = today;
            out.count = c.report;
          } catch (e) { out.count = { err: plain(e) }; out.ok = false; }
        }

        /* 4. the contents page LAST */
        meta.writes.n += out.writes + 1;
        meta.log = meta.log.concat([{ at: new Date(nowMs).toISOString(), ok: out.ok, writes: out.writes, stores: out.stores, count: out.count || null }]).slice(-SC.logMax);
        const metaDoc = putDoc(META_PATH, meta, now());
        if (write) await d.sink.put([metaDoc]);
        const rows = write ? out.writes + 1 : 0;

        const facts = { mode: d.mode, ok: out.ok, stores: out.stores, prune: out.prune, count: out.count, requests: client.used(),
          wouldWrite: wouldWrite + 1, storedContents: stored ? { cursors: Object.fromEntries(CACHE_BRANDS.map(b => [b, stored.stores?.[b]?.cursor || null])) } : null,
          compare: write ? undefined : cmp };
        d.log?.({ job: 'shopify-cache', ...facts, wrote: rows });

        if (write) {
          fails = out.ok ? 0 : fails + 1;
          if (fails === SC.alertAfter && d.alert) {
            try {
              await d.alert(`Shopify orders copy: ${SC.alertAfter} syncs in a row failed`,
                `The shared copy of the Shopify orders has not been brought up to date for the last ${SC.alertAfter} runs.\n\nLast answer: ${JSON.stringify({ stores: out.stores, prune: out.prune, count: out.count })}`);
            } catch { /* an alert that cannot be sent never fails the run */ }
          }
        }
        /* a failed write run is a failed run (job_runs shows it); a dry run reports its failures in the details instead,
         * so the comparison of the stores that did work is not lost */
        if (!out.ok && write) throw new Error('shopify-cache (write): ' + JSON.stringify({ stores: out.stores, prune: out.prune, count: out.count }).slice(0, 440));
        return { rows, details: facts };

        /* ---------- one store: a fill (no cursor yet) or "changed since" ---------- */
        async function syncStore(b: ShopifyStore, st: StoreState, deadlineMs: number, nMs: number, c: DayCompare) {
          let got: any[] = [], cursor = '', mode: 'fill' | 'since', partial = false, complete = false;
          if (!st.cursor) {
            mode = 'fill';
            const from = istDay(nMs - SC.fillDays * 86400000), to = istDay(nMs + 86400000);
            const f = await fetchOrders(client, b, { mode: 'dates', fromIso: from, toIso: to, unfulfilled: false }, { deadlineMs });
            if (f.more) throw new Error('the first fill did not fit in one run — nothing written');
            got = f.orders; cursor = f.cursor; st.filledFrom = from; complete = true;
          } else {
            mode = 'since';
            const cur = scMs(st.cursor);
            if (!cur) throw new Error('the stored cursor is not a time — refused (it would ask for every order ever)');
            const since = new Date(cur - SC.overlapMs).toISOString();
            let next = '', finished = false;
            for (let p = 0; p < 20; p++) {
              const r = await fetchOrders(client, b, { mode: 'since', since, next: next || undefined }, { deadlineMs });
              if (!p) cursor = r.cursor;
              got = got.concat(r.orders || []);
              if (!r.next) { finished = true; break; }
              next = r.next;
              if (now() > deadlineMs) { partial = true; break; }
            }
            if (!finished) partial = true;                       // out of passes with pages still to read: not whole
          }
          /* By day placed. A day inside the filled range is complete, so a fill REPLACES it; a "changed since" merges. */
          const byDay: Record<string, any[]> = {};
          got.forEach(o => { const dd = String(o.at || ''); if (dd) (byDay[dd] = byDay[dd] || []).push(o); });
          const docs: SinkDoc[] = [];
          for (const dd of Object.keys(byDay)) {
            const doc = await readJson(DAYS_COLL, `${b}_${dd}`);       // read in dry too: it is what the report compares with
            const stored: Record<string, any> | null = (doc && doc.orders) || null;
            const map: Record<string, any> = complete ? {} : { ...(stored || {}) };      // a copy: the stored one is what the report compares with
            scMerge(map, byDay[dd], nMs);
            compareDay(stored, map, byDay[dd].filter(o => !o.gone).map(o => String(o.id)), complete, `${b} ${dd}`, c);
            docs.push(putDoc(dayPath(b, dd), { store: b, day: dd, orders: map }, now()));
            st.days[dd] = nMs;
          }
          /* The cursor moves only when Shopify has said everything; a partial run is asked again from the same place. */
          if (!partial && cursor) st.cursor = cursor;
          if (!partial) st.syncedAt = nMs;
          return { mode, orders: got.length, dayCount: Object.keys(byDay).length, docs, partial, st };
        }

        /* ---------- once a day: days older than 90 leave; the day that has just turned 60 loses its customer details ---------- */
        async function planPrune(m: Meta, nMs: number) {
          const keep = istDay(nMs - SC.keepDays * 86400000), strip = istDay(nMs - (SC.stripDays + 1) * 86400000);
          const docs: SinkDoc[] = [], days: Record<string, Record<string, number>> = {};
          for (const b of CACHE_BRANDS) {
            const st = m.stores[b];
            if (!st || !st.days) continue;
            const nd = { ...st.days };
            for (const dd of Object.keys(st.days)) {
              if (dd >= keep && dd !== strip) continue;
              const doc = await readJson(DAYS_COLL, `${b}_${dd}`);
              if (!doc) { delete nd[dd]; continue; }
              const map: Record<string, any> = {};
              Object.keys(doc.orders || {}).forEach(id => {
                const o = doc.orders[id];
                if (dd < keep && scDone(o)) return;
                map[id] = scStrip(o, nMs);
              });
              if (!Object.keys(map).length) { docs.push(delDoc(dayPath(b, dd))); delete nd[dd]; }
              else { docs.push(putDoc(dayPath(b, dd), { store: b, day: dd, orders: map }, now())); nd[dd] = nMs; }
            }
            days[b] = nd;
          }
          return { docs, days };
        }

        /* ---------- THE COUNT CHECK, once a day: Shopify's order ids per day against the copy's. A day that does not match is
         * loaded again whole: the only way an order DELETED on Shopify leaves the copy, since "changed since" never reports one. ---------- */
        async function planCount(m: Meta, nMs: number, deadlineMs: number) {
          const docs: SinkDoc[] = [], days: Record<string, Record<string, number>> = {}, rep: Record<string, any> = {};
          for (const b of CACHE_BRANDS) {
            const st = m.stores[b];
            if (!st || !st.filledFrom || !st.cursor) continue;
            const lo = istDay(nMs - SC.fillDays * 86400000);
            const from = st.filledFrom > lo ? st.filledFrom : lo, to = istDay(nMs);
            const ids = await fetchOrderIds(client, b, from, to, { deadlineMs });
            if (ids.more) { rep[b] = 'too many to count in one run'; continue; }
            const set: Record<string, 1> = {};
            Object.keys(ids.days).concat(Object.keys(st.days || {})).forEach(dd => { if (dd >= from && dd <= to) set[dd] = 1; });
            const bad: string[] = [];
            for (const dd of Object.keys(set)) {
              const doc = st.days[dd] ? await readJson(DAYS_COLL, `${b}_${dd}`) : null;
              const mine = Object.keys((doc && doc.orders) || {}).sort().join(), theirs = (ids.days[dd] || []).slice().sort().join();
              if (mine !== theirs) bad.push(dd);
            }
            bad.sort();
            const nd = { ...st.days };
            if (bad.length) {
              const f = await fetchOrders(client, b, { mode: 'dates', fromIso: bad[0], toIso: bad[bad.length - 1], unfulfilled: false }, { deadlineMs });
              if (f.more) { rep[b] = 'mismatched days too many to reload in one run: ' + bad.join(', '); continue; }
              for (const dd of bad) {
                const map: Record<string, any> = {};
                scMerge(map, (f.orders || []).filter((o: any) => o.at === dd), nMs);
                if (Object.keys(map).length) { docs.push(putDoc(dayPath(b, dd), { store: b, day: dd, orders: map }, now())); nd[dd] = nMs; }
                else { docs.push(delDoc(dayPath(b, dd))); delete nd[dd]; }
              }
            }
            days[b] = nd;
            rep[b] = { days: Object.keys(set).length, reloaded: bad };
          }
          return { docs, days, report: rep };
        }
      } finally { busy = false; }
    },
  };
}
