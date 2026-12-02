/* The durable job queue and timers, kept IN THE DATABASE (pg-boss, schema "pgboss"), for the plain-server backend.
 * Same contract as LocalQueue (local-queue.ts), so jobs do not know which one runs them:
 *
 *   a timer puts tasks on the queue → workers run a few at a time → runTask answers done / retry / failed
 *
 * What it adds over the in-memory queue:
 *   - a restart (crash, deploy, PC reboot) loses nothing: waiting and retrying tasks are rows, picked up again on start
 *   - timers are cron schedules in the database, so two copies of the backend never both run the same tick
 *   - "retry" waits are kept as a start time on the row, not a setTimeout that dies with the process
 *
 * Retries: only for "retry" (Amazon or our own speed limit said wait), up to maxAttempts, with the same growing wait
 * as LocalQueue. "failed" is never retried by the queue; the job's next timer tick tries again. */

import PgBoss from 'pg-boss';
import type { Task, TaskResult } from './tasks.ts';
import { everyMs, type TimerLike, type QueueOpts } from './local-queue.ts';

const QUEUE = 'rone-tasks';

interface Payload { task: Task; attempt: number }

/** "every 30 minutes" → "*\/30 * * * *", "every 2 hours" → "0 *\/2 * * *". A cron string is passed through. */
export function toCron(schedule: string): string | null {
  const s = String(schedule).trim();
  const ms = everyMs(s);
  if (ms !== null) {
    const min = ms / 60_000;
    if (min < 60 && 60 % min === 0) return `*/${min} * * * *`;
    if (min % 60 === 0 && 24 % (min / 60) === 0) return `0 */${min / 60} * * *`;
    return null;   // e.g. "every 45 minutes" has no exact cron; refuse rather than run at the wrong times
  }
  return /^(\S+\s+){4}\S+$/.test(s) ? s : null;
}

export class PgQueue {
  private boss: PgBoss;
  private run: (t: Task) => Promise<TaskResult>;
  private o: QueueOpts;
  private counts = { done: 0, failed: 0, retried: 0 };
  private running = 0;

  constructor(connectionString: string, run: (t: Task) => Promise<TaskResult>, o: QueueOpts = {}) {
    this.run = run;
    this.o = o;
    this.boss = new PgBoss({
      connectionString, schema: 'pgboss', max: 3,
      ssl: { rejectUnauthorized: false },
      // keep the tables small: finished rows go after 2 days, the archive after 7
      deleteAfterDays: 7, archiveCompletedAfterSeconds: 2 * 86_400,
    } as any);
    this.boss.on('error', (e: any) => o.log?.({ queue: 'error', error: String(e?.message || e).slice(0, 200) }));
  }

  async start(): Promise<void> {
    await this.boss.start();
    await this.boss.createQueue(QUEUE, { name: QUEUE, retryLimit: 0 } as any).catch(() => {});   // already there: fine
    const batch = Math.max(1, this.o.concurrency ?? 2);
    for (let i = 0; i < batch; i++) {
      await this.boss.work<Payload>(QUEUE, { batchSize: 1, pollingIntervalSeconds: 2 } as any, async (jobs: any[]) => {
        for (const j of jobs) await this.handle(j.data as Payload);
      });
    }
  }

  enqueue(task: Task, attempt = 1, startAfterMs = 0): void {
    const opts: any = startAfterMs > 0 ? { startAfter: Math.ceil(startAfterMs / 1000) } : {};
    this.boss.send(QUEUE, { task, attempt } satisfies Payload, opts)
      .catch((e: any) => this.o.log?.({ queue: 'send failed', job: task.job, error: String(e?.message || e).slice(0, 200) }));
  }

  /** Waiting tasks are read from the database, so this is true across restarts. */
  async stats() {
    const pending = await this.boss.getQueueSize(QUEUE).catch(() => -1);
    return { durable: true, pending, running: this.running, ...this.counts };
  }

  private async handle(p: Payload): Promise<void> {
    this.running++;
    let r: TaskResult;
    try { r = await this.run(p.task); }
    catch (e) { r = { job: p.task.job, ok: false, rows: 0, ms: 0, error: String((e as Error)?.message || e), outcome: 'failed' } as TaskResult; }
    finally { this.running--; }
    const maxTries = this.o.maxAttempts ?? 5;
    if (r.outcome === 'retry' && p.attempt < maxTries) {
      const min = this.o.minBackoffMs ?? 10_000, cap = this.o.maxBackoffMs ?? 600_000;
      const wait = Math.min(cap, Math.max(r.retryAfterMs || 0, min * 2 ** (p.attempt - 1)));
      this.counts.retried++;
      this.enqueue(p.task, p.attempt + 1, wait);
      this.o.log?.({ job: r.job, outcome: 'retry', attempt: p.attempt, waitMs: wait });
      return;
    }
    if (r.outcome === 'done') this.counts.done++; else this.counts.failed++;
    this.o.log?.({ job: r.job, outcome: r.outcome, attempt: p.attempt, rows: r.rows, ms: r.ms, error: r.error });
  }

  /** Put every timer on the database clock (India time). Answers the names scheduled. */
  async startTimers(timers: TimerLike[], o: { runAtStart?: boolean; log?: (l: object) => void } = {}): Promise<string[]> {
    const started: string[] = [];
    for (const t of timers) {
      const cron = toCron(t.schedule);
      if (!cron) { o.log?.({ timer: t.name, skipped: `schedule "${t.schedule}" has no exact cron` }); continue; }
      const name = 'timer-' + t.name;
      await this.boss.createQueue(name, { name } as any).catch(() => {});
      await this.boss.schedule(name, cron, {}, { tz: 'Asia/Kolkata' } as any);
      await this.boss.work(name, async () => { for (const task of t.tasks()) this.enqueue(task); });
      if (o.runAtStart) for (const task of t.tasks()) this.enqueue(task);
      started.push(t.name);
    }
    return started;
  }

  stop(): Promise<void> { return this.boss.stop({ graceful: true, timeout: 20_000 } as any); }
}
