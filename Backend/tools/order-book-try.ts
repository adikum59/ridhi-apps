/* TRY THE ORDER CONSOLE BOOK VIEW ON LIVE DATA. READ ONLY. Prints size, speed, tiles, dropdown sizes and one row's columns.
 *   node --env-file=.env tools/order-book-try.ts */
import { gzipSync } from 'node:zlib';
import { pgFromEnv } from '../src/lib/pg.ts';
import { SOURCES, CONSOLE_SOURCES } from '../src/erp/order-alerts.ts';
import { RegistersCache } from '../src/erp/registers-cache.ts';
import { OrderLinesService } from '../src/erp/order-lines.ts';
import { livePageSource } from '../src/erp/deployed-page.ts';

const db = pgFromEnv(k => process.env[k] || '');
if (!db) { console.log('DATABASE_URL is not set'); process.exit(1); }
const fsPath = (rel: string) => new URL(rel, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const cache = new RegistersCache(db, [...SOURCES.map(s => s.path), 'pt_baseDone', ...CONSOLE_SOURCES.map(s => s.path)]);
const s = new OrderLinesService({ cache, page: livePageSource(fsPath('../..'), fsPath('../.erp-pages')), maxAgeMs: 0 });

for (const [what, q] of [['pending book', { book: true }], ['pending book again', { book: true }],
  ['complete book', { book: true, view: 'bookdone' }], ['pending, tile "Still to make"', { book: true, kpi: 'pendingMake' }]] as [string, any][]) {
  const t0 = Date.now();
  const out: any = await s.book(q);
  const json = JSON.stringify(out);
  console.log(JSON.stringify({ what, ms: Date.now() - t0, ok: out.ok, error: out.error, total: out.total, rows: out.rows?.length,
    KB: Math.round(json.length / 1024), gzKB: Math.round(gzipSync(json).length / 1024), tiles: out.tiles,
    options: out.options && Object.fromEntries(Object.entries(out.options).map(([k, v]: any) => [k, v.length])) }));
}
const page: any = await s.book({ book: true });
const filled = (k: string) => page.rows.filter((r: any) => r.cols[k] != null && !(Array.isArray(r.cols[k]) && !r.cols[k].length)).length;
console.log('of', page.rows.length, 'rows, columns with something in them:', JSON.stringify({ qc: filled('qc'), fg: filled('fg'), vendor: filled('vendor'),
  qtyAdj: filled('qtyAdj'), odrPending: filled('odrPending'), odrRow: filled('odrRow') }));
const ex = page.rows.find((r: any) => r.cols.qc) || {};
console.log('example:', JSON.stringify({ line: ex.orderNo + ' ' + ex.sku, qc: ex.cols?.qc, fg: ex.cols?.fg, vendor: ex.cols?.vendor && { given: ex.cols.vendor.given, back: ex.cols.vendor.back } }));
await db.close();
