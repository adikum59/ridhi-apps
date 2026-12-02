/* R-one's backend as ONE ordinary Node process: on this PC for testing, or on a plain server (DigitalOcean).
 * Same routes, jobs and rules as the Google version (index.ts); only the wiring differs:
 *
 *   web server   lib/http-server.ts  (Google: onRequest)
 *   timers       setInterval          (Google: Cloud Scheduler)
 *   queue        lib/local-queue.ts   (Google: Cloud Tasks)
 *   sign-in      lib/firebase-token.ts (Google: firebase-admin)
 *
 * Settings come from the environment, the same names as everywhere else (lib/env.ts). On this PC they sit in
 * Backend/.env, which git never takes (see .env.example). Start:  npm run local   (or: node --env-file=.env src/standalone.ts)
 *
 * Safe by default: listens on this computer only (HOST 127.0.0.1), and every Amazon dataset stays owned by Apps
 * Script until a switch in backend.controls says otherwise, so nothing is fetched from Amazon. */

import { processEnv, SUPABASE_URL } from './lib/env.ts';
import { Db } from './lib/db.ts';
import { pgFromEnv } from './lib/pg.ts';
import { AmazonGateway } from './lib/gateway.ts';
import { DbLimiter } from './lib/limiter.ts';
import { loadControls } from './lib/controls.ts';
import { runTask, type Task } from './lib/tasks.ts';
import { PgQueue } from './lib/pg-queue.ts';
import { LocalQueue, startTimers } from './lib/local-queue.ts';
import { startServer } from './lib/http-server.ts';
import { verifyFirebaseIdToken } from './lib/firebase-token.ts';
import { ROUTES } from './routes/index.ts';
import { rulesFromDb } from './erp/door.ts';
import { SAVE_ROUTES } from './saves/index.ts';
import { JOBS } from './jobs/index.ts';
import { TIMERS } from './jobs/timers.ts';
import { makeOrderAlertsJob, alertsMode as alertsModeOf } from './jobs/order-alerts-job.ts';
import { livePageSource, livePageHttpSource } from './erp/deployed-page.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RegistersCache } from './erp/registers-cache.ts';
import { SOURCES, CONSOLE_SOURCES } from './erp/order-alerts.ts';
import { OrderLinesService } from './erp/order-lines.ts';

const env = processEnv;
const log = (line: object) => console.log(JSON.stringify({ at: new Date().toISOString(), ...line }));

if (!env('SUPABASE_SERVICE_KEY')) {
  console.error('SUPABASE_SERVICE_KEY is not set. Put it in Backend/.env (copy .env.example) and start again.');
  process.exit(1);
}

const db = new Db(SUPABASE_URL, env('SUPABASE_SERVICE_KEY'), 'backend');
const pgdb = pgFromEnv(env);   // direct database link for all-or-nothing saves (DATABASE_URL in .env)
let dbCheck: object = { ok: false, error: 'DATABASE_URL is not set' };
const checkDb = async () => { if (pgdb) dbCheck = await pgdb.ping(); };
await checkDb();
setInterval(checkDb, 60_000).unref();
const gateway = async () => new AmazonGateway({ env, limiter: new DbLimiter(db), controls: await loadControls(db) });
const projectId = env('FIREBASE_PROJECT_ID') || 'price-research-48ff3';
const startedAt = new Date().toISOString();

/* ORDER ALERT LIST (jobs/order-alerts-job.ts): scheduled only when ALERTS_JOB is 'dry' or 'write' and the database link is
 * there. Off by default. 'write' changes live ERP data: never set it without Umesh's yes. */
