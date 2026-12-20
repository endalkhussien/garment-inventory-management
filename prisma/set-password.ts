/**
 * Set a new password for one user, from the command line.
 *
 *   npm run user:set-password -- <username-or-email>
 *   npm run user:set-password -- <username-or-email> --activate
 *
 * Uses DATABASE_URL (from .env unless already set). The password is typed
 * at a hidden prompt, never passed as an argument, so it stays out of
 * shell history. Also clears any lockout and signs the user out
 * everywhere. --activate re-enables a deactivated account.
 */
import "dotenv/config";

import { hash } from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import * as readline from "node:readline";

// One reader for every prompt. Lines are queued, so input that arrives
// before its prompt (pasted or piped) is not lost.
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: process.stdin.isTTY ?? false,
});
let muted = false;
// Echo nothing while a password is typed.
(rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (
  text: string,
) => {
  if (!muted) process.stdout.write(text);
};
const lines: string[] = [];
let waiting: ((line: string | null) => void) | null = null;
let inputClosed = false;
rl.on("line", (line) => {
  if (waiting) {
    const w = waiting;
    waiting = null;
    w(line);
  } else {
    lines.push(line);
  }
});
rl.on("close", () => {
  inputClosed = true;
  if (waiting) {
    const w = waiting;
    waiting = null;
    w(null);
  }
});

function nextLine(): Promise<string | null> {
  if (lines.length > 0) return Promise.resolve(lines.shift() as string);
  if (inputClosed) return Promise.resolve(null);
  return new Promise((resolve) => {
    waiting = resolve;
  });
}

async function ask(question: string, hidden = false): Promise<string> {
  process.stdout.write(question);
  muted = hidden;
  const answer = await nextLine();
  muted = false;
  if (hidden || !process.stdin.isTTY) process.stdout.write("\n");
  if (answer === null) {
    throw new Error("Input ended before all answers were given. Nothing changed.");
  }
  return answer;
}

function databaseHost(url: string | undefined): string {
  if (!url) return "(DATABASE_URL is not set)";
  try {
    const u = new URL(url);
    return `${u.hostname}${u.pathname}`;
  } catch {
    return "(unreadable DATABASE_URL)";
  }
}

function passwordProblem(pw: string): string | null {
  if (pw.length < 8) return "Password must be at least 8 characters.";
  if (!/[A-Za-z]/.test(pw)) return "Password must include a letter.";
  if (!/[0-9]/.test(pw)) return "Password must include a number.";
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  const activate = args.includes("--activate");
  const login = args.find((a) => !a.startsWith("--"))?.trim().toLowerCase();

  if (!login) {
    console.error("Usage: npm run user:set-password -- <username-or-email> [--activate]");
    process.exit(1);
  }

  const prisma = new PrismaClient();
  try {
    const user = await prisma.user.findFirst({
      where: { OR: [{ username: login }, { email: login }] },
      include: { role: true },
    });
    if (!user) {
      console.error(`No user with username or email "${login}".`);
      process.exit(1);
    }

    console.log(`Database: ${databaseHost(process.env.DATABASE_URL)}`);
    console.log(
      `User:     ${user.name ?? user.username ?? user.email} (${user.username ?? "-"}, ${user.email})`,
    );
    console.log(`Role:     ${user.role.name}`);
    console.log(`Status:   ${user.isActive ? "active" : "DEACTIVATED"}`);
    if (!user.isActive && !activate) {
      console.log("          (add --activate to re-enable the account)");
    }

    const password = await ask("New password: ", true);
    const problem = passwordProblem(password);
    if (problem) {
      console.error(problem);
      process.exit(1);
    }
    if ((await ask("Repeat password: ", true)) !== password) {
      console.error("Passwords do not match.");
      process.exit(1);
    }
    if ((await ask(`Set this password for ${user.username ?? user.email}? Type yes: `)) !== "yes") {
      console.log("Cancelled. Nothing changed.");
      return;
    }

    const now = new Date();
    await prisma.$transaction([
      prisma.user.update({
        where: { id: user.id },
        data: {
          passwordHash: await hash(password, 12),
          failedLoginCount: 0,
          lockedUntil: null,
          ...(activate ? { isActive: true } : {}),
        },
      }),
      prisma.userSession.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: now, revokedReason: "PASSWORD_RESET" },
      }),
      prisma.activityLog.create({
        data: {
          status: "SUCCESS",
          action: "UPDATE",
          entityType: "User",
          entityId: user.id,
          title: "Password set from command line",
          message: `Password reset for ${user.username ?? user.email}${activate ? " and account activated" : ""} using the set-password script.`,
        },
      }),
    ]);

    console.log("Password updated. Lockout cleared; the user is signed out everywhere.");
    if (activate) console.log("Account is active.");
  } finally {
    rl.close();
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
