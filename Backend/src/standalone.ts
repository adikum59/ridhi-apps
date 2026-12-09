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

/* INDIA TIME (3 Dec): the ERP page's own code, run here for the screen reads, counts days from "YYYY-MM-DDT00:00:00" read as
 * local time, as a browser in India does. On a server in UTC that midnight is 5½ h off and a few lots' "days late / stuck"
 * came out one apart (PPC compare: 2 of 1,368). Node takes a TZ set before the first date is worked out. */
process.env.TZ = process.env.TZ || 'Asia/Kolkata';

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
import { verifyFirebaseIdToken, parseAllowDomains } from './lib/firebase-token.ts';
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
import { FlowReadService, flowSources } from './erp/reads/flow.ts';
import { PpcBoardService, ppcSources } from './erp/reads/ppc.ts';
import { FinishedGoodsService, finishedGoodsSources } from './erp/reads/finished-goods.ts';
import { QualityControlService, qualityControlPaths } from './erp/reads/quality-control.ts';
import { SalesOrdersService, salesOrdersSources } from './erp/reads/sales-orders.ts';
import { ReserveService, reserveSources } from './erp/reads/reserve.ts';
import { makeAlerter, isHealthy } from './lib/alerts.ts';

const env = processEnv;
const log = (line: object) => console.log(JSON.stringify({ at: new Date().toISOString(), ...line }));

if (!env('SUPABASE_SERVICE_KEY')) {
  console.error('SUPABASE_SERVICE_KEY is not set. Put it in Backend/.env (copy .env.example) and start again.');
  process.exit(1);
}

const db = new Db(SUPABASE_URL, env('SUPABASE_SERVICE_KEY'), 'backend');
const unverifiedSeen = new Map<string, number>();   // sign-ins with an unverified email, last reported (EMAIL_VERIFIED)
const pgdb = pgFromEnv(env);   // direct database link for all-or-nothing saves (DATABASE_URL in .env)
// optional TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID: alerts go to Telegram; without them they are only logged
const sendAlert = makeAlerter({ env, log });
// public health shows only ok + ms; the error text goes to the log
let dbCheck: { ok: boolean; ms?: number } = { ok: false };
let dbLastOkAt: number | null = null;
let dbWasOk: boolean | null = null;
const checkDb = async () => {
  if (!pgdb) return;
  let r: { ok: boolean; ms: number; error?: string };
  try { r = await pgdb.ping(); } catch (e) { r = { ok: false, ms: 0, error: String((e as Error)?.message || e) }; }
  dbCheck = { ok: r.ok, ms: r.ms };
  if (r.ok) dbLastOkAt = Date.now();
  else log({ warn: 'database ping failed', error: String(r.error || '').slice(0, 200) });
  if (dbWasOk === true && !r.ok) void sendAlert('R-one backend: database link is failing');
  if (dbWasOk === false && r.ok) void sendAlert('R-one backend: database link recovered');
  dbWasOk = r.ok;
};
await checkDb();
setInterval(checkDb, 60_000).unref();
const gateway = async () => new AmazonGateway({ env, limiter: new DbLimiter(db), controls: await loadControls(db) });
const projectId = env('FIREBASE_PROJECT_ID') || 'price-research-48ff3';
const startedAt = new Date().toISOString();

/* ORDER ALERT LIST (jobs/order-alerts-job.ts): scheduled only when ALERTS_JOB is 'dry' or 'write' and the database link is
 * there. Off by default. 'write' changes live ERP data: never set it without Umesh's yes. */
/* THE TEST SERVER (3 Dec): TIMERS=off = no timed jobs at all, no order-alert job, and never the durable queue (its
 * schema is shared with the live server). Only ONE server may run the timers — the live one; a second copy (the test
 * server on `dev`) answers requests and nothing else. */
const timersOff = env('TIMERS') === 'off';
const alertsMode = timersOff ? 'off' : alertsModeOf(env('ALERTS_JOB'));
const linesOn = env('ORDER_LINES') === 'on';
/* FAST SCREEN READS (3 Dec, erp/reads/*): each screen answers only when its own switch is 'on'; all off by default.
 * Each adds the registers it needs to the ONE shared cache. */
