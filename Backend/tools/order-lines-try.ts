/* TRY THE ORDER CONSOLE READ ON LIVE DATA. READ ONLY. Runs the same service the route uses (no sign-in needed here: it
 * runs on this PC with the database link) and prints how big and how fast each answer is.
 *   node --env-file=.env tools/order-lines-try.ts */
import { gzipSync } from 'node:zlib';
import { pgFromEnv } from '../src/lib/pg.ts';
import { SOURCES } from '../src/erp/order-alerts.ts';
import { RegistersCache } from '../src/erp/registers-cache.ts';
import { OrderLinesService } from '../src/erp/order-lines.ts';
import { livePageSource } from '../src/erp/deployed-page.ts';

const db = pgFromEnv(k => process.env[k] || '');
if (!db) { console.log('DATABASE_URL is not set'); process.exit(1); }
const fsPath = (rel: string) => new URL(rel, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const cache = new RegistersCache(db, [...SOURCES.map(s => s.path), 'pt_baseDone']);
const page = livePageSource(fsPath('../..'), fsPath('../.erp-pages'));
const s = new OrderLinesService({ cache, page, maxAgeMs: 0 });

const asks: [string, object][] = [
  ['first page, all lines (first read is whole)', {}],
  ['first page, all lines again (changes only)', {}],
  ['open lines only', { filters: { st: 'open' } }],
  ['to cut', { filters: { st: 'tocut' } }],
  ['search "SHP-"', { filters: { q: 'shp-' } }],
];
for (const [what, q] of asks) {
  const t0 = Date.now();
  const out: any = await s.query(q);
  const json = JSON.stringify(out), kb = Buffer.byteLength(json) / 1024, gz = gzipSync(json).length / 1024;
  console.log(JSON.stringify({ what, ms: Date.now() - t0, ok: out.ok, release: out.release, total: out.total, rows: out.rows?.length, answerKB: Math.round(kb), gzippedKB: Math.round(gz) }));
}
await db.close();
