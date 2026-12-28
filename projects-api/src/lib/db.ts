import { PrismaClient } from "./generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

/**
 * A failed query is logged by its code and target only, never by the database's own message (T17, specs/20261221-service-desk,
 * ADR 20261221 point 2). Prisma's stock `error` log prints that message, and a CHECK violation's "Failing row contains (…)" or a
 * unique index's detail can quote a guest's address or name. The event's `message` is read here only to take the SQLSTATE or the
 * Prisma code out of it by pattern; it is never printed. `target` is Prisma's own label (`project.create`, `$queryRaw`), kept
 * only when it has that shape.
 */
export function describeQueryError(e: { message?: unknown; target?: unknown }): string {
  const message = typeof e.message === "string" ? e.message : "";
  const code = /\bCode: `([0-9A-Z]{5})`/.exec(message)?.[1] ?? /\b(P\d{4})\b/.exec(message)?.[1] ?? "unknown";
  const target = typeof e.target === "string" && /^[\w$]+(\.[\w$]+)?$/.test(e.target) && e.target.length <= 80 ? e.target : "unknown";
  return `prisma:error code=${code} target=${target}`;
}

const adapter = new PrismaPg({
  connectionString: process.env["DATABASE_URL"],
});

export const db: PrismaClient =
  globalForPrisma.prisma ??
  new PrismaClient({
    adapter,
    log:
      process.env["NODE_ENV"] === "development"
        ? [{ emit: "stdout", level: "info" }, { emit: "stdout", level: "warn" }, { emit: "event", level: "error" }]
        : [{ emit: "event", level: "error" }],
  });

// Registered once per client: a hot-reloaded module reuses the global client, which already has its handler.
if (!globalForPrisma.prisma) {
  // The client is typed from a conditional `log` option, which TypeScript cannot narrow to "has an error event".
  (db as unknown as { $on(event: "error", handler: (e: { message: string; target: string }) => void): void }).$on("error", (e) =>
    console.error(describeQueryError(e)),
  );
}

// Reuse the same instance across hot-reloads (bun --hot)
if (process.env["NODE_ENV"] !== "production") {
  globalForPrisma.prisma = db;
}
