/**
 * BUILT-IN DEFAULT FOR THE READ-ONLY JOB SWITCHES.
 *
 * Each of these jobs has a switch (off | dry | write). Until now an empty switch meant "off", so nothing ran until the
 * server's .env was edited. Umesh, 14 Dec: set the first stage in the code instead. An EMPTY switch now means 'dry'.
 *
 * 'dry' is the safe stage: it reads (Amazon only through the gateway, which still enforces ownership, pause and the speed
 * limit; Shopify read-only), compares with what the database holds, reports, and writes NOTHING. 'write' is a default
 * ONLY for the names in WRITE_BY_DEFAULT below, each added on Umesh's yes by name; every other job stays at dry.
 *
 * - A switch that is set wins, whatever it says: INV_ORDERS_JOB=off stops that job, =write turns writing on.
 * - JOBS_DEFAULT=off turns this whole default off (everything empty = off again), without a code change.
 * - JOBS_WRITE_DEFAULT=off turns only the write defaults back to dry (the dry defaults stay).
 * - Test servers (TIMERS=off) still run no timers, so nothing starts there by itself.
 */
import type { Env } from './env.ts';

/** The job switches whose empty value means 'dry'. Nothing else is touched. */
export const DRY_BY_DEFAULT: readonly string[] = [
  'ORDER_AUDITS_JOB',
  'SHOPIFY_CACHE_JOB', 'SHOPIFY_SKU_JOB',
];

/**
 * The job switches whose empty value means 'write'. Each one is here only because Umesh said yes to it by name, after its
 * dry run came back clean (catalog 14 Dec: SP 2,563 same / 0 changed; 15 Dec, "do all that": orders, shipments, stock,
 * repl-snap). Add a name only on his yes. Pull one back without a code change by setting it (INV_ORDERS_JOB=dry or off), or all of them at
 * once with JOBS_WRITE_DEFAULT=off (they then read as 'dry', not 'write').
 * Order matters inside one cycle: orders and shipments write first, stock reads the stored orders, repl-snap reads the stored stock.
 */
export const WRITE_BY_DEFAULT: readonly string[] = [
  'INV_CATALOG_JOB', 'INV_ORDERS_JOB', 'INV_SHIPMENTS_JOB', 'INV_STOCK_JOB', 'REPL_SNAP_JOB',
];

const OFF = /^(off|0|false|no)$/i;

/**
 * Wraps an env reader so an empty switch reads as its built-in default: 'dry' for DRY_BY_DEFAULT, 'write' for
 * WRITE_BY_DEFAULT. Every other name passes straight through.
 */
export function withJobDefaults(
  base: Env, names: readonly string[] = DRY_BY_DEFAULT, writeNames: readonly string[] = WRITE_BY_DEFAULT,
): Env {
  const dry = new Set(names);
  const write = new Set(writeNames);
  return (n: string) => {
    const v = base(n);
    if (v !== '') return v;
    const isWrite = write.has(n);
    if (!isWrite && !dry.has(n)) return v;
    if (OFF.test(String(base('JOBS_DEFAULT') || '').trim())) return v;
    if (isWrite) return OFF.test(String(base('JOBS_WRITE_DEFAULT') || '').trim()) ? 'dry' : 'write';
    return 'dry';
  };
}
