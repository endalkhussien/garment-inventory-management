import { hash } from "bcryptjs";
import { describe, expect, it } from "vitest";

import { changeMyPassword, signOutMySession } from "@/lib/actions/account";
import { setUserActive } from "@/lib/actions/users";
import {
  authenticateCredentials,
  LOGIN_ERRORS,
  MAX_FAILED_LOGINS,
  MAX_FAILURES_PER_IP,
} from "@/lib/login";
import { prisma } from "@/lib/prisma";
import {
  createUserSession,
  isSessionValid,
  revokeUserSessions,
} from "@/lib/user-sessions";

import { testDatabaseUrl } from "../test-db";
import { createShop, createUser, signInAs, uniq } from "./fixtures";

const PASSWORD = "Secret123";

let ipSeq = 0;
/** A fresh client per test so the per-IP limit never leaks between tests. */
function client() {
  ipSeq += 1;
  return { ipAddress: `10.${Date.now() % 250}.${ipSeq % 250}.${ipSeq}`, userAgent: "vitest" };
}

async function userWithPassword(role = "Salesperson") {
  const shop = await createShop();
  const user = await createUser(role, role === "Admin" ? [] : [shop.id]);
  return prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await hash(PASSWORD, 4) },
    include: { role: true },
  });
}

describe.skipIf(!testDatabaseUrl())("sign-in", () => {
  it("creates a session and records the attempt on success", async () => {
    const user = await userWithPassword();
    const result = await authenticateCredentials(
      { login: user.username, password: PASSWORD },
      client(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(await isSessionValid(result.sessionId)).toBe(true);
    const fresh = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(fresh.lastLoginAt).not.toBeNull();
    const attempts = await prisma.loginAttempt.findMany({ where: { userId: user.id } });
    expect(attempts.map((a) => a.reason)).toEqual(["SUCCESS"]);
  });

  it("accepts the email address as well as the username", async () => {
    const user = await userWithPassword();
    const result = await authenticateCredentials(
      { login: user.email.toUpperCase(), password: PASSWORD },
      client(),
    );
    expect(result.ok).toBe(true);
  });

  it("locks the account after repeated wrong passwords, even for the right one", async () => {
    const user = await userWithPassword();
    const c = client();
    for (let i = 0; i < MAX_FAILED_LOGINS; i += 1) {
      const r = await authenticateCredentials({ login: user.username, password: "wrong" }, c);
      expect(r).toEqual({ ok: false, error: null });
    }
    const locked = await authenticateCredentials(
      { login: user.username, password: PASSWORD },
      client(),
    );
    expect(locked).toEqual({ ok: false, error: LOGIN_ERRORS.LOCKED });
    expect(await prisma.userSession.count({ where: { userId: user.id } })).toBe(0);
  });

  it("resets the failure count after a successful sign-in", async () => {
    const user = await userWithPassword();
    const c = client();
    for (let i = 0; i < MAX_FAILED_LOGINS - 1; i += 1) {
      await authenticateCredentials({ login: user.username, password: "wrong" }, c);
    }
    expect((await authenticateCredentials({ login: user.username, password: PASSWORD }, c)).ok).toBe(true);
    await authenticateCredentials({ login: user.username, password: "wrong" }, c);
    expect((await authenticateCredentials({ login: user.username, password: PASSWORD }, c)).ok).toBe(true);
  });

  it("treats unknown names like real ones once they hit the limit", async () => {
    const login = uniq("ghost").toLowerCase();
    const c = client();
    for (let i = 0; i < MAX_FAILED_LOGINS; i += 1) {
      expect(await authenticateCredentials({ login, password: "x" }, c)).toEqual({
        ok: false,
        error: null,
      });
    }
    expect(await authenticateCredentials({ login, password: "x" }, c)).toEqual({
      ok: false,
      error: LOGIN_ERRORS.LOCKED,
    });
  });

  it("throttles an address with too many failures", async () => {
    const user = await userWithPassword();
    const c = client();
    await prisma.loginAttempt.createMany({
      data: Array.from({ length: MAX_FAILURES_PER_IP }, () => ({
        login: "someone",
        success: false,
        reason: "BAD_PASSWORD",
        ipAddress: c.ipAddress,
      })),
    });
    expect(
      await authenticateCredentials({ login: user.username, password: PASSWORD }, c),
    ).toEqual({ ok: false, error: LOGIN_ERRORS.THROTTLED });
    expect(
      (await authenticateCredentials({ login: user.username, password: PASSWORD }, client())).ok,
    ).toBe(true);
  });

  it("refuses a deactivated account without saying why", async () => {
    const user = await userWithPassword();
    await prisma.user.update({ where: { id: user.id }, data: { isActive: false } });
    const result = await authenticateCredentials(
      { login: user.username, password: PASSWORD },
      client(),
    );
    expect(result).toEqual({ ok: false, error: null });
    const attempt = await prisma.loginAttempt.findFirstOrThrow({ where: { userId: user.id } });
    expect(attempt.reason).toBe("INACTIVE");
  });
});

describe.skipIf(!testDatabaseUrl())("sessions", () => {
  it("ends a session once it is revoked, expired or its user deactivated", async () => {
    const user = await userWithPassword();
    const a = await createUserSession(user.id, client());
    const b = await createUserSession(user.id, client());
    const c = await createUserSession(user.id, client());

    await revokeUserSessions(user.id, "REVOKED_BY_USER", a.id);
    expect(await isSessionValid(a.id)).toBe(true);
    expect(await isSessionValid(b.id)).toBe(false);
    expect(await isSessionValid(c.id)).toBe(false);

    const d = await createUserSession(user.id, client());
    await prisma.userSession.update({
      where: { id: d.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(await isSessionValid(d.id)).toBe(false);

    await prisma.user.update({ where: { id: user.id }, data: { isActive: false } });
    expect(await isSessionValid(a.id)).toBe(false);
    expect(await isSessionValid("")).toBe(false);
    expect(await isSessionValid("no-such-session")).toBe(false);
  });

  it("changing my password signs out my other devices only", async () => {
    const user = await userWithPassword();
    const here = await createUserSession(user.id, client());
    const elsewhere = await createUserSession(user.id, client());
    const session = await signInAs(user);
    session.sessionId = here.id;

    const result = await changeMyPassword({
      currentPassword: PASSWORD,
      newPassword: "NewSecret456",
      confirmPassword: "NewSecret456",
    });
    expect(result.success).toBe(true);
    expect(await isSessionValid(here.id)).toBe(true);
    expect(await isSessionValid(elsewhere.id)).toBe(false);
    const row = await prisma.userSession.findUniqueOrThrow({ where: { id: elsewhere.id } });
    expect(row.revokedReason).toBe("PASSWORD_CHANGED");
  });

  it("cannot sign out someone else's session", async () => {
    const me = await userWithPassword();
    const other = await userWithPassword();
    const theirs = await createUserSession(other.id, client());
    const session = await signInAs(me);
    session.sessionId = (await createUserSession(me.id, client())).id;

    const result = await signOutMySession(theirs.id);
    expect(result.success).toBe(false);
    expect(await isSessionValid(theirs.id)).toBe(true);
  });

  it("deactivating a user ends their sessions", async () => {
    const admin = await userWithPassword("Admin");
    const target = await userWithPassword();
    const s = await createUserSession(target.id, client());
    await signInAs(admin);

    const result = await setUserActive(target.id, false);
    expect(result.success).toBe(true);
    const row = await prisma.userSession.findUniqueOrThrow({ where: { id: s.id } });
    expect(row.revokedReason).toBe("DEACTIVATED");
  });
});
