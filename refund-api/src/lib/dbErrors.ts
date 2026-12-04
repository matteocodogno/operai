/**
 * Whether a database error is a foreign key refusing a write — a referenced row
 * that cannot be deleted (`ON DELETE RESTRICT`), or a reference to a row that does not exist.
 *
 * Prisma reports it in two shapes, and which one depends on the Postgres version, not on us:
 * - `P2003` (a known request error), when Postgres answers SQLSTATE 23503 — what Postgres up to 17
 *   answers for every foreign-key refusal, and what the local stack runs;
 * - a `DriverAdapterError` whose `cause.originalCode` is the SQLSTATE, with no Prisma code, when
 *   `@prisma/adapter-pg` does not map it. Newer Postgres answers a refused `ON DELETE RESTRICT`
 *   with 23001 (`restrict_violation`, "violates RESTRICT setting of foreign key constraint"),
 *   which the adapter leaves unmapped. Production runs that one (2026-12-04: deleting a
 *   withdrawn draft answered 500 instead of 409).
 *
 * Check for both; a check for `P2003` alone silently turns a refusal into a crash on upgrade.
 */
const FOREIGN_KEY_SQLSTATES = new Set(["23001", "23503"]);

export function isForeignKeyRefusal(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, cause } = error as { code?: unknown; cause?: unknown };
  if (code === "P2003") return true;
  if (typeof cause !== "object" || cause === null) return false;
  const { originalCode, kind } = cause as { originalCode?: unknown; kind?: unknown };
  return (
    kind === "ForeignKeyConstraintViolation" ||
    (typeof originalCode === "string" && FOREIGN_KEY_SQLSTATES.has(originalCode))
  );
}
