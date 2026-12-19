import { vi } from "vitest";

import { testDatabaseUrl, UNREACHABLE_DATABASE_URL } from "./test-db";

// Set before anything imports Prisma; dotenv never overrides an existing value.
process.env.DATABASE_URL = testDatabaseUrl() ?? UNREACHABLE_DATABASE_URL;
process.env.NEXTAUTH_SECRET ??= "test-secret";

// Server actions call revalidatePath, which needs a Next.js request.
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

// Tests choose who is signed in with signInAs() from tests/db/fixtures.ts.
vi.mock("next-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next-auth")>();
  return { ...actual, getServerSession: vi.fn(async () => null) };
});

// React's request cache only exists in Next's server build; call through.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, cache: <T>(fn: T) => fn };
});
