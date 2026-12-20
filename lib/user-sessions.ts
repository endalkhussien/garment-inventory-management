import { cache } from "react";

import { prisma } from "@/lib/prisma";

/** A session ends after this long without activity. */
export const SESSION_IDLE_SEC = 60 * 60 * 12; // 12h
/** How often lastSeenAt / expiresAt are refreshed (limits writes). */
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export type SessionEndReason =
  | "LOGOUT"
  | "PASSWORD_CHANGED"
  | "PASSWORD_RESET"
  | "DEACTIVATED"
  | "REVOKED_BY_USER"
  | "REVOKED_BY_ADMIN";

export type ClientInfo = { ipAddress: string | null; userAgent: string | null };

type HeaderSource =
  | Headers
  | Record<string, string | string[] | undefined>
  | null
  | undefined;

function header(source: HeaderSource, name: string): string | null {
  if (!source) return null;
  if (typeof (source as Headers).get === "function") {
    return (source as Headers).get(name);
  }
  const value = (source as Record<string, string | string[] | undefined>)[name];
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}

/** IP (first X-Forwarded-For hop, as set by the hosting proxy) and browser. */
export function clientInfoFrom(headers: HeaderSource): ClientInfo {
  const forwarded = header(headers, "x-forwarded-for");
  const ip =
    forwarded?.split(",")[0]?.trim() || header(headers, "x-real-ip")?.trim() || null;
  const ua = header(headers, "user-agent");
  return {
    ipAddress: ip ? ip.slice(0, 64) : null,
    userAgent: ua ? ua.slice(0, 300) : null,
  };
}

export async function createUserSession(userId: string, client: ClientInfo) {
  const now = new Date();
  return prisma.userSession.create({
    data: {
      userId,
      ipAddress: client.ipAddress,
      userAgent: client.userAgent,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + SESSION_IDLE_SEC * 1000),
    },
    select: { id: true },
  });
}

/**
 * Whether a session may still be used: not revoked, not idle-expired and
 * its user still active. Refreshes the idle timer at most every 5 minutes.
 * Cached per request so several checks in one render cost one query.
 */
export const isSessionValid = cache(async (sessionId: string): Promise<boolean> => {
  if (!sessionId) return false;
  const row = await prisma.userSession.findUnique({
    where: { id: sessionId },
    select: {
      revokedAt: true,
      expiresAt: true,
      lastSeenAt: true,
      user: { select: { isActive: true } },
    },
  });
  const now = new Date();
  if (!row || row.revokedAt || row.expiresAt <= now || !row.user.isActive) {
    return false;
  }

  if (now.getTime() - row.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    await prisma.userSession.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: {
        lastSeenAt: now,
        expiresAt: new Date(now.getTime() + SESSION_IDLE_SEC * 1000),
      },
    });
  }
  return true;
});

export async function revokeSession(
  sessionId: string,
  reason: SessionEndReason,
  userId?: string,
) {
  const result = await prisma.userSession.updateMany({
    where: { id: sessionId, revokedAt: null, ...(userId ? { userId } : {}) },
    data: { revokedAt: new Date(), revokedReason: reason },
  });
  return result.count;
}

/** End every open session of a user, optionally keeping the current one. */
export async function revokeUserSessions(
  userId: string,
  reason: SessionEndReason,
  exceptSessionId?: string | null,
) {
  const result = await prisma.userSession.updateMany({
    where: {
      userId,
      revokedAt: null,
      ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}),
    },
    data: { revokedAt: new Date(), revokedReason: reason },
  });
  return result.count;
}

/** Open sessions of a user, newest activity first. */
export async function listOpenSessions(userId: string) {
  return prisma.userSession.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { lastSeenAt: "desc" },
    select: {
      id: true,
      ipAddress: true,
      userAgent: true,
      createdAt: true,
      lastSeenAt: true,
    },
  });
}
