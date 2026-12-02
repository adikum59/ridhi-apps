/* Restart test for the durable queue: puts ONE heartbeat task on the queue to start in 40 seconds, then exits.
 * While no backend is running, the task waits as a row in the database. Start the backend (QUEUE=durable,
 * RUN_AT_START=no) and within about a minute its log shows the heartbeat done: nothing was lost.
 * Run: node --env-file=.env tools/queue-restart-check.ts */
import PgBoss from 'pg-boss';

const url = process.env.DATABASE_URL || process.env.SUPABASE_DB_URL;
if (!url) { console.log('DATABASE_URL is not set'); process.exit(1); }
const boss = new PgBoss({ connectionString: url, schema: 'pgboss', max: 1, ssl: { rejectUnauthorized: false }, supervise: false, schedule: false } as any);
await boss.start();
const id = await boss.send('rone-tasks', { task: { job: 'heartbeat', args: { restartCheck: true } }, attempt: 1 }, { startAfter: 40 });
console.log('queued while no backend runs, id ' + id + ', starts in 40 s; waiting now: ' + await boss.getQueueSize('rone-tasks', { before: 'active' } as any));
await boss.stop({ graceful: false } as any);
