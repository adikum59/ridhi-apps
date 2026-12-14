/**
 * BUILT-IN DEFAULT FOR THE READ-ONLY JOB SWITCHES.
 *
 * Each of these jobs has a switch (off | dry | write). Until now an empty switch meant "off", so nothing ran until the
 * server's .env was edited. Umesh, 14 Dec: set the first stage in the code instead. An EMPTY switch now means 'dry'.
 *
 * 'dry' is the safe stage: it reads (Amazon only through the gateway, which still enforces ownership, pause and the speed
 * limit; Shopify read-only), compares with what the database holds, reports, and writes NOTHING. 'write' is never a default:
 * it only ever comes from an explicit switch value that Umesh has said yes to.
 *
 * - A switch that is set wins, whatever it says: INV_ORDERS_JOB=off stops that job, =write turns writing on.
 * - JOBS_DEFAULT=off turns this whole default off (everything empty = off again), without a code change.
 * - Test servers (TIMERS=off) still run no timers, so nothing starts there by itself.
 */
import type { Env } from './env.ts';

/** The job switches whose empty value means 'dry'. Nothing else is touched. */
export const DRY_BY_DEFAULT: readonly string[] = [
  'INV_ORDERS_JOB', 'INV_SHIPMENTS_JOB', 'INV_CATALOG_JOB', 'INV_STOCK_JOB',
  'REPL_SNAP_JOB', 'ORDER_AUDITS_JOB',
  'SHOPIFY_CACHE_JOB', 'SHOPIFY_SKU_JOB',
];

/** Wraps an env reader so an empty switch in DRY_BY_DEFAULT reads as 'dry'. Every other name passes straight through. */
export function withJobDefaults(base: Env, names: readonly string[] = DRY_BY_DEFAULT): Env {
  const set = new Set(names);
  return (n: string) => {
    const v = base(n);
    if (v !== '' || !set.has(n)) return v;
    return /^(off|0|false|no)$/i.test(String(base('JOBS_DEFAULT') || '').trim()) ? v : 'dry';
  };
}
