"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";

import { recordActionResult } from "@/lib/activity-log";
import { busyDatabaseMessage, failFastOnLocks } from "@/lib/db-locks";
import { reserveDocumentNumbers } from "@/lib/document-numbers";
import { removeFinishedGoodsBulk } from "@/lib/finished-goods-stock";
import { getAppSettings } from "@/lib/settings";
import { vatIncluded } from "@/lib/vat";
import { prisma } from "@/lib/prisma";
import { authorize, resolveActingBranch } from "@/lib/rbac";
import {
  importSalesSchema,
  type ImportSaleLineInput,
  type ImportSalesInput,
} from "@/lib/validations/import-sales";
import { PAYMENT_METHODS } from "@/lib/validations/sales";

export type ActionResult = {
  success: boolean;
  error?: string;
  /** Number of Sale records created. */
  imported?: number;
  /** Number of product lines imported across all sales. */
  lineCount?: number;
  skipped?: string[];
  /** External receipts already imported for this shop (not imported again). */
  duplicates?: string[];
  totalRevenue?: number;
};

type PaymentMethod = (typeof PAYMENT_METHODS)[number];

function emptyToNull(value?: string | null) {
  if (!value || value.trim() === "") return null;
  return value;
}

async function resolveBranch(requestedBranchId: string) {
  const auth = await authorize("sales.import");
  if (!auth.ok) {
    return { branchId: "", error: auth.error, userId: null as string | null };
  }
  const resolved = resolveActingBranch(auth.session, requestedBranchId);
  if (resolved.error !== undefined) {
    return { branchId: "", error: resolved.error, userId: auth.session.user.id };
  }
  return { branchId: resolved.branchId, userId: auth.session.user.id };
}

type MatchedVariant = {
  id: string;
  sellingPrice: Prisma.Decimal;
  buyingPrice: Prisma.Decimal;
};

/**
 * Resolves import codes in two queries, case-insensitively. A product code
 * wins and maps to that product's oldest active variant; otherwise a variant
 * SKU. Returns a map keyed by the lower-cased, trimmed code.
 */
async function findVariantsByCodes(codes: string[]) {
  const keys = Array.from(
    new Set(codes.map((code) => code.trim().toLowerCase()).filter(Boolean)),
  );
  const result = new Map<string, MatchedVariant>();
  if (keys.length === 0) return result;

  const variantFields = { id: true, sellingPrice: true, buyingPrice: true } as const;

  const byProductCode = await prisma.product.findMany({
    where: { isActive: true, code: { in: keys, mode: "insensitive" } },
    select: {
      code: true,
      variants: {
        where: { isActive: true },
        orderBy: { createdAt: "asc" },
        take: 1,
        select: variantFields,
      },
    },
    orderBy: { createdAt: "asc" },
  });
  for (const product of byProductCode) {
    const key = product.code?.toLowerCase();
    const variant = product.variants[0];
    if (key && variant && !result.has(key)) result.set(key, variant);
  }

  const remaining = keys.filter((key) => !result.has(key));
  if (remaining.length === 0) return result;

  const bySku = await prisma.productVariant.findMany({
    where: { isActive: true, sku: { in: remaining, mode: "insensitive" } },
    select: { ...variantFields, sku: true },
    orderBy: { createdAt: "asc" },
  });
  for (const variant of bySku) {
    const key = variant.sku.toLowerCase();
    if (!result.has(key)) result.set(key, variant);
  }
  return result;
}

/** External receipts this shop has already imported, in one query. */
async function importedExternalReceipts(
  tx: Prisma.TransactionClient,
  branchId: string,
  externals: string[],
) {
  if (externals.length === 0) return new Set<string>();
  const found = await tx.sale.findMany({
    where: {
      branchId,
      isReturn: false,
      OR: [
        { externalRef: { in: externals } },
        // Imports made before externalRef existed
        { receiptNumber: { in: externals.map((e) => `EXT-${e}`) } },
      ],
    },
    select: { externalRef: true, receiptNumber: true },
  });
  const done = new Set<string>();
  for (const sale of found) {
    if (sale.externalRef) done.add(sale.externalRef);
    if (sale.receiptNumber.startsWith("EXT-")) done.add(sale.receiptNumber.slice(4));
  }
  return done;
}

type ResolvedItem = {
  code: string;
  variantId: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  unitCost: Prisma.Decimal;
  soldAt: Date;
  paymentMethod: PaymentMethod;
  externalReceipt: string | null;
};

type SaleGroup = {
  externalReceipt: string | null;
  items: ResolvedItem[];
  soldAt: Date;
  paymentMethod: PaymentMethod;
  subtotal: number;
};

