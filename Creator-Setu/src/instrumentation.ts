// Next.js calls register() once when a server process starts. Used only to start the Droplet's in-app scheduler
// (src/lib/in-app-scheduler.ts), which stays off unless SETU_IN_APP_SCHEDULER=1 AND SCHEDULER=on (Droplet only).
// The NEXT_RUNTIME check is fixed at build time, so the edge runtime (middleware) never even contains the scheduler.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startInAppScheduler } = await import("@/lib/in-app-scheduler");
  // NEXT_RUNTIME exists only as this build-time text replacement: the standalone server (node server.js, as on the
  // Droplet) never puts it into process.env. So hand the replaced value over, or the scheduler would think it is not in
  // the Node runtime and never start (found in review, 8 Dec 2026).
  startInAppScheduler({ ...process.env, NEXT_RUNTIME: process.env.NEXT_RUNTIME });
}
