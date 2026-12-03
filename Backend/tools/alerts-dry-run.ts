/* DRY RUN of the server-built order alert list. READ ONLY: reads the registers from ERP data, works the list out with the
 * page's own code, and compares it with the list the pages wrote. Writes nothing anywhere.
 * Runs twice: the first read is whole, the second only takes what changed since (the speed a timed job would have).
 *   node --env-file=.env tools/alerts-dry-run.ts            (LINE_HOLD=1 to work it out as a page with lineHold on) */
import { pgFromEnv } from '../src/lib/pg.ts';
import { loadPage } from '../src/erp/page-code.ts';
import { SOURCES, buildEntries, diffEntries, diffSamples, safeToWrite } from '../src/erp/order-alerts.ts';
import { RegistersCache } from '../src/erp/registers-cache.ts';

const db = pgFromEnv(k => process.env[k] || '');
if (!db) { console.log('DATABASE_URL is not set'); process.exit(1); }
const page = new URL('../../Replenish-App/public/index.html', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const cache = new RegistersCache(db, [...SOURCES.map(s => s.path), 'pt_baseDone', 'pt_orderAlerts']);

for (const round of [1, 2]) {
  const t0 = Date.now();
  const failed = await cache.refresh();
  const t1 = Date.now();
  if (failed.length || !cache.complete) { console.log(JSON.stringify({ round, stopped: 'lists not read', failed, stats: cache.last })); continue; }
  const app = loadPage(page, { storage: process.env.LINE_HOLD === '1' ? { lineHold: '1' } : {} });
  const lists: Record<string, unknown> = { ...cache.data };
  const next = buildEntries(app, lists);
  const t2 = Date.now();
  const stored = ((cache.data.pt_orderAlerts || {}) as any).l || {};
  const d = diffEntries(next, stored);
  const why = safeToWrite(next, stored, d);
  console.log(JSON.stringify({ round, ms: { read: t1 - t0, work: t2 - t1 }, read: cache.last, wouldWrite: why ? 'NO: ' + why : 'yes (dry run: nothing written)',
    serverLines: next.size, storedLines: Object.keys(stored).length, wouldAdd: d.add.length, wouldChange: d.change.length, wouldRemove: d.remove.length, samples: diffSamples(next, stored, d) }));
}
await db.close();
