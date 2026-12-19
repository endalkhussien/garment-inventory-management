/**
 * Database tests run only against TEST_DATABASE_URL, and only when it points
 * at this machine. They never use DATABASE_URL from .env (which may be the
 * live database).
 */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function testDatabaseUrl(): string | null {
  const raw = process.env.TEST_DATABASE_URL?.trim();
  if (!raw) return null;
  let host: string;
  try {
    host = new URL(raw).hostname;
  } catch {
    throw new Error("TEST_DATABASE_URL is not a valid URL.");
  }
  if (!LOCAL_HOSTS.has(host)) {
    throw new Error(
      `TEST_DATABASE_URL must point at a local database (got host "${host}"). ` +
        "Tests write data to this database.",
    );
  }
  return raw;
}

/** Points nowhere, so code under test can never reach a real database. */
export const UNREACHABLE_DATABASE_URL =
  "postgresql://no_test_db:no_test_db@127.0.0.1:1/no_test_db";