const alertsMode = alertsModeOf(env('ALERTS_JOB'));
const linesOn = env('ORDER_LINES') === 'on';
const jobs = { ...JOBS };
const timerList = [...TIMERS];
const fsPath = (rel: string) => new URL(rel, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
// ONE copy of the registers and ONE live-page source, shared by the alert job and the Order Console read
const erpCache = pgdb && (alertsMode !== 'off' || linesOn)
  ? new RegistersCache(pgdb, [...SOURCES.map(s => s.path), 'pt_baseDone', 'pt_orderAlerts',
    ...(linesOn ? CONSOLE_SOURCES.map(s => s.path) : [])]) : null;
const pageWarn = (e: unknown) => log({ warn: 'could not read the live ERP release; using the last one', error: String((e as Error)?.message || e).slice(0, 200) });
// the live page: ERP_PAGE (a fixed file, tests) > this repository's git (a PC with the repo) > GitHub over HTTPS (the Droplet)
const repoRoot = fsPath('../..');
const erpPage = env('ERP_PAGE') ? env('ERP_PAGE')
  : !erpCache ? ''
  : existsSync(join(repoRoot, '.git')) ? livePageSource(repoRoot, fsPath('../.erp-pages'), { onError: pageWarn })
  : livePageHttpSource(join(tmpdir(), 'rone-erp-pages'), { onError: pageWarn });
if (typeof erpPage === 'function' && 'ready' in erpPage) {
  await erpPage.ready;
  try { const p = erpPage(); log({ msg: 'live ERP page read', sha: p.sha.slice(0, 12) }); } catch (e) { pageWarn(e); }
}
const erpPageFn = () => (typeof erpPage === 'string' ? { path: erpPage, sha: '' } : erpPage());
const erpStorage: Record<string, string> = env('ALERTS_LINE_HOLD') === '1' ? { lineHold: '1' } : {};
/* ORDER CONSOLE READ (erp/order-lines.ts): POST /erp/read/order-lines answers only when ORDER_LINES=on. Read only. */
const orderLines = erpCache && linesOn ? new OrderLinesService({ cache: erpCache, page: erpPageFn, storage: erpStorage }) : undefined;
if (alertsMode !== 'off' && pgdb && erpCache) {
  jobs['order-alerts'] = makeOrderAlertsJob({
    pg: pgdb, mode: alertsMode, log, cache: erpCache,
    // the page code the staff run: the commit tagged live-site (ERP_PAGE = a fixed file instead, for tests)
    pagePath: erpPageFn,
    storage: erpStorage,
  });
  timerList.push({ name: 'orderalerts', schedule: 'every 5 minutes', tasks: () => [{ job: 'order-alerts' }] });
}
const runOne = (t: Task) => runTask(t, { jobs, env, db, gateway });
const qOpts = { concurrency: Number(env('QUEUE_CONCURRENCY')) || 2, log };
const runAtStart = env('RUN_AT_START') !== 'no';

// QUEUE=durable keeps tasks and timers in the database (schema pgboss), so a restart loses nothing.
// Anything else: the in-memory queue, as before.
let timers: string[];
let queueStats: () => object;
const dbUrl = env('DATABASE_URL') || env('SUPABASE_DB_URL');
if (env('QUEUE') === 'durable' && dbUrl) {
  const pq = new PgQueue(dbUrl, runOne, qOpts);
  await pq.start();
  timers = await pq.startTimers(timerList, { runAtStart, log });
  let last: object = { durable: true };
  const refresh = async () => { last = await pq.stats(); };
  await refresh();
  setInterval(refresh, 15_000).unref();
  queueStats = () => last;
  const bye = async () => { await pq.stop().catch(() => {}); process.exit(0); };
  process.once('SIGINT', bye);
  process.once('SIGTERM', bye);
} else {
  const lq = new LocalQueue(runOne, qOpts);
  timers = startTimers(timerList, t => lq.enqueue(t), { runAtStart, log });
  queueStats = () => ({ durable: false, ...lq.stats() });
}

const port = Number(env('PORT')) || 8080;
const host = env('HOST') || '127.0.0.1';
await startServer({
  env, db, gateway, log,
  verifyIdToken: t => verifyFirebaseIdToken(t, projectId),
  erpRules: rulesFromDb(new Db(SUPABASE_URL, env('SUPABASE_SERVICE_KEY'), 'core')),
  apiRoutes: ROUTES,
  saveRoutes: SAVE_ROUTES,
  orderLines,
  // all-or-nothing actions (due receive) run as the signed-in person over the direct link; off without DATABASE_URL
  erpTx: pgdb ? (work, email) => pgdb.tx(work, email) : undefined,
  health: () => ({ startedAt, timers, queue: queueStats(), database: dbCheck }),
}, port, host);

log({ msg: `R-one backend running on http://${host}:${port}`, timers, check: `http://${host}:${port}/health` });
