import { withAuth } from "next-auth/middleware";
import { NextResponse } from "next/server";

import { canAccessPath, normalizeRole } from "@/lib/permissions";

export default withAuth(
  function middleware(req) {
    const role = req.nextauth.token?.role?.name as string | undefined;
    const path = req.nextUrl.pathname;

    if (!normalizeRole(role)) {
      // Unknown role: never loop back to "/", send to sign-in instead.
      if (path.startsWith("/api/")) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      return NextResponse.redirect(new URL("/login?error=AccessDenied", req.url));
    }

    if (!canAccessPath(role, path)) {
      if (path.startsWith("/api/")) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      return NextResponse.redirect(new URL("/", req.url));
    }

    return NextResponse.next();
  },
  {
    pages: { signIn: "/login" },
    callbacks: {
      authorized: ({ token }) =>
        Boolean(token?.id && token?.role?.name && !token.invalid),
    },
  },
);

export const config = {
  matcher: [
    "/((?!api/auth|api/health|login|_next/static|_next/image|favicon.ico).*)",
  ],
};
