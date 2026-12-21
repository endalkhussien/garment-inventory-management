import type { Prisma } from "@prisma/client";

/** How long a bulk write waits for a row another session has locked. */
export const BULK_LOCK_TIMEOUT_SECONDS = 5;

/**
 * Call first inside a transaction: a statement that has to wait longer than
 * this for a locked row fails at once with a lock-timeout error, instead of
 * waiting until the whole transaction times out (which Prisma reports as
 * "Transaction not found"). Applies to this transaction only.
 */
export async function failFastOnLocks(
  tx: Prisma.TransactionClient,
  seconds = BULK_LOCK_TIMEOUT_SECONDS,
) {
  await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '${Math.round(seconds * 1000)}ms'`);
}

/**
 * A plain message for database errors that mean "nothing was saved, try
 * again", or null for any other error.
 */
export function busyDatabaseMessage(error: unknown): string | null {
  const message = error instanceof Error ? error.message : String(error);
  if (/lock timeout|55P03/i.test(message)) {
    return "Some of these products are locked by another unfinished operation, so nothing was saved. Try again in a minute. If it keeps happening, a stuck database session is holding them and needs to be ended.";
  }
  if (/Transaction not found|Transaction already closed|expired transaction/i.test(message)) {
    return "The database took too long to answer, so nothing was saved. Try again.";
  }
  return null;
}
