import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import { isOrgWideRole } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { authenticateCredentials } from "@/lib/login";
import {
  clientInfoFrom,
  isSessionValid,
  revokeSession,
  SESSION_IDLE_SEC,
} from "@/lib/user-sessions";

const sessionMaxAgeSec = SESSION_IDLE_SEC;
const sessionUpdateAgeSec = 60 * 15; // revalidate every 15m

type SessionBranch = { id: string; name: string; code: string };

const userInclude = {
  role: true,
  branchAccess: {
    where: { branch: { isActive: true } },
    include: { branch: true },
    orderBy: { branch: { name: "asc" } },
  },
} as const;

async function loadActiveUser(where: { login: string } | { id: string }) {
  return prisma.user.findFirst({
    where:
      "id" in where
        ? { id: where.id, isActive: true }
        : {
            isActive: true,
            OR: [{ username: where.login }, { email: where.login }],
          },
    include: userInclude,
  });
}

type LoadedUser = NonNullable<Awaited<ReturnType<typeof loadActiveUser>>>;

function branchesOf(user: LoadedUser): SessionBranch[] {
  if (isOrgWideRole(user.role.name)) return [];
  return user.branchAccess.map((a) => ({
    id: a.branch.id,
    name: a.branch.name,
    code: a.branch.code,
  }));
}

/** Keep the requested/current shop if still allowed, else the first one. */
function pickActiveBranch(
  branches: SessionBranch[],
  preferredId?: string | null,
): SessionBranch | null {
  if (branches.length === 0) return null;
  return branches.find((b) => b.id === preferredId) ?? branches[0];
}

function toAuthUser(user: LoadedUser) {
  const branches = branchesOf(user);
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    username: user.username,
    role: {
      id: user.role.id,
      name: user.role.name,
    },
    branches,
    branch: pickActiveBranch(branches),
  };
}

export const authOptions: NextAuthOptions = {
  session: {
    strategy: "jwt",
    maxAge: sessionMaxAgeSec,
    updateAge: sessionUpdateAgeSec,
  },
  jwt: {
    maxAge: sessionMaxAgeSec,
  },
  pages: {
    signIn: "/login",
    error: "/login",
  },
  secret: process.env.NEXTAUTH_SECRET,
  providers: [
    CredentialsProvider({
      id: "credentials",
      name: "Credentials",
      credentials: {
        login: { label: "Username", type: "text" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials, req) {
        if (!process.env.NEXTAUTH_SECRET) {
          console.error("[auth] NEXTAUTH_SECRET is not configured");
          throw new Error("AUTH_MISCONFIGURED");
        }

        let result;
        let user;
        try {
          result = await authenticateCredentials(
            credentials,
            clientInfoFrom(req?.headers),
          );
          if (result.ok) {
            user = await loadActiveUser({ id: result.userId });
          }
        } catch (error) {
          console.error("[auth] login failed:", error);
          throw new Error("DATABASE_UNAVAILABLE");
        }

        if (!result.ok) {
          if (result.error) throw new Error(result.error);
          return null;
        }
        if (!user) return null;
        return { ...toAuthUser(user), sessionId: result.sessionId };
      },
    }),
  ],
  events: {
    async signOut({ token }) {
      if (token?.sid) {
        try {
          await revokeSession(token.sid, "LOGOUT", String(token.id ?? ""));
        } catch (error) {
          console.error("[auth] logout revoke failed:", error);
        }
      }
    },
  },
  callbacks: {
    async jwt({ token, user, trigger, session }) {
      if (user) {
        token.id = user.id;
        token.sid = user.sessionId;
        token.role = user.role;
        token.branches = user.branches;
        token.branch = user.branch;
        token.username = user.username ?? null;
        token.lastValidated = Date.now();
        token.invalid = false;
        return token;
      }

      const last =
        typeof token.lastValidated === "number" ? token.lastValidated : 0;
      const stale = Date.now() - last > sessionUpdateAgeSec * 1000;

      if ((trigger === "update" || stale) && token.id) {
        try {
          const sessionOk = token.sid ? await isSessionValid(token.sid) : false;
          const dbUser = sessionOk
            ? await loadActiveUser({ id: String(token.id) })
            : null;
          if (!dbUser) {
            token.invalid = true;
            return token;
          }
          const requested =
            trigger === "update" &&
            session &&
            typeof session === "object" &&
            "activeBranchId" in session
              ? String((session as { activeBranchId?: unknown }).activeBranchId ?? "")
              : token.branch?.id;

          const branches = branchesOf(dbUser);
          token.role = { id: dbUser.role.id, name: dbUser.role.name };
          token.branches = branches;
          token.branch = pickActiveBranch(branches, requested);
          token.username = dbUser.username;
          token.name = dbUser.name;
          token.email = dbUser.email;
          token.lastValidated = Date.now();
          token.invalid = false;
        } catch (error) {
          console.error("[auth] session revalidation failed:", error);
        }
      }

      return token;
    },
    async session({ session, token }) {
      // Checked on every server-side session read, so logout, revoke and
      // deactivation take effect on the next request. Fails closed.
      let sessionOk = false;
      if (!token.invalid && token.id && token.role && token.sid) {
        try {
          sessionOk = await isSessionValid(token.sid);
        } catch (error) {
          console.error("[auth] session check failed:", error);
        }
      }

      if (!sessionOk) {
        // Signal unauthenticated session to the client / middleware
        return {
          ...session,
          user: {
            ...session.user,
            id: "",
            role: { id: "", name: "" },
            branch: null,
            branches: [],
            username: null,
          },
          sessionId: "",
          expires: new Date(0).toISOString(),
        };
      }

      session.sessionId = String(token.sid);
      if (session.user) {
        session.user.id = String(token.id);
        session.user.role = token.role;
        session.user.branch = token.branch ?? null;
        session.user.branches = token.branches ?? (token.branch ? [token.branch] : []);
        session.user.username = token.username ?? null;
        if (token.name) session.user.name = String(token.name);
        if (token.email) session.user.email = String(token.email);
      }
      return session;
    },
  },
};
