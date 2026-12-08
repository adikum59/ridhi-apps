/* Every job roneGet can run, by name. Add one line per job as it moves from Apps Script; ROUTES.md tracks the rest.
 * The key is the name a task uses, and must equal the job's own name (a test checks this). */

import type { JobDef } from '../lib/tasks.ts';
import { heartbeat } from './heartbeat.ts';
import { misLive } from './mis-live.ts';
import { misFeeds } from './mis-feeds.ts';

export const JOBS: Record<string, JobDef> = {
  heartbeat,
  // MIS (src/mis): Sellora's two ticks, moved off Firebase. Both do nothing unless MIS_LIVE / MIS_FEEDS are "on".
  'mis-live': misLive,
  'mis-feeds': misFeeds,
};
