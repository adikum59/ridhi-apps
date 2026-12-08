/* MIS, the live run (every 30 minutes) — Amazon sales + ads, Shopify, Meta → Supabase schema "sellora".
 *
 * This was Sellora-Backend's selloraLiveTick, a Firebase function of its own. The work is unchanged (src/mis/live.ts,
 * runTick); only the wiring is this backend's: a timer puts one task on the queue, the queue runs it, and runJob
 * leaves one row in backend.job_runs. Each STEP inside still leaves its own row in sellora.fetch_runs, so "which
 * source failed" is answered there, as before.
 *
 * Off unless MIS_LIVE is "on". While the Firebase function is still the live one, two copies would fetch from Amazon
 * twice and fight over the same rows — so this stays off until those functions are deleted (README, Switching on). */

import type { JobDef } from '../lib/tasks.ts';
import { Db } from '../mis/supabase.ts';
import { SUPABASE_URL } from '../lib/env.ts';
import { runTick } from '../mis/live.ts';
import { summarise, SKIPPED } from './mis-run.ts';

export const misLive: JobDef = {
  name: 'mis-live',
  async run(_task, ctx) {
    if (ctx.env('MIS_LIVE') !== 'on') return SKIPPED('MIS_LIVE');
    const key = ctx.env('SUPABASE_SERVICE_KEY');
    if (!key) throw new Error('SUPABASE_SERVICE_KEY is not set: the MIS live run cannot write.');
    const db = new Db(ctx.env('SUPABASE_URL') || SUPABASE_URL, key);
    return summarise('MIS live run', await runTick(db, ctx.env, ctx.now()));
  },
};
