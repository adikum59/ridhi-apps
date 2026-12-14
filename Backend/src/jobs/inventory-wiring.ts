/* WIRING (14 Dec 2026): the three pieces that read the inventory tables, put into the backend process, each OFF by default.
 * standalone.ts calls wireInventoryPieces() once; everything that can be tested without a server is here.
 *
 *   job `repl-snap`    REPL_SNAP_JOB = off | dry | write   (anything else = off)   inputs: storeSnapshotInputs(store)
 *                      timer 'every 3 hours' (InvSync ended every scheduled inventory run, at 0,3,6 … 21 India time, with `repl`).
 *                      'write' puts the snapshot documents through the ONE document writer (lib/doc-sink.ts) with the
 *                      engine-inbox mirror for replshop / replshoprows that SbMirror.gs gave them; 'dry' gets no writer at all.
 *   job `order-audits` ORDER_AUDITS_JOB = off | dry | write (anything else = off)  sources: storeAuditSources(store)
 *                      NO timer: Apps Script only ever ran these checks by hand (OrderAudits.gs), so none is invented here.
 *                      Start it as a task by hand, or ask for a timer (a decision for Umesh).
 *   routes `imgsku`, `piclinks`  always registered (like the inventory-age routes) but REFUSED, before anything is read or
 *                      fetched, until `owner:catalog` is `backend` in backend.controls: "Not fetched: "catalog" belongs to
 *                      apps-script, not this backend." The same words the Amazon gateway uses.
 *
 * Nothing is built unless it is used: with every switch off no database client is made (coreDb is only asked for when a job is
 * on), no job is registered and no timer is added. A test server (TIMERS=off) registers no job at all, as the other jobs. */

import type { Route } from '../lib/router.ts';
import type { JobDef, Task } from '../lib/tasks.ts';
import type { TimerLike } from '../lib/local-queue.ts';
import type { DbLike } from '../lib/db.ts';
import type { Env } from '../lib/env.ts';
import type { InventoryStore } from '../lib/inventory-store.ts';
import type { DocSink } from '../lib/doc-sink.ts';
import { SupabaseDocSink, SupabaseDocSource } from '../lib/doc-sink.ts';
import { loadControls, type Dataset } from '../lib/controls.ts';
import { NotOwnerError } from '../lib/gateway.ts';
import { replFeedProvider } from '../erp/reads/repl-feed.ts';
import { makeReplSnapJob, replSnapMode, currentFromFeed, type ReplSnapMode } from './repl-snap-job.ts';
import { makeOrderAuditsJob, auditsMode, COLLECTION as AUDITS_COLLECTION, type AuditsMode } from './order-audits.ts';
import { storeSnapshotInputs, storeCatalogSource } from './inventory-inputs.ts';
import { storeAuditSources } from './inventory-caches.ts';
import { makeSkuImagesRoute, makePictureLinksRoute } from '../routes/sku-pictures.ts';

