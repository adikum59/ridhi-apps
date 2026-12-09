/* MIS, the fast sales tick (every 5 minutes) — today's Amazon orders and today's Shopify orders only.
 *
 * Added 9 Dec 2026 (Umesh): at 30 minutes the sales figures on the dashboard looked out of date. This runs the two
 * cheap steps often; Ads, the Shopify breakdown and Meta stay on mis-live's 30-minute tick, because they are the
 * expensive ones AND Amazon's own Ads figures lag hours behind anyway (src/mis/live.ts, runSalesTick).
 *
 * Off unless MIS_SALES is "on". Turning it off loses nothing: mis-live still does both steps every 30 minutes.
 *
 * A note on TACoS and ACoS: with this on, sales are ~5 minutes old while ad spend is up to 30 minutes old, so those
 * percentages move about more than they used to. The figures are not wrong — the two halves are just different ages. */

import type { JobDef } from '../lib/tasks.ts';
import { Db } from '../mis/supabase.ts';
import { SUPABASE_URL } from '../lib/env.ts';
import { runSalesTick } from '../mis/live.ts';
import { summarise, SKIPPED } from './mis-run.ts';

export const misSales: JobDef = {
  name: 'mis-sales',
  async run(_task, ctx) {
    if (ctx.env('MIS_SALES') !== 'on') return SKIPPED('MIS_SALES');
    const key = ctx.env('SUPABASE_SERVICE_KEY');
    if (!key) throw new Error('SUPABASE_SERVICE_KEY is not set: the MIS sales run cannot write.');
    const db = new Db(ctx.env('SUPABASE_URL') || SUPABASE_URL, key);
    return summarise('MIS sales run', await runSalesTick(db, ctx.env, ctx.now()));
  },
};
