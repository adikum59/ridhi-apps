/* Sellora's backend on Firebase (project price-research-48ff3, codebase "sellora-live").
 *
 *   selloraLiveTick   every 30 minutes (4 Dec, Firebase bill cost cut — was 10): Amazon sales + ads, Shopify, Meta →
 *                     Supabase schema "sellora" (see tick.ts). Runs in us-central1, beside Amazon's US servers.
 *                     One at a time (maxInstances 1).
 *
 * To run it by hand (a test): Google Cloud console → Cloud Scheduler → firebase-schedule-selloraLiveTick-… → Force run.
 * What each run did: sellora.fetch_runs in Supabase, and the function's logs in the Firebase console. */

import { onSchedule } from 'firebase-functions/v2/scheduler';
import { defineSecret } from 'firebase-functions/params';
import * as logger from 'firebase-functions/logger';
import { SECRET_NAMES, SUPABASE_URL, processEnv } from './config.ts';
import { Db } from './supabase.ts';
import { runTick } from './tick.ts';
import { runMis } from './mis.ts';

const secrets = SECRET_NAMES.map(n => defineSecret(n));

export const selloraLiveTick = onSchedule(
  {
    schedule: 'every 30 minutes',
    timeZone: 'America/Los_Angeles',
    region: 'us-central1',
    memory: '512MiB',
    timeoutSeconds: 300,
    maxInstances: 1,
    retryCount: 0,
    secrets,
  },
  async () => {
    // The same Supabase key the rone-capture functions use (Ravi, 21 Nov: one key, not two copies).
    const key = processEnv('SUPABASE_SERVICE_KEY');
    if (!key) throw new Error('SUPABASE_SERVICE_KEY is not set');
    const db = new Db(process.env.SUPABASE_URL || SUPABASE_URL, key);
    const out = await runTick(db, processEnv);
    const bad = out.filter(r => !r.ok);
    logger.info('sellora live tick', { steps: out.length, failed: bad.length, results: out.map(r => ({ job: r.job, brand: r.brand, ok: r.ok, rows: r.rows, ms: r.ms, error: r.error })) });
    if (bad.length) logger.warn('sellora live tick: some steps failed', bad.map(r => `${r.job}${r.brand ? ':' + r.brand : ''} — ${r.error}`));
  },
);

/*   selloraMisTick    every hour: stock, traffic, returns, account health, inbound, sales rank, fees, Shopify customers
 *                     → sellora.mis_snapshot (see mis.ts). Its own function, so a slow Amazon report never delays the live
 *                     tick. Each step keeps its own pace (most hourly, some every 6 or 24 hours) — NOT safe to slow this
 *                     wrapper down (4 Dec): mis_inventory/mis_reports/mis_shopify are paced hourly INSIDE mis.ts via
 *                     due(), but that only fires if this function itself gets invoked at least that often. Slowing the
 *                     schedule here would silently slow those three to match, not just the genuinely-6h/daily steps. */
export const selloraMisTick = onSchedule(
  {
    schedule: 'every 60 minutes',
    timeZone: 'America/Los_Angeles',
    region: 'us-central1',
    memory: '512MiB',
    timeoutSeconds: 540,
    maxInstances: 1,
    retryCount: 0,
    secrets,
  },
  async () => {
    const key = processEnv('SUPABASE_SERVICE_KEY');
    if (!key) throw new Error('SUPABASE_SERVICE_KEY is not set');
    const db = new Db(process.env.SUPABASE_URL || SUPABASE_URL, key);
    const out = await runMis(db, processEnv);
    const bad = out.filter(r => !r.ok);
    logger.info('sellora mis tick', { steps: out.length, failed: bad.length, results: out.map(r => ({ job: r.job, brand: r.brand, ok: r.ok, rows: r.rows, ms: r.ms, error: r.error })) });
    if (bad.length) logger.warn('sellora mis tick: some steps failed', bad.map(r => `${r.job}:${r.brand} — ${r.error}`));
  },
);