/** The collections the snapshot job may write (rules-biz/repl-snap.ts snapshotDocs): a typo cannot create a stray one. */
export const REPL_COLLECTIONS = ['repl', 'replrows', 'replslim', 'replslimrows', 'replshop', 'replshoprows'] as const;
/** SbMirror.gs: replshop / replshoprows also went to the engine's inbox, under this screen name. */
export const REPL_MIRROR = { match: /^replshop(rows)?\//, screen: 'pricing api double write' } as const;
/** The dataset whose owner switch decides when the two picture routes may answer. */
export const PICTURES_DATASET: Dataset = 'catalog';
export const REPL_TIMER_SCHEDULE = 'every 3 hours';

export interface InventoryWiringDeps {
  env: Env;
  /** true on a test server (TIMERS=off): nothing is registered, no timer is added */
  timersOff: boolean;
  /** only a client object; nothing is read until a job or a route uses it */
  store: InventoryStore;
  /** the `core` schema client for the document writer and reader; asked for ONLY when a job is on, then kept */
  coreDb: () => Pick<DbLike, 'rpc'>;
  jobs: Record<string, JobDef>;
  timerList: TimerLike[];
  log: (line: object) => void;
  /** Telegram (makeAlerter); used by order-audits in write mode only */
  alert?: (text: string) => Promise<unknown>;
  /** tests */
  now?: () => number;
}

export interface InventoryWiring {
  replSnap: ReplSnapMode;
  orderAudits: AuditsMode;
  /** names of the jobs that were registered */
  registered: string[];
  /** imgsku + piclinks, to add to apiRoutes */
  routes: Route[];
}

/** A writer for 'dry' runs: if a job ever asked it to write, that is a bug, so it refuses loudly. */
const noWrites: DocSink = { async put() { throw new Error('this job is in dry mode and must never write'); } };

/** Refuse a route, before it reads or fetches anything, unless the dataset's owner switch says `backend`.
 *  A switch that cannot be read counts as "apps-script" (loadControls fails closed). */
export function ownedBy(dataset: Dataset, route: Route): Route {
  return {
    ...route,
    async run(p, ctx) {
      const owner = (await loadControls(ctx.db)).owner(dataset);
      if (owner !== 'backend') throw new NotOwnerError(dataset, owner);
      return route.run(p, ctx);
    },
  };
}

/** imgsku and piclinks, refused until owner:catalog is backend. The catalogue rows come from the inventory tables. */
export function pictureRoutes(store: InventoryStore): Route[] {
  return [
    ownedBy(PICTURES_DATASET, makeSkuImagesRoute({ catalog: storeCatalogSource(store) })),
    ownedBy(PICTURES_DATASET, makePictureLinksRoute()),
  ];
}

export function wireInventoryPieces(d: InventoryWiringDeps): InventoryWiring {
  if (!d || !d.store || typeof d.coreDb !== 'function' || !d.jobs || !Array.isArray(d.timerList) || typeof d.env !== 'function') throw new Error('wireInventoryPieces needs env, store, coreDb, jobs and timerList.');
  const replSnap = replSnapMode(d.env('REPL_SNAP_JOB'));
  const orderAudits = auditsMode(d.env('ORDER_AUDITS_JOB'));
  const registered: string[] = [];
  const routes = pictureRoutes(d.store);

  if ((replSnap !== 'off' || orderAudits !== 'off') && !d.timersOff) {
    let core: Pick<DbLike, 'rpc'> | null = null;
    const coreDb = () => core ?? (core = d.coreDb());

    if (replSnap !== 'off') {
      d.jobs['repl-snap'] = makeReplSnapJob({
        mode: replSnap,
        inputs: storeSnapshotInputs(d.store, d.now ? { now: d.now } : {}),
        sink: replSnap === 'write' ? new SupabaseDocSink(coreDb(), { allowed: REPL_COLLECTIONS, mirror: REPL_MIRROR }) : undefined,
        // what ERP data holds now: the same reader the Replenishment screens use (a read only)
        current: currentFromFeed(replFeedProvider({ fsDoc: (coll, id) => coreDb().rpc('fs_get', { p_coll: coll, p_id: id }) })),
        now: d.now, log: d.log,
      });
      // no brand = both, one after the other; the job itself refuses an overlapping run
      d.timerList.push({ name: 'replsnap', schedule: REPL_TIMER_SCHEDULE, tasks: (): Task[] => [{ job: 'repl-snap' }] });
      registered.push('repl-snap');
    }

    if (orderAudits !== 'off') {
      const sources = storeAuditSources(d.store, d.now ? { now: d.now } : {});
      d.jobs['order-audits'] = makeOrderAuditsJob({
        mode: orderAudits, orders: sources.orders, caches: sources.caches,
        sink: orderAudits === 'write' ? new SupabaseDocSink(coreDb(), { allowed: [AUDITS_COLLECTION] }) : noWrites,
        stored: new SupabaseDocSource(coreDb()),
        alert: orderAudits === 'write' ? d.alert : undefined,
        log: d.log,
      });
      registered.push('order-audits');
    }
    d.log({ msg: 'Inventory pieces on', replSnap, orderAudits, registered });
  } else if (replSnap !== 'off' || orderAudits !== 'off') {
    d.log({ msg: 'TIMERS=off: repl-snap and order-audits are not registered on this server', replSnap, orderAudits });
  }
  return { replSnap, orderAudits, registered, routes };
}
