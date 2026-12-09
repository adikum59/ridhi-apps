/* Every job roneGet can run, by name. Add one line per job as it moves from Apps Script; ROUTES.md tracks the rest.
 * The key is the name a task uses, and must equal the job's own name (a test checks this). */

import type { JobDef } from '../lib/tasks.ts';
import { heartbeat } from './heartbeat.ts';
import { misLive } from './mis-live.ts';
import { misFeeds } from './mis-feeds.ts';
import { misSales } from './mis-sales.ts';

export const JOBS: Record<string, JobDef> = {
  heartbeat,
  // MIS (src/mis): Sellora's two ticks, moved off Firebase, plus the fast sales tick. Each does nothing
  // unless its own switch (MIS_LIVE / MIS_FEEDS / MIS_SALES) is "on".
  'mis-live': misLive,
  'mis-feeds': misFeeds,
  'mis-sales': misSales,
};
