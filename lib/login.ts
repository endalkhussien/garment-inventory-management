import { compare } from "bcryptjs";

import { prisma } from "@/lib/prisma";
import { createUserSession, type ClientInfo } from "@/lib/user-sessions";
import { loginSchema } from "@/lib/validations/auth";

/** Failed attempts on one account before it is locked. */
export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_MINUTES = 15;
/** Failed attempts from one IP address within the window before throttling. */
export const MAX_FAILURES_PER_IP = 30;
const WINDOW_MS = LOCKOUT_MINUTES * 60 * 1000;

/** Compared against when the user does not exist, so timing reveals nothing. */
const DUMMY_HASH = "$2b$12$9bADf7cKaRu1EbmPEv/jL.eVPq7kk0.A/jJBTFvmyhw3CuLFCN4vq";

/** Error codes the login form turns into messages. */
export const LOGIN_ERRORS = {
  LOCKED: "ACCOUNT_LOCKED",
  THROTTLED: "TOO_MANY_ATTEMPTS",
} as const;

export type LoginReason =
  | "SUCCESS"
  | "BAD_PASSWORD"
  | "UNKNOWN_USER"
  | "INACTIVE"
  | "LOCKED"
  | "THROTTLED";

export type LoginResult =
  | { ok: true; userId: string; sessionId: string }
  | { ok: false; error: (typeof LOGIN_ERRORS)[keyof typeof LOGIN_ERRORS] | null };

async function record(
  login: string,
  reason: LoginReason,
  client: ClientInfo,
  userId?: string | null,
) {
  await prisma.loginAttempt.create({
    data: {
      login: login.slice(0, 200),
      userId: userId ?? null,
      success: reason === "SUCCESS",
      reason,
      ipAddress: client.ipAddress,
      userAgent: client.userAgent,
    },
  });
}

/**
 * Check a username/email and password.
 *
 * - Every attempt is recorded (login history).
 * - 5 failures on an account lock it for 15 minutes. Unknown names are
 *   counted the same way so a lock does not reveal whether a name exists.
 * - 30 failures from one IP address in 15 minutes block that address.
 * - On success a session row is created; its id goes into the token.
 */
export async function authenticateCredentials(
  credentials: unknown,
  client: ClientInfo,
): Promise<LoginResult> {
  const parsed = loginSchema.safeParse(credentials);
  if (!parsed.success) return { ok: false, error: null };
  const { login, password } = parsed.data;
  const since = new Date(Date.now() - WINDOW_MS);

  if (client.ipAddress) {
    const ipFailures = await prisma.loginAttempt.count({
      where: { ipAddress: client.ipAddress, success: false, createdAt: { gte: since } },
    });
    if (ipFailures >= MAX_FAILURES_PER_IP) {
      await record(login, "THROTTLED", client);
      return { ok: false, error: LOGIN_ERRORS.THROTTLED };
    }
  }

  const user = await prisma.user.findFirst({
    where: { OR: [{ username: login }, { email: login }] },
    select: { id: true, passwordHash: true, isActive: true, lockedUntil: true },
  });

  if (!user) {
    await compare(password, DUMMY_HASH);
    const recent = await prisma.loginAttempt.count({
      where: {
        login,
        userId: null,
        reason: { in: ["UNKNOWN_USER", "LOCKED"] },
        createdAt: { gte: since },
      },
    });
    if (recent >= MAX_FAILED_LOGINS) {
      await record(login, "LOCKED", client);
      return { ok: false, error: LOGIN_ERRORS.LOCKED };
    }
    await record(login, "UNKNOWN_USER", client);
    return { ok: false, error: null };
  }

  if (user.lockedUntil && user.lockedUntil > new Date()) {
    await record(login, "LOCKED", client, user.id);
    return { ok: false, error: LOGIN_ERRORS.LOCKED };
  }

  const passwordOk = await compare(password, user.passwordHash);

  if (!passwordOk) {
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { failedLoginCount: { increment: 1 } },
      select: { failedLoginCount: true },
    });
    if (updated.failedLoginCount >= MAX_FAILED_LOGINS) {
      await prisma.user.update({
        where: { id: user.id },
        data: {
          failedLoginCount: 0,
          lockedUntil: new Date(Date.now() + WINDOW_MS),
        },
      });
    }
    await record(login, "BAD_PASSWORD", client, user.id);
    return { ok: false, error: null };
  }

  if (!user.isActive) {
    await record(login, "INACTIVE", client, user.id);
    return { ok: false, error: null };
  }

  const session = await createUserSession(user.id, client);
  await prisma.user.update({
    where: { id: user.id },
    data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() },
  });
  await record(login, "SUCCESS", client, user.id);
  return { ok: true, userId: user.id, sessionId: session.id };
}
