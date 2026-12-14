/* MIS, the feeds run (every hour) — FBA stock, traffic, returns, account health, aged and stranded stock, inbound
 * shipments, sales rank, fees and refunds, and the Shopify extras → sellora.mis_snapshot.
 *
 * This was Sellora-Backend's selloraMisTick. The work is unchanged (src/mis/feeds.ts, runMis).
 *
 * KEEP IT HOURLY. Most of its steps are paced inside feeds.ts by due() — hourly, or every 6 or 24 hours — but that
 * pacing only gets a chance to fire when this job is run at least as often as the fastest step. Running it less often
 * would quietly slow stock, traffic and the Shopify extras to match, without anything saying so.
 *
 * Its own job, not a step of the live run, so a slow Amazon report never delays live sales.
 * Off unless MIS_FEEDS is "on". */

import type { JobDef } from '../lib/tasks.ts';
import { Db } from '../mis/supabase.ts';
import { SUPABASE_URL } from '../lib/env.ts';
import { runMis } from '../mis/feeds.ts';
import { summarise, SKIPPED } from './mis-run.ts';

export const misFeeds: JobDef = {
  name: 'mis-feeds',
  async run(_task, ctx) {
    if (ctx.env('MIS_FEEDS') !== 'on') return SKIPPED('MIS_FEEDS');
    const key = ctx.env('SUPABASE_SERVICE_KEY');
    if (!key) throw new Error('SUPABASE_SERVICE_KEY is not set: the MIS feeds run cannot write.');
    const db = new Db(ctx.env('SUPABASE_URL') || SUPABASE_URL, key);
    return summarise('MIS feeds run', await runMis(db, ctx.env, ctx.now()));
  },
};
