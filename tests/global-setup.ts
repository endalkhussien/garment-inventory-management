import { execSync } from "node:child_process";

import { testDatabaseUrl } from "./test-db";

/**
 * Bring the local test database up to date with the migrations. Nothing is
 * deleted: every test creates its own uniquely named records.
 */
export default function globalSetup() {
  const url = testDatabaseUrl();
  if (!url) {
    console.warn("TEST_DATABASE_URL not set: database tests will be skipped.");
    return;
  }
  execSync("npx prisma migrate deploy", {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: url },
  });
}