const READS = {
  flow:              { on: env('READ_FLOW') === 'on',              paths: flowSources },
  'finished-goods':  { on: env('READ_FINISHED_GOODS') === 'on',    paths: finishedGoodsSources.map(s => s.path) },
  'quality-control': { on: env('READ_QUALITY_CONTROL') === 'on',   paths: qualityControlPaths },
  'sales-orders':    { on: env('READ_SALES_ORDERS') === 'on',      paths: salesOrdersSources },
  reserve:           { on: env('READ_RESERVE') === 'on',           paths: reserveSources },
  ppc:               { on: env('READ_PPC') === 'on',               paths: ppcSources },   // the PPC board (ppc-one.js)
};
const anyRead = Object.values(READS).some(r => r.on);
const jobs = { ...JOBS };
const timerList = timersOff ? [] : [...TIMERS];
const fsPath = (rel: string) => new URL(rel, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
// ONE copy of the registers and ONE live-page source, shared by the alert job and the Order Console read
const erpCache = pgdb && (alertsMode !== 'off' || linesOn || anyRead)
  ? new RegistersCache(pgdb, [...new Set([...SOURCES.map(s => s.path), 'pt_baseDone', 'pt_orderAlerts',
    ...(linesOn ? CONSOLE_SOURCES.map(s => s.path) : []),
    ...Object.values(READS).flatMap(r => (r.on ? r.paths : []))])]) : null;
const pageWarn = (e: unknown) => log({ warn: 'could not read the live ERP release; using the last one', error: String((e as Error)?.message || e).slice(0, 200) });
// the live page: ERP_PAGE (a fixed file, tests) > this repository's git (a PC with the repo) > GitHub over HTTPS (the Droplet: no git there)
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
const readDeps = erpCache ? { cache: erpCache, page: erpPageFn, storage: erpStorage } : null;
const screenReads: Record<string, { query(raw: unknown): Promise<{ ok: boolean; [k: string]: unknown }> }> = {};
if (readDeps) {
  if (READS.flow.on) screenReads.flow = new FlowReadService(readDeps);
  if (READS['finished-goods'].on) screenReads['finished-goods'] = new FinishedGoodsService(readDeps);
  if (READS['quality-control'].on) screenReads['quality-control'] = new QualityControlService(readDeps);
  if (READS['sales-orders'].on) screenReads['sales-orders'] = new SalesOrdersService(readDeps);
  if (READS.reserve.on) screenReads.reserve = new ReserveService(readDeps);
  if (READS.ppc.on) screenReads.ppc = new PpcBoardService(readDeps);
}
if (alertsMode !== 'off' && pgdb && erpCache) {
  jobs['order-alerts'] = makeOrderAlertsJob({
    pg: pgdb, mode: alertsMode, log, cache: erpCache,
    // the page code the staff run: the commit tagged live-site (ERP_PAGE = a fixed file instead, for tests)
    pagePath: erpPageFn,
    storage: erpStorage,
  });
  timerList.push({ name: 'orderalerts', schedule: 'every 5 minutes', tasks: () => [{ job: 'order-alerts' }] });
}
/* MIS (src/mis, jobs/mis-live.ts and jobs/mis-feeds.ts): Sellora's two ticks, moved off Firebase into this backend.
 * Each is scheduled only when its own switch is "on", and never on the test server (TIMERS=off) — only ONE copy may
 * run them, or Amazon is asked for everything twice. The jobs check the same switch themselves, so a task queued by
 * hand while the switch is off does nothing either.
 *
 * Both schedules must stay in the "every N minutes" form: the durable queue turns that into cron, and the in-memory
 * queue only understands that form (local-queue.ts, everyMs) and would skip a plain cron string. They coincide on the
 * hour, which is safe: every step catches its own errors, and the feeds run paces itself inside (feeds.ts, due()). */
if (!timersOff && env('MIS_LIVE') === 'on') {
  timerList.push({ name: 'mislive', schedule: 'every 30 minutes', tasks: () => [{ job: 'mis-live' }] });
}
if (!timersOff && env('MIS_FEEDS') === 'on') {
  timerList.push({ name: 'misfeeds', schedule: 'every 60 minutes', tasks: () => [{ job: 'mis-feeds' }] });
}
// The fast sales tick (jobs/mis-sales.ts): the two cheap steps only, so the dashboard's sales are minutes old
// instead of up to half an hour. It has NO switch of its own to turn on — it follows MIS_LIVE, so that blanking
// MIS_LIVE (the rollback for the whole MIS move) stops this too instead of leaving it calling Amazon beside the
// Firebase functions. MIS_SALES=off stops only this one; nothing is lost, mis-live still does both steps.
if (!timersOff && env('MIS_LIVE') === 'on' && env('MIS_SALES') !== 'off') {
  timerList.push({ name: 'missales', schedule: 'every 5 minutes', tasks: () => [{ job: 'mis-sales' }] });
}
const runOne = (t: Task) => runTask(t, { jobs, env, db, gateway });
const qOpts = { concurrency: Number(env('QUEUE_CONCURRENCY')) || 2, log };
const runAtStart = env('RUN_AT_START') !== 'no';

// QUEUE=durable keeps tasks and timers in the database (schema pgboss), so a restart loses nothing.
// Anything else: the in-memory queue, as before.
let timers: string[];
let queueStats: () => object;
const dbUrl = env('DATABASE_URL') || env('SUPABASE_DB_URL');
if (timersOff) log({ msg: 'TIMERS=off: no timed jobs on this server (a test server)' });
if (env('QUEUE') === 'durable' && dbUrl && !timersOff) {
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

// alert when the queue's failed count goes up (checked every 30 s; counts start at this process's start)
let lastFailed = 0;
setInterval(() => {
  try {
    const failed = Number((queueStats() as { failed?: unknown }).failed) || 0;
    if (failed > lastFailed) void sendAlert(`R-one backend: job queue failed count rose to ${failed}`);
    lastFailed = Math.max(lastFailed, failed);
  } catch { /* never let the watcher stop the server */ }
}, 30_000).unref();

const port = Number(env('PORT')) || 8080;
const host = env('HOST') || '127.0.0.1';
await startServer({
  env, db, gateway, log,
  // EMAIL_VERIFIED=refuse turns away emails Firebase has not verified; until then they are logged (once an hour each)
  verifyIdToken: t => verifyFirebaseIdToken(t, projectId, {
    unverified: env('EMAIL_VERIFIED') === 'refuse' ? 'refuse' : 'log',
    // EMAIL_VERIFIED_ALLOW = comma list of domains (e.g. thefabricrush.com,vendors-tfr.app: PIN-login made-up addresses) let through, unlogged
    allowDomains: parseAllowDomains(env('EMAIL_VERIFIED_ALLOW')),
    onUnverified: (e, i) => { const k = e.toLowerCase(), n = Date.now(); if ((unverifiedSeen.get(k) || 0) < n - 3_600_000) { unverifiedSeen.set(k, n); log({ signIn: 'email not verified', who: e, mode: i.mode, wouldRefuse: i.wouldRefuse }); } },
  }),
  erpRules: rulesFromDb(new Db(SUPABASE_URL, env('SUPABASE_SERVICE_KEY'), 'core')),
  apiRoutes: ROUTES,
  saveRoutes: SAVE_ROUTES,
  orderLines,
  screenReads,
  // all-or-nothing actions (due receive) run as the signed-in person over the direct link; off without DATABASE_URL
  erpTx: pgdb ? (work, email) => pgdb.tx(work, email) : undefined,
  health: () => {
    const queue = queueStats();
    const ok = isHealthy({ dbConfigured: !!pgdb, lastOk: dbCheck.ok, lastOkAt: dbLastOkAt, now: Date.now() });
    return { ok, startedAt, timers, queue, database: pgdb ? dbCheck : { ok: false, configured: false } };
  },
}, port, host);

log({ msg: `R-one backend running on http://${host}:${port}`, timers, check: `http://${host}:${port}/health` });
