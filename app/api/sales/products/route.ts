import { getServerSession } from "next-auth";
import { NextResponse, type NextRequest } from "next/server";

import { authOptions } from "@/lib/auth";
import { roleHasPermission } from "@/lib/permissions";
import { searchSellableProducts } from "@/lib/product-search";
import { canUseBranch } from "@/lib/rbac";

/** Product search for the direct sale screen: ?q=text&branchId=shop. */
export async function GET(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!roleHasPermission(session.user.role?.name, "sales.create")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const q = request.nextUrl.searchParams.get("q") ?? "";
  const branchId = request.nextUrl.searchParams.get("branchId") ?? "";
  if (!canUseBranch(session, branchId)) {
    return NextResponse.json({ error: "You do not have access to that shop." }, { status: 403 });
  }

  const results = await searchSellableProducts(q, branchId);
  return NextResponse.json({ results }, { headers: { "Cache-Control": "no-store" } });
}
