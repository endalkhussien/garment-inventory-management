import type { DefaultSession } from "next-auth";

type SessionBranch = {
  id: string;
  name: string;
  code: string;
};

declare module "next-auth" {
  interface Session {
    /** UserSession row behind this sign-in ("" when the session has ended). */
    sessionId: string;
    user: {
      id: string;
      username?: string | null;
      role: {
        id: string;
        name: string;
      };
      /** Shop the user is currently working in (shop-scoped roles). */
      branch: SessionBranch | null;
      /** Shops the user may access; empty for org-wide roles (all shops). */
      branches: SessionBranch[];
    } & DefaultSession["user"];
  }

  interface User {
    username?: string | null;
    role: {
      id: string;
      name: string;
    };
    branch: SessionBranch | null;
    branches: SessionBranch[];
    sessionId?: string;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    id: string;
    username?: string | null;
    role: {
      id: string;
      name: string;
    };
    branch: SessionBranch | null;
    branches?: SessionBranch[];
    /** UserSession id. */
    sid?: string;
    lastValidated?: number;
    invalid?: boolean;
  }
}
