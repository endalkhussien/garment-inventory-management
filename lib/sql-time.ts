import { Prisma } from "@prisma/client";

/**
 * A JS Date as a UTC "timestamp without time zone" for raw SQL.
 *
 * Prisma stores DateTime columns as UTC without a time zone, but sends Date
 * parameters of $queryRaw as "timestamp with time zone". Comparing the two
 * makes Postgres shift the column by the session's time zone, which is only
 * correct when that zone is UTC. Wrapping the parameter keeps comparisons
 * right on any server.
 */
export function utcTimestamp(date: Date): Prisma.Sql {
  return Prisma.sql`(${date}::timestamptz AT TIME ZONE 'UTC')`;
}
