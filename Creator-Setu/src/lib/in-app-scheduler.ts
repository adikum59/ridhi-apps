// Setu's scheduler INSIDE the app, for the company Droplet only (memory plan, 8 Dec 2026). It replaces the separate
// "setu-ticks" container (about 45-50 MB) with a timer in the server that is already running. droplet/setu-ticks.mjs
// stays as the documented fallback (droplet/README.md, "Memory").
//
// It only rings the bell: at the same UTC times as Netlify and setu-ticks.mjs it calls the app's own /api/cron addresses
// on 127.0.0.1 with the shared CRON_SECRET in a request header. The rules stay in those routes.
//
//   30 2 * * *        /api/cron/automations     every day 08:00 IST
//   */10 3-14 * * *   /api/cron/jobs            every 10 minutes, 08:30 to 20:20 IST
//   0 3 * * 1         /api/cron/weekly-summary  Monday 08:30 IST
//
// It starts ONLY when all of these hold (schedulerWanted):
//   - Node runtime (NEXT_RUNTIME=nodejs), never the edge runtime;
//   - SETU_IN_APP_SCHEDULER=1, which only droplet/docker-compose.yml sets (never Netlify);
//   - SCHEDULER=on in /opt/setu/.env. ONLY ONE scheduler may ever be on (Netlify's or this one), so SCHEDULER stays
//     off until switch day (droplet/README.md, "Switch day");
//   - not on Netlify or AWS Lambda (NETLIFY / AWS_LAMBDA_FUNCTION_NAME), as an extra guard;
//   - CRON_SECRET is set.

import { withBase } from "@/lib/base-path";

export type Job = { name: string; path: string; due: (t: { hour: number; minute: number; weekday: number }) => boolean; timeoutMs: number };

/** The same table as droplet/setu-ticks.mjs (a test checks every minute of a week against it). */
export const SCHEDULE: readonly Job[] = [
  { name: "daily-automations", path: "/api/cron/automations", due: (t) => t.hour === 2 && t.minute === 30, timeoutMs: 330_000 },
  { name: "job-tick", path: "/api/cron/jobs", due: (t) => t.hour >= 3 && t.hour <= 14 && t.minute % 10 === 0, timeoutMs: 120_000 },
  { name: "weekly-summary", path: "/api/cron/weekly-summary", due: (t) => t.weekday === 1 && t.hour === 3 && t.minute === 0, timeoutMs: 120_000 },
];

type Env = Record<string, string | undefined>;

/** Whether the in-app scheduler may run, and why not. Pure, so the tests can call it with any settings. */
export function schedulerWanted(env: Env = process.env): { on: boolean; reason: string } {
  if (env.NEXT_RUNTIME !== "nodejs") return { on: false, reason: "not the Node runtime" };
  if (env.NETLIFY || env.AWS_LAMBDA_FUNCTION_NAME) return { on: false, reason: "on Netlify, whose own scheduled functions are used" };
  if ((env.SETU_IN_APP_SCHEDULER ?? "").trim() !== "1") return { on: false, reason: "SETU_IN_APP_SCHEDULER is not 1 (only the Droplet sets it)" };
  if ((env.SCHEDULER ?? "").trim().toLowerCase() !== "on") return { on: false, reason: "SCHEDULER is off: nothing will be called. Set SCHEDULER=on in /opt/setu/.env only on switch day (README.md)" };
  if (!(env.CRON_SECRET ?? "").trim()) return { on: false, reason: "SCHEDULER is on but CRON_SECRET is empty in /opt/setu/.env: nothing will be called" };
  return { on: true, reason: "on" };
}

/** The jobs due in the given minute (UTC). */
export function dueJobs(now: Date): Job[] {
  const t = { hour: now.getUTCHours(), minute: now.getUTCMinutes(), weekday: now.getUTCDay() };
  return SCHEDULE.filter((job) => job.due(t));
}

const log = (message: string) => console.log(`${new Date().toISOString()} scheduler: ${message}`);

// One scheduler per server process, even if register() were called twice.
const state = globalThis as unknown as { __setuScheduler?: { started: boolean } };

/** True once the timer has been started in this process (for the tests). */
export function schedulerStarted(): boolean {
  return state.__setuScheduler?.started === true;
}

/** Starts the timer if schedulerWanted() says so; otherwise logs why not and does nothing. */
export function startInAppScheduler(env: Env = process.env): boolean {
  if (schedulerStarted()) return true;
  const wanted = schedulerWanted(env);
  if (!wanted.on) {
    // Quiet on Netlify and in development; on the Droplet the reason is worth one line in `docker logs setu`.
    if ((env.SETU_IN_APP_SCHEDULER ?? "").trim() === "1") log(wanted.reason);
    return false;
  }
  state.__setuScheduler = { started: true };

  const secret = (env.CRON_SECRET ?? "").trim();
  // The prefix (/setu on the Droplet) is fixed at build time, as everywhere else in the app (src/lib/base-path.ts).
  const origin = `http://127.0.0.1:${(env.PORT ?? "").trim() || "3000"}`;
  const running = new Set<string>();

  async function ring(job: Job) {
    if (running.has(job.name)) {
      log(`${job.name}: the last call has not finished yet; skipped this time`);
      return;
    }
    running.add(job.name);
    try {
      const response = await fetch(`${origin}${withBase(job.path)}`, { headers: { authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(job.timeoutMs) });
      const text = (await response.text()).replace(/\s+/g, " ").slice(0, 500);
      log(`${job.name}: ${response.status} ${text}`);
    } catch (error) {
      log(`${job.name}: failed (${error instanceof Error ? error.message : String(error)})`);
    } finally {
      running.delete(job.name);
    }
  }

  // The minute the server starts in is skipped: after a redeploy inside a due minute (say Monday 03:00:40 UTC) the old
  // container may already have rung that job, and ringing it again would send the weekly email twice.
  let lastMinute = new Date().toISOString().slice(0, 16);
  function tick() {
    const now = new Date();
    const key = now.toISOString().slice(0, 16); // one run per minute, even if the timer fires twice
    if (key !== lastMinute) {
      lastMinute = key;
      for (const job of dueJobs(now)) void ring(job);
    }
    // Wake up again just after the start of the next minute. unref: the timer never keeps a stopping server alive.
    setTimeout(tick, 60_000 - (Date.now() % 60_000) + 1_000).unref();
  }

  log(`SCHEDULER is on: calling ${origin}${withBase("/api/cron")}/... at the Netlify times (UTC).`);
  tick();
  return true;
}