function parseSoldAt(raw?: string | null): Date | null {
  if (!raw || !raw.trim()) return new Date();
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

/**
 * Group resolved lines: same non-empty externalReceipt → one multi-item sale.
 * Lines without receipt → each becomes its own sale.
 */
function groupIntoSales(items: ResolvedItem[]): SaleGroup[] {
  const grouped = new Map<string, ResolvedItem[]>();
  const singles: ResolvedItem[] = [];

  for (const item of items) {
    const key = item.externalReceipt?.trim();
    if (key) {
      const list = grouped.get(key) ?? [];
      list.push(item);
      grouped.set(key, list);
    } else {
      singles.push(item);
    }
  }

  const groups: SaleGroup[] = [];

  for (const [receipt, lines] of Array.from(grouped.entries())) {
    const soldAt = lines.reduce(
      (earliest, line) =>
        line.soldAt.getTime() < earliest.getTime() ? line.soldAt : earliest,
      lines[0]!.soldAt,
    );
    const subtotal = lines.reduce((sum, l) => sum + l.lineTotal, 0);
    groups.push({
      externalReceipt: receipt,
      items: lines,
      soldAt,
      paymentMethod: lines[0]!.paymentMethod,
      subtotal,
    });
  }

  for (const line of singles) {
    groups.push({
      externalReceipt: null,
      items: [line],
      soldAt: line.soldAt,
      paymentMethod: line.paymentMethod,
      subtotal: line.lineTotal,
    });
  }

  return groups;
}

/**
 * Import sales from external POS / spreadsheet.
 * Lines sharing the same receipt become one multi-item Sale.
 * Deducts shop stock and records revenue. Transaction is all-or-nothing.
 */
export async function importExternalSales(
  input: ImportSalesInput,
): Promise<ActionResult> {
  const parsed = importSalesSchema.safeParse(input);
  if (!parsed.success) {
    return recordActionResult(
      { success: false, error: parsed.error.issues[0]?.message },
      { action: "IMPORT", entityType: "Sale", title: "Bulk sales import" },
    );
  }

  const resolved = await resolveBranch(parsed.data.branchId);
  const branch = resolved.error
    ? null
    : await prisma.branch.findFirst({
        where: { id: resolved.branchId, isActive: true },
        select: { code: true },
      });
  if (resolved.error || !branch) {
    return recordActionResult(
      { success: false, error: resolved.error ?? "Shop not found or inactive." },
      {
        action: "IMPORT",
        entityType: "Sale",
        title: "Bulk sales import",
        branchId: parsed.data.branchId,
      },
    );
  }

  const settings = await getAppSettings();
  const skipped: string[] = [];
  const duplicates: string[] = [];
  const batchNote = emptyToNull(parsed.data.note);

  // Resolve variants outside the txn (reads only)
  const variantsByCode = await findVariantsByCodes(
    parsed.data.lines.map((line) => line.code),
  );
  const resolvedItems: ResolvedItem[] = [];
  for (const line of parsed.data.lines as ImportSaleLineInput[]) {
    const variant = variantsByCode.get(line.code.trim().toLowerCase());
    if (!variant) {
      skipped.push(line.code);
      continue;
    }

    const soldAt = parseSoldAt(line.soldAt);
    if (!soldAt) {
      skipped.push(`${line.code} (bad date)`);
      continue;
    }

    const unitPrice =
      line.unitPrice != null && line.unitPrice > 0
        ? line.unitPrice
        : Number(variant.sellingPrice.toString());
    const lineTotal = unitPrice * line.quantity;

    resolvedItems.push({
      code: line.code,
      variantId: variant.id,
      quantity: line.quantity,
      unitPrice,
      lineTotal,
      unitCost: variant.buyingPrice,
      soldAt,
      paymentMethod: (line.paymentMethod ?? "CASH") as PaymentMethod,
      externalReceipt: emptyToNull(line.externalReceipt?.trim()),
    });
  }

  if (resolvedItems.length === 0) {
    return recordActionResult(
      {
        success: false,
        error: skipped.length
          ? `No matching products for: ${skipped.slice(0, 8).join(", ")}`
          : "Nothing to import.",
        skipped,
      },
      {
        action: "IMPORT",
        entityType: "Sale",
        title: "Bulk sales import",
        branchId: resolved.branchId,
      },
    );
  }
  const saleGroups = groupIntoSales(resolvedItems);
  let imported = 0;
  let lineCount = 0;
  let totalRevenue = 0;

  try {
    // A fixed number of statements, whatever the file size: one round trip
    // per line would run past the transaction time limit on a remote DB.
    await prisma.$transaction(
      async (tx) => {
        await failFastOnLocks(tx);
        const walkIn = await tx.customer.upsert({
          where: { id: "seed-customer-walkin" },
          update: {},
          create: {
            id: "seed-customer-walkin",
            name: "Walk-in customer",
            isWalkIn: true,
          },
        });

        const alreadyImported = await importedExternalReceipts(
          tx,
          resolved.branchId,
          saleGroups.flatMap((g) => (g.externalReceipt ? [g.externalReceipt] : [])),
        );
        const toSave = saleGroups.filter((group) => {
          if (group.externalReceipt && alreadyImported.has(group.externalReceipt)) {
            duplicates.push(group.externalReceipt);
            return false;
          }
          return true;
        });
        if (toSave.length === 0) {
          throw new Error(
            duplicates.length
              ? `All ${duplicates.length} receipt(s) in this file were already imported for this shop.`
              : "Nothing to import.",
          );
        }

        const numbers = await reserveDocumentNumbers(
          tx,
          "saleImport",
          toSave.filter((g) => !g.externalReceipt).length,
        );
        let nextNumber = 0;
        const receipts = toSave.map((group) =>
          group.externalReceipt
            ? `EXT-${branch.code}-${group.externalReceipt}`
            : numbers[nextNumber++]!,
        );

        const sales = await tx.sale.createManyAndReturn({
          data: toSave.map((group, i) => ({
            receiptNumber: receipts[i]!,
            externalRef: group.externalReceipt,
            branchId: resolved.branchId,
            customerId: walkIn.id,
            subtotal: new Prisma.Decimal(group.subtotal),
            total: new Prisma.Decimal(group.subtotal),
            vatAmount: vatIncluded(group.subtotal, settings),
            soldById: resolved.userId,
            createdAt: group.soldAt,
          })),
          select: { id: true, receiptNumber: true },
        });
        const saleIdByReceipt = new Map(sales.map((s) => [s.receiptNumber, s.id]));
        const saleIds = receipts.map((receipt) => saleIdByReceipt.get(receipt)!);

        await tx.saleItem.createMany({
          data: toSave.flatMap((group, i) =>
            group.items.map((item) => ({
              saleId: saleIds[i]!,
              variantId: item.variantId,
              quantity: item.quantity,
              unitPrice: new Prisma.Decimal(item.unitPrice),
              lineTotal: new Prisma.Decimal(item.lineTotal),
              unitCost: item.unitCost,
            })),
          ),
        });
        await tx.payment.createMany({
          data: toSave.map((group, i) => ({
            saleId: saleIds[i]!,
            method: group.paymentMethod,
            amount: new Prisma.Decimal(group.subtotal),
          })),
        });

        // All or nothing: throws (rolling everything back) if any product
        // does not have enough stock at this shop.
        await removeFinishedGoodsBulk(tx, {
          branchId: resolved.branchId,
          type: "SALE",
          createdById: resolved.userId,
          lines: toSave.flatMap((group, i) =>
            group.items.map((item) => ({
              variantId: item.variantId,
              quantity: item.quantity,
              note: batchNote ?? `External POS import · ${receipts[i]}`,
              referenceType: "Sale",
              referenceId: saleIds[i]!,
            })),
          ),
        });

        for (const group of toSave) {
          imported += 1;
          lineCount += group.items.length;
          totalRevenue += group.subtotal;
        }
      },
      { maxWait: 10_000, timeout: 60_000 },
    );

    revalidatePath("/shops/sales");
    revalidatePath("/sales");
    revalidatePath("/shops/stock");
    revalidatePath("/shops/finance");
    revalidatePath("/central");
    revalidatePath("/");
    return recordActionResult(
      {
        success: true,
        imported,
        lineCount,
        skipped,
        duplicates,
        totalRevenue,
      },
      {
        action: "IMPORT",
        entityType: "Sale",
        title: `Bulk sales · ${imported} sale(s)`,
        successMessage: `${lineCount} line(s) · revenue ETB ${totalRevenue.toLocaleString("en-ET", { minimumFractionDigits: 2 })}${
          skipped.length
            ? ` · skipped ${skipped.length}`
            : ""
        }${duplicates.length ? ` · ${duplicates.length} already imported` : ""}`,
        branchId: resolved.branchId,
        href: "/shops/sales",
        userId: resolved.userId,
        metadata: { imported, lineCount, totalRevenue, skipped, duplicates },
      },
    );
  } catch (error) {
    return recordActionResult(
      {
        success: false,
        error:
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
            ? "Some receipts were imported at the same time by someone else. Nothing was saved — try again."
            : busyDatabaseMessage(error) ??
              (error instanceof Error
              ? error.message
                : "Import failed. No sales were saved."),
        skipped,
        duplicates,
      },
      {
        action: "IMPORT",
        entityType: "Sale",
        title: "Bulk sales import",
        branchId: resolved.branchId,
        userId: resolved.userId,
      },
    );
  }
}
