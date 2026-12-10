import { Prisma, PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

/**
 * SETU_DB_TIMING=1 logs every database call with how long it took, one line each, so the number of calls a page makes
 * and the time they cost can be read in `docker logs setu` (speed work, 10 Dec 2026). Off unless set: the lines show
 * the shape of each query (table and columns) but never the values in it.
 */
const timing = (process.env.SETU_DB_TIMING ?? "").trim() === "1";

function createClient(): PrismaClient {
  if (!timing) return new PrismaClient();
  const client = new PrismaClient({ log: [{ emit: "event", level: "query" }] });
  client.$on("query", (event) => {
    // The SQL with $1-style placeholders: the values themselves are in event.params, which is never printed.
    const sql = event.query.replace(/\s+/g, " ").replace(/"public"\./g, "").slice(0, 140);
    console.log(`${new Date().toISOString()} db ${String(event.duration).padStart(5)} ms  ${sql}`);
  });
  return client;
}

export const db = globalForPrisma.prisma ?? createClient();

// Cached in production too: the /setu build bundles this file into more than one server chunk, and without the cache
// each copy made its own client (two query engines and two connection pools in one server). One client for the whole
// process (memory plan, 8 Dec 2026).
globalForPrisma.prisma = db;

/** True when a write hit a unique index: the same row was created a moment ago. */
export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}
