/* Sellora's backend as a plain Node process (a server such as the DigitalOcean droplet), no Google packages.
 * Runs the SAME runTick / runMis as the Firebase functions in index.ts; only the wiring differs:
 *   schedule   setTimeout loop      (Firebase: Cloud Scheduler)
 *   secrets    environment          (Firebase: Secret Manager)
 *
 *   live tick  every 30 minutes (LIVE_MINUTES), mis tick every 60 minutes (MIS_MINUTES; keep it hourly — mis.ts paces
 *              its hourly steps inside, which only fires if this loop calls it at least that often).
 *   One run at a time per tick (a run that is still going skips the next beat, like maxInstances 1).
 *
 * SELLORA_TICKS=off  → starts, logs, and does nothing (use this while the Firebase functions are still the live ones:
 *                      two copies would fetch from Amazon twice).
 * SELLORA_TICKS=once → runs each tick once now and exits (a test; exit code 1 if any step failed).
 *
 * Run: node --env-file=.env src/standalone.ts */

import { SUPABASE_URL, processEnv } from './config.ts';
import { Db } from './supabase.ts';
import { runTick } from './tick.ts';
import { runMis } from './mis.ts';

const mode = (process.env.SELLORA_TICKS || 'on').toLowerCase();
const LIVE_MS = Math.max(1, Number(process.env.LIVE_MINUTES) || 30) * 60_000;
const MIS_MS = Math.max(1, Number(process.env.MIS_MINUTES) || 60) * 60_000;

const log = (o: Record<string, unknown>) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }));

const key = processEnv('SUPABASE_SERVICE_KEY');
if (!key) { log({ msg: 'SUPABASE_SERVICE_KEY is not set' }); process.exit(2); }
const db = () => new Db(process.env.SUPABASE_URL || SUPABASE_URL, key);

type Out = { job: string; brand?: string | null; ok: boolean; rows?: number; ms?: number; error?: string }[];
let failedSteps = 0;

async function once(name: string, fn: () => Promise<Out>): Promise<void> {
  const t0 = Date.now();
  try {
    const out = await fn();
    const bad = out.filter(r => !r.ok);
    failedSteps += bad.length;
    log({ msg: name, steps: out.length, failed: bad.length, ms: Date.now() - t0,
      ...(bad.length ? { errors: bad.map(r => `${r.job}${r.brand ? ':' + r.brand : ''} — ${r.error}`) } : {}) });
  } catch (e) {
    failedSteps++;
    log({ msg: name + ' crashed', error: String((e as Error)?.message || e) });
  }
}

/** Run fn now, then every `every` ms; never two at once (a late run just delays the next one). */
function loop(name: string, every: number, fn: () => Promise<Out>): void {
  let running = false;
  const beat = async () => {
    if (running) { log({ msg: name + ' still running, beat skipped' }); return; }
    running = true;
    try { await once(name, fn); } finally { running = false; }
  };
  void beat();
  setInterval(beat, every).unref?.();
  // keep the process alive: unref'd timers alone would let it exit
  setInterval(() => {}, 1 << 30);
}

const live = () => runTick(db(), processEnv);
const mis = () => runMis(db(), processEnv);

if (mode === 'off') {
  log({ msg: 'SELLORA_TICKS=off: no ticks run here (Firebase is still the live one)' });
  setInterval(() => {}, 1 << 30);
} else if (mode === 'once') {
  await once('sellora live tick', live);
  await once('sellora mis tick', mis);
  process.exit(failedSteps ? 1 : 0);
} else {
  log({ msg: 'sellora ticks started', liveMinutes: LIVE_MS / 60_000, misMinutes: MIS_MS / 60_000 });
  loop('sellora live tick', LIVE_MS, live);
  // start the mis loop a few minutes later so the two never hit Amazon in the same minute
  setTimeout(() => loop('sellora mis tick', MIS_MS, mis), 5 * 60_000);
}

process.on('SIGTERM', () => { log({ msg: 'SIGTERM, stopping' }); process.exit(0); });
