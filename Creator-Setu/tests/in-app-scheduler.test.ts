/**
 * The Droplet's in-app scheduler (src/lib/in-app-scheduler.ts, started by src/instrumentation.ts):
 *   - off unless BOTH SETU_IN_APP_SCHEDULER=1 and SCHEDULER=on;
 *   - off on Netlify, whatever the settings;
 *   - off in the edge runtime;
 *   - the same timetable as droplet/setu-ticks.mjs, checked for every minute of a week.
 *
 *   pnpm test
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { dueJobs, schedulerStarted, schedulerWanted, startInAppScheduler, SCHEDULE } from "@/lib/in-app-scheduler";

const ROOT = path.resolve(__dirname, "..");
const DROPLET = { NEXT_RUNTIME: "nodejs", SETU_IN_APP_SCHEDULER: "1", SCHEDULER: "on", CRON_SECRET: "test-secret" };

test("off unless both SETU_IN_APP_SCHEDULER=1 and SCHEDULER=on", () => {
  assert.equal(schedulerWanted(DROPLET).on, true);
  for (const [name, env] of Object.entries({
    "neither": { NEXT_RUNTIME: "nodejs", CRON_SECRET: "x" },
    "only SCHEDULER=on": { NEXT_RUNTIME: "nodejs", SCHEDULER: "on", CRON_SECRET: "x" },
    "only SETU_IN_APP_SCHEDULER=1": { NEXT_RUNTIME: "nodejs", SETU_IN_APP_SCHEDULER: "1", CRON_SECRET: "x" },
    "SCHEDULER=off (the Droplet until switch day)": { ...DROPLET, SCHEDULER: "off" },
    "SCHEDULER empty": { ...DROPLET, SCHEDULER: "" },
    "SETU_IN_APP_SCHEDULER=0": { ...DROPLET, SETU_IN_APP_SCHEDULER: "0" },
    "SETU_IN_APP_SCHEDULER=true (only 1 counts)": { ...DROPLET, SETU_IN_APP_SCHEDULER: "true" },
    "no CRON_SECRET": { ...DROPLET, CRON_SECRET: "" },
  })) assert.equal(schedulerWanted(env).on, false, name);
  // Upper case and spaces in the .env file are fine, as in setu-ticks.mjs.
  assert.equal(schedulerWanted({ ...DROPLET, SCHEDULER: " ON " }).on, true);
});

test("off on Netlify, even with both settings", () => {
  assert.equal(schedulerWanted({ ...DROPLET, NETLIFY: "true" }).on, false);
  assert.equal(schedulerWanted({ ...DROPLET, AWS_LAMBDA_FUNCTION_NAME: "___netlify-server-handler" }).on, false);
  // Only the Droplet compose file sets the flag; Netlify's settings file never does.
  assert.ok(!readFileSync(path.join(ROOT, "netlify.toml"), "utf8").includes("SETU_IN_APP_SCHEDULER"));
  assert.match(readFileSync(path.join(ROOT, "droplet/docker-compose.yml"), "utf8"), /SETU_IN_APP_SCHEDULER: "1"/);
});

test("off in the edge runtime", async () => {
  assert.equal(schedulerWanted({ ...DROPLET, NEXT_RUNTIME: "edge" }).on, false);
  assert.equal(schedulerWanted({ ...DROPLET, NEXT_RUNTIME: undefined }).on, false);
  const saved = { ...process.env };
  try {
    Object.assign(process.env, DROPLET, { NEXT_RUNTIME: "edge", PORT: "1" });
    const { register } = await import("@/instrumentation");
    await register();
    assert.equal(schedulerStarted(), false, "register() in the edge runtime must not start the scheduler");
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.SCHEDULER = "off";
    await register();
    assert.equal(schedulerStarted(), false, "SCHEDULER=off must not start it");
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
});

test("the standalone server (the Droplet) gets the runtime from the build, not from process.env", () => {
  // `node server.js` never sets process.env.NEXT_RUNTIME; only the literal text process.env.NEXT_RUNTIME is replaced at
  // build time. register() must therefore pass that replaced value on, or the scheduler would never start on the Droplet.
  // (tsx does no build-time replacement, so this is checked in the source; the /setu standalone trial checks the log line.)
  const source = readFileSync(path.join(ROOT, "src/instrumentation.ts"), "utf8");
  assert.ok(source.includes(`if (process.env.NEXT_RUNTIME !== "nodejs") return;`));
  assert.ok(source.includes("startInAppScheduler({ ...process.env, NEXT_RUNTIME: process.env.NEXT_RUNTIME })"));
  // What the Droplet's process.env looks like: no NEXT_RUNTIME at all. Without the hand-over the scheduler stays off.
  const dropletEnv: Record<string, string | undefined> = { ...DROPLET };
  delete dropletEnv.NEXT_RUNTIME;
  assert.equal(schedulerWanted(dropletEnv).on, false);
  assert.equal(schedulerWanted({ ...dropletEnv, NEXT_RUNTIME: "nodejs" }).on, true);
});

test("the same timetable as droplet/setu-ticks.mjs, every minute of a week", () => {
  const source = readFileSync(path.join(ROOT, "droplet/setu-ticks.mjs"), "utf8");
  const table = /const SCHEDULE = (\[[\s\S]*?\n\]);/.exec(source);
  assert.ok(table, "SCHEDULE table not found in setu-ticks.mjs");
  type Ticks = { name: string; path: string; due: (t: { hour: number; minute: number; weekday: number }) => boolean; timeoutMs: number }[];
  const ticks = new Function(`return ${table[1]};`)() as Ticks;
  assert.deepEqual(SCHEDULE.map(({ name, path, timeoutMs }) => ({ name, path, timeoutMs })), ticks.map(({ name, path, timeoutMs }) => ({ name, path, timeoutMs })));
  const start = Date.UTC(2026, 11, 6); // a Sunday, 00:00 UTC
  let calls = 0;
  for (let minute = 0; minute < 7 * 24 * 60; minute++) {
    const now = new Date(start + minute * 60_000);
    const t = { hour: now.getUTCHours(), minute: now.getUTCMinutes(), weekday: now.getUTCDay() };
    const expected = ticks.filter((job) => job.due(t)).map((job) => job.path);
    assert.deepEqual(dueJobs(now).map((job) => job.path), expected, now.toISOString());
    calls += expected.length;
  }
  // 7 daily runs + 7 days x 12 hours x 6 job ticks + 1 Monday summary.
  assert.equal(calls, 7 + 7 * 12 * 6 + 1);
  assert.deepEqual(dueJobs(new Date("2026-12-07T03:00:00Z")).map((j) => j.path), ["/api/cron/jobs", "/api/cron/weekly-summary"]);
  assert.deepEqual(dueJobs(new Date("2026-12-08T02:30:00Z")).map((j) => j.path), ["/api/cron/automations"]);
});

test("starts once on the Droplet settings and never twice", () => {
  // PORT 1: nothing listens there, and the first ring could only happen in the next minute anyway (the start minute is
  // skipped); the timer is unref'd, so it never keeps the test process alive.
  assert.equal(startInAppScheduler({ ...DROPLET, PORT: "1" }), true);
  assert.equal(schedulerStarted(), true);
  assert.equal(startInAppScheduler({ ...DROPLET, PORT: "1" }), true);
});
