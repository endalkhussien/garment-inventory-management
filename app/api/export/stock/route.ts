import { getServerSession } from "next-auth";
import { NextResponse, type NextRequest } from "next/server";

import { logSuccess } from "@/lib/activity-log";
import { authOptions } from "@/lib/auth";
import { businessDayKey } from "@/lib/business-time";
import { addSheet, createWorkbook, writeWorkbookBuffer } from "@/lib/export/workbook";
import { roleHasPermission } from "@/lib/permissions";
import { loadStockView } from "@/lib/stock-view";

const STATUS = { out: "Out of stock", low: "Low", ok: "OK" } as const;
const MOVEMENT = { fast: "Fast", normal: "Normal", slow: "Slow", idle: "" } as const;

/** The stock page's lines, with the same filters, as .xlsx. */
export async function GET(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!roleHasPermission(session.user.role?.name, "stock.view")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const view = await loadStockView(session, Object.fromEntries(request.nextUrl.searchParams.entries()));
  const headers = [
    "Product",
    "Code",
    "SKU",
    "Size",
    "Color",
    "Category",
    "Shop",
    "Stock",
    "Minimum",
    "Status",
    `In (${view.days} days)`,
    `Out (${view.days} days)`,
    `Sold (${view.days} days)`,
    "Sold (period before)",
    "Days of stock left",
    "Last sold",
    "Movement",
    "Suggested order",
    "Selling price",
    "Value at selling price",
    ...(view.canSeeCost ? ["Cost price", "Value at cost"] : []),
  ];
  const rows = view.filtered.map((r) => ({
    Product: r.productName,
    Code: r.code ?? "",
    SKU: r.sku,
    Size: r.size,
    Color: r.color,
    Category: r.category ?? "",
    Shop: r.branchName,
    Stock: r.quantity,
    Minimum: r.reorderAt,
    Status: STATUS[r.status],
    [`In (${view.days} days)`]: r.inQty,
    [`Out (${view.days} days)`]: r.outQty,
    [`Sold (${view.days} days)`]: r.sold,
    "Sold (period before)": r.soldPrevious,
    "Days of stock left": r.daysOfCover === null ? "" : Math.round(r.daysOfCover),
    "Last sold": r.lastSoldAt ? businessDayKey(r.lastSoldAt) : "",
    Movement: MOVEMENT[r.movement],
    "Suggested order": r.suggestedOrder,
    "Selling price": r.sellingPrice,
    "Value at selling price": r.valueAtPrice,
    ...(view.canSeeCost ? { "Cost price": r.buyingPrice, "Value at cost": r.valueAtCost } : {}),
  }));

  const workbook = createWorkbook();
  addSheet(workbook, "Stock", headers, rows);
  const filename = `stock-${businessDayKey(new Date())}.xlsx`;

  await logSuccess({
    action: "EXPORT",
    entityType: "Stock",
    title: "Stock exported",
    message: `${filename} · ${rows.length} lines`,
    userId: session.user.id,
    branchId: session.user.branch?.id,
    href: "/shops/stock",
  });

  return new NextResponse(new Uint8Array(writeWorkbookBuffer(workbook)), {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
