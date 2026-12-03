/* READ-ONLY CHECK of every fast screen read, on the REAL database, with the page built from src/ (Replenish-App/public).
 *   node --env-file=.env tools/reads-check.ts
 * Loads the registers once (as the server does), then asks each screen read twice: the first time includes the page code
 * loading, the second is what a person waits for after that. Prints ok / rows / answer size / time. Writes nothing. */
process.env.TZ = process.env.TZ || 'Asia/Kolkata';   // as the server (standalone.ts): the page's day counts are India days
import { pgFromEnv } from '../src/lib/pg.ts';
import { processEnv } from '../src/lib/env.ts';
import { RegistersCache } from '../src/erp/registers-cache.ts';
import { SOURCES, CONSOLE_SOURCES } from '../src/erp/order-alerts.ts';
import { OrderLinesService } from '../src/erp/order-lines.ts';
import { FlowReadService, flowSources } from '../src/erp/reads/flow.ts';
import { FinishedGoodsService, finishedGoodsSources } from '../src/erp/reads/finished-goods.ts';
import { QualityControlService, qualityControlPaths } from '../src/erp/reads/quality-control.ts';
import { SalesOrdersService, salesOrdersSources } from '../src/erp/reads/sales-orders.ts';
import { ReserveService, reserveSources } from '../src/erp/reads/reserve.ts';
import { PpcBoardService, ppcSources } from '../src/erp/reads/ppc.ts';

const pg = pgFromEnv(processEnv);
if (!pg) { console.log('DATABASE_URL is not set in Backend/.env'); process.exit(1); }
const page = new URL('../../Replenish-App/public/index.html', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const paths = [...new Set([...SOURCES.map(s => s.path), 'pt_baseDone', 'pt_orderAlerts', ...CONSOLE_SOURCES.map(s => s.path),
  ...flowSources, ...finishedGoodsSources.map(s => s.path), ...qualityControlPaths, ...salesOrdersSources, ...reserveSources, ...ppcSources])];
const cache = new RegistersCache(pg, paths);
const deps = { cache, page: () => ({ path: page, sha: 'local' }), storage: {} };

const t0 = Date.now();
const failed = await cache.refresh();
const loadMs = Date.now() - t0;
const sizeMb = (JSON.stringify(cache.data).length / 1e6).toFixed(1);

const reads: [string, { query(r: unknown): Promise<any> }, object][] = [
  ['Order Console', new OrderLinesService(deps as any), {}],
  ['Production flow', new FlowReadService(deps as any), {}],
  ['Finished goods', new FinishedGoodsService(deps as any), {}],
  ['Quality control', new QualityControlService(deps as any), {}],
  ['Sales orders', new SalesOrdersService(deps as any), {}],
  ['Reserve', new ReserveService(deps as any), {}],
  ['PPC board', new PpcBoardService(deps as any), {}],
];
const out: object[] = [];
for (const [name, svc, q] of reads) {
  const once = async () => { const a = Date.now(); let r: any; try { r = await svc.query(q); } catch (e) { r = { ok: false, error: 'THREW: ' + (e as Error).message }; } return { r, ms: Date.now() - a }; };
  const first = await once(), second = await once();
  const r = second.r;
  out.push({ screen: name, ok: r.ok, rows: r.ok ? r.total : undefined, answerKB: r.ok ? Math.round(JSON.stringify(r).length / 1024) : undefined,
    firstMs: first.ms, thenMs: second.ms, error: r.ok ? undefined : String(r.error).slice(0, 200) });
}
console.log(JSON.stringify({ registers: { lists: paths.length, failed, loadSeconds: Math.round(loadMs / 100) / 10, sizeMB: sizeMb }, reads: out }, null, 1));
await pg.close();
