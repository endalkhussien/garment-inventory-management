import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import { compare } from "bcryptjs";

import { isOrgWideRole } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { loginSchema } from "@/lib/validations/auth";

const sessionMaxAgeSec = 60 * 60 * 12; // 12h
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
      async authorize(credentials) {
        if (!process.env.NEXTAUTH_SECRET) {
          console.error("[auth] NEXTAUTH_SECRET is not configured");
          throw new Error("AUTH_MISCONFIGURED");
        }

        const parsed = loginSchema.safeParse(credentials);
        if (!parsed.success) {
          return null;
        }

        try {
          const user = await loadActiveUser({ login: parsed.data.login });
          if (!user) return null;

          const ok = await compare(parsed.data.password, user.passwordHash);
          if (!ok) return null;

          return toAuthUser(user);
        } catch (error) {
          console.error("[auth] login failed:", error);
          throw new Error("DATABASE_UNAVAILABLE");
        }
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user, trigger, session }) {
      if (user) {
        token.id = user.id;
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
          const dbUser = await loadActiveUser({ id: String(token.id) });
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
      if (token.invalid || !token.id || !token.role) {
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
          expires: new Date(0).toISOString(),
        };
      }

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
