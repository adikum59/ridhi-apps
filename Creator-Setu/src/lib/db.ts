import { Prisma, PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const db = globalForPrisma.prisma ?? new PrismaClient();

// Cached in production too: the /setu build bundles this file into more than one server chunk, and without the cache
// each copy made its own client (two query engines and two connection pools in one server). One client for the whole
// process (memory plan, 8 Dec 2026).
globalForPrisma.prisma = db;

/** True when a write hit a unique index: the same row was created a moment ago. */
export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}
