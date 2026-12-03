/* JOB · ORDER ALERT LIST (30 Nov). One server builds pt_orderAlerts instead of every open ERP page.
 *
 *   ALERTS_JOB unset / 'off'   the job is not scheduled at all (the default)
 *   ALERTS_JOB = 'dry'         works the list out every run and logs what it WOULD write; writes nothing
 *   ALERTS_JOB = 'write'       also writes the changed lines (needs Umesh's yes before it is ever set anywhere)
 *
 * Every run: bring the registers up to date (registers-cache: changes only after the first read) → work the list out with the
 * ERP page's own code (page-code + oalEntry) → compare with the stored list → refuse a broken-looking result (safeToWrite) →
 * in 'write' only: write the differences in chunks, each chunk one all-or-nothing save. One run at a time. */

import { statSync } from 'node:fs';
import type { JobDef } from '../lib/tasks.ts';
import type { PgDb } from '../lib/pg.ts';
import { loadPage, type PageApp } from '../erp/page-code.ts';
import { SOURCES, buildEntries, diffEntries, diffSamples, safeToWrite, type AlertEntry } from '../erp/order-alerts.ts';
import { RegistersCache } from '../erp/registers-cache.ts';

export type AlertsMode = 'off' | 'dry' | 'write';
export const alertsMode = (v: string | undefined): AlertsMode => (v === 'dry' || v === 'write' ? v : 'off');

const NODE = 'pt_orderAlerts';
const CHUNK = 400;                 // lines per save, as the pages wrote them

/** The saves that turn the stored list into the new one: put changed/added lines, null for lines gone. */
export function alertChanges(next: Map<string, AlertEntry>, d: { add: string[]; change: string[]; remove: string[] }, nowMs: number) {
  const t = new Date(nowMs).toISOString();
  const out: { k: 'put'; p: string; v: unknown; t: string }[] = [];
  for (const k of [...d.add, ...d.change]) out.push({ k: 'put', p: `${NODE}/l/${k}`, v: { ...next.get(k), at: nowMs, w: 's' }, t });
  for (const k of d.remove) out.push({ k: 'put', p: `${NODE}/l/${k}`, v: null, t });
  return out;
}

export interface AlertsJobDeps {
  pg: PgDb;
  /** the built ERP page to run: a fixed file, or a source that answers the LIVE page (deployed-page.ts livePageSource) */
  pagePath: string | (() => { path: string; sha?: string });
  mode: AlertsMode;
  storage?: Record<string, string>;
  now?: () => number;
  log?: (line: object) => void;
  /** tests: stand-ins for the registers and the save */
  cache?: Pick<RegistersCache, 'refresh' | 'data' | 'last' | 'complete'>;
  save?: (changes: ReturnType<typeof alertChanges>) => Promise<void>;
}

export function makeOrderAlertsJob(d: AlertsJobDeps): JobDef {
  const now = d.now || Date.now;
  const cache = d.cache || new RegistersCache(d.pg, [...SOURCES.map(s => s.path), 'pt_baseDone', NODE]);
  let page: { app: PageApp; key: string; sha: string } | null = null;
  let busy = false;

  /** The page's code, loaded again whenever the page changes (a new live release, or the fixed file edited). */
  const pageNow = (): { app: PageApp; sha: string } => {
    const src = typeof d.pagePath === 'string' ? { path: d.pagePath, sha: '' } : d.pagePath();
    const key = src.path + '|' + statSync(src.path).mtimeMs;
    if (!page || page.key !== key) page = { app: loadPage(src.path, { storage: d.storage || {} }), key, sha: src.sha || '' };
    return page;
  };

  /** One all-or-nothing save per chunk, as the server (service role): the database's own rt_save, as pages save. */
  const save = d.save || (async (changes) => {
    for (let i = 0; i < changes.length; i += CHUNK) {
      await d.pg.tx(async sql => {
        await sql.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
        await sql.query(`select core.rt_save($1::jsonb, $2)`, [JSON.stringify(changes.slice(i, i + CHUNK)), 'server · order alerts']);
      });
    }
  });

  return {
    name: 'order-alerts',
    async run() {
      if (d.mode === 'off') return { rows: 0, details: { skipped: 'ALERTS_JOB is off' } };
      if (busy) return { rows: 0, details: { skipped: 'the last run is still going' } };
      busy = true;
      try {
        const t0 = now();
        const failed = await cache.refresh();
        if (failed.length || !cache.complete) throw new Error(`registers not read: ${failed.join(', ') || 'first read incomplete'}`);
        const t1 = now();
        const pg = pageNow();
        const next = buildEntries(pg.app, { ...cache.data });
        const stored = ((cache.data[NODE] || {}) as any).l || {};
        const diff = diffEntries(next, stored);
        const why = safeToWrite(next, stored, diff);
        const changes = alertChanges(next, diff, now());
        const facts = { mode: d.mode, erpRelease: pg.sha.slice(0, 12) || 'fixed file', lines: next.size, stored: Object.keys(stored).length, add: diff.add.length, change: diff.change.length,
          remove: diff.remove.length, samples: diffSamples(next, stored, diff), readMs: t1 - t0, workMs: now() - t1 };
        if (why) throw new Error('refused to write: ' + why);
        if (d.mode === 'write' && changes.length) await save(changes);
        d.log?.({ job: 'order-alerts', ...facts, wrote: d.mode === 'write' ? changes.length : 0 });
        return { rows: d.mode === 'write' ? changes.length : 0, details: facts };
      } finally { busy = false; }
    },
  };
}
