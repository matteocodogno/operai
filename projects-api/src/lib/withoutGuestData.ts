/**
 * No guest data in an error log (specs/20261221-service-desk-portal, plan R-N10): `index.ts` logs an uncaught error whole, and
 * a database error's own text can quote the row it refused (an address, a name). Every database call of the desk's list, of the
 * desk-ticket path and of the portal goes through here.
 */

import { isNulDatabaseError } from "./nul";
import { ProblemError } from "./problem";

/**
 * Lets the refusals through and turns anything else into an error that says only that a guest read or write failed, with the
 * SQLSTATE or Prisma code when there is one. A NUL refusal is kept as it is: the global handler answers it from codes alone.
 */
export async function withoutGuestData<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ProblemError || isNulDatabaseError(error)) throw error;
    const code = typeof (error as { code?: unknown } | null)?.code === "string" ? ` (${(error as { code: string }).code})` : "";
    throw new Error(`A guest read or write failed${code}`);
  }
}
