"use server";

import type { Session } from "next-auth";
import { revalidatePath } from "next/cache";

import { recordActionResult } from "@/lib/activity-log";
import {
  addFinishedGoodsBulk,
  adjustFinishedGoodsWithMovement,
} from "@/lib/finished-goods-stock";
import { busyDatabaseMessage, failFastOnLocks } from "@/lib/db-locks";
import { prisma } from "@/lib/prisma";
import { authorize, resolveActingBranch } from "@/lib/rbac";
import { getAppSettings } from "@/lib/settings";
import {
  importRestockSchema,
  manualRestockSchema,
  type ImportRestockInput,
  type ManualRestockInput,
} from "@/lib/validations/restock";

export type ActionResult = {
  success: boolean;
  error?: string;
  id?: string;
  imported?: number;
  skipped?: string[];
};

function emptyToNull(value?: string | null) {
  if (!value || value.trim() === "") return null;
  return value;
}

async function resolveRestockBranch(
  requestedBranchId: string,
): Promise<{ branchId: string; session?: Session; error?: string }> {
  const auth = await authorize("stock.receive");
  if (!auth.ok) return { branchId: "", error: auth.error };
  const resolved = resolveActingBranch(auth.session, requestedBranchId);
  if (resolved.error !== undefined) {
    return { branchId: "", error: resolved.error };
  }
  const branch = await prisma.branch.findFirst({
    where: { id: resolved.branchId, isActive: true },
    select: { id: true },
  });
  if (!branch) return { branchId: "", error: "Shop not found or inactive." };
  return { branchId: resolved.branchId, session: auth.session };
}

/**
 * Resolves import codes to variant ids, case-insensitively, in two queries.
 * A variant SKU wins (so template rows hit the right size/color); otherwise a
 * product code maps to that product's oldest active variant.
 * Returns a map keyed by the lower-cased, trimmed code.
 */
async function findVariantIdsByCodes(codes: string[]) {
  const keys = Array.from(
    new Set(codes.map((code) => code.trim().toLowerCase()).filter(Boolean)),
  );
  const result = new Map<string, string>();
  if (keys.length === 0) return result;

  const bySku = await prisma.productVariant.findMany({
    where: { isActive: true, sku: { in: keys, mode: "insensitive" } },
    select: { id: true, sku: true },
    orderBy: { createdAt: "asc" },
  });
  for (const variant of bySku) {
    const key = variant.sku.toLowerCase();
    if (!result.has(key)) result.set(key, variant.id);
  }

  const remaining = keys.filter((key) => !result.has(key));
  if (remaining.length === 0) return result;

  const byProductCode = await prisma.product.findMany({
    where: { isActive: true, code: { in: remaining, mode: "insensitive" } },
    select: {
      code: true,
      variants: {
        where: { isActive: true },
        orderBy: { createdAt: "asc" },
        take: 1,
        select: { id: true },
      },
    },
    orderBy: { createdAt: "asc" },
  });
  for (const product of byProductCode) {
    const key = product.code?.toLowerCase();
    const variantId = product.variants[0]?.id;
    if (key && variantId && !result.has(key)) result.set(key, variantId);
  }

  return result;
}

export async function restockManually(
  input: ManualRestockInput,
): Promise<ActionResult> {
  const parsed = manualRestockSchema.safeParse(input);
  if (!parsed.success) {
    return recordActionResult(
      { success: false, error: parsed.error.issues[0]?.message },
      { action: "RESTOCK", entityType: "Stock", title: "Manual restock" },
    );
  }

  const resolved = await resolveRestockBranch(parsed.data.branchId);
  const session = resolved.session;
  if (resolved.error) {
    return recordActionResult(
      { success: false, error: resolved.error },
      {
        action: "RESTOCK",
        entityType: "Stock",
        title: "Manual restock",
        branchId: parsed.data.branchId,
      },
    );
  }

  const settings = await getAppSettings();

  try {
    const variant = await prisma.productVariant.findFirst({
      where: { id: parsed.data.variantId, isActive: true },
      include: { product: true },
    });
    if (!variant) {
      return recordActionResult(
        { success: false, error: "Product not found." },
        {
          action: "RESTOCK",
          entityType: "Stock",
          title: "Manual restock",
          branchId: resolved.branchId,
        },
      );
    }

    await prisma.$transaction(async (tx) => {
      await failFastOnLocks(tx);
      await adjustFinishedGoodsWithMovement(tx, {
        variantId: parsed.data.variantId,
        branchId: resolved.branchId,
        delta: parsed.data.quantity,
        type: "RESTOCK_MANUAL",
        note: emptyToNull(parsed.data.note) ?? "Manual restock",
        createdById: session?.user?.id ?? null,
        defaultReorderAt: settings.defaultFinishedGoodsReorderAt,
      });
    });

    revalidatePath("/shops/stock");
    revalidatePath("/shops/restock");
    revalidatePath("/central");
    revalidatePath("/");
    return recordActionResult(
      { success: true },
      {
        action: "RESTOCK",
        entityType: "Stock",
        title: `Restock · +${parsed.data.quantity} ${variant.product.name}`,
        successMessage: `${variant.product.code ?? variant.sku} · +${parsed.data.quantity} units`,
        branchId: resolved.branchId,
        href: "/shops/stock",
      },
    );
  } catch (error) {
    return recordActionResult(
      {
        success: false,
        error:
          busyDatabaseMessage(error) ??
          (error instanceof Error ? error.message : "Restock failed."),
      },
      {
        action: "RESTOCK",
        entityType: "Stock",
        title: "Manual restock",
        branchId: resolved.branchId,
      },
    );
  }
}

export async function restockImport(
  input: ImportRestockInput,
): Promise<ActionResult> {
  const parsed = importRestockSchema.safeParse(input);
  if (!parsed.success) {
    return recordActionResult(
      { success: false, error: parsed.error.issues[0]?.message },
      { action: "IMPORT", entityType: "Stock", title: "Import restock" },
    );
  }

  const resolved = await resolveRestockBranch(parsed.data.branchId);
  const session = resolved.session;
  if (resolved.error) {
    return recordActionResult(
      { success: false, error: resolved.error },
      {
        action: "IMPORT",
        entityType: "Stock",
        title: "Import restock",
        branchId: parsed.data.branchId,
      },
    );
  }

  const settings = await getAppSettings();
  const skipped: string[] = [];
  let imported = 0;

  try {
    // Look every code up before the transaction, in two queries, so the
    // transaction only holds the stock writes.
    const variantIdByCode = await findVariantIdsByCodes(
      parsed.data.lines.map((line) => line.code),
    );

    // One stock line per product: repeated codes (or a SKU and its product
    // code) are added together.
    const byVariant = new Map<string, { quantity: number; codes: string[] }>();
    for (const line of parsed.data.lines) {
      const variantId = variantIdByCode.get(line.code.trim().toLowerCase());
      if (!variantId) {
        skipped.push(line.code);
        continue;
      }
      const entry = byVariant.get(variantId) ?? { quantity: 0, codes: [] };
      entry.quantity += line.quantity;
      if (!entry.codes.includes(line.code)) entry.codes.push(line.code);
      byVariant.set(variantId, entry);
      imported += 1;
    }

    if (imported === 0) {
      throw new Error(
        skipped.length
          ? `No matching products for codes: ${skipped.slice(0, 20).join(", ")}${skipped.length > 20 ? ` and ${skipped.length - 20} more` : ""}`
          : "Nothing to import.",
      );
    }

    const note = emptyToNull(parsed.data.note);
    await prisma.$transaction(
      async (tx) => {
        await failFastOnLocks(tx);
        await addFinishedGoodsBulk(tx, {
          branchId: resolved.branchId,
          type: "RESTOCK_IMPORT",
          createdById: session?.user?.id ?? null,
          defaultReorderAt: settings.defaultFinishedGoodsReorderAt,
          lines: Array.from(byVariant, ([variantId, entry]) => ({
            variantId,
            quantity: entry.quantity,
            note: note ?? `Import restock · code ${entry.codes.join(", ")}`,
          })),
        });
      },
      { maxWait: 10_000, timeout: 30_000 },
    );

    revalidatePath("/shops/stock");
    revalidatePath("/shops/restock");
    revalidatePath("/central");
    revalidatePath("/");
    return recordActionResult(
      { success: true, imported, skipped },
      {
        action: "IMPORT",
        entityType: "Stock",
        title: `Restock import · ${imported} line(s)`,
        successMessage:
          skipped.length > 0
            ? `Imported ${imported} line(s); skipped: ${skipped.slice(0, 5).join(", ")}`
            : `Imported ${imported} product line(s) into stock`,
        branchId: resolved.branchId,
        href: "/shops/stock",
        metadata: { imported, skipped },
      },
    );
  } catch (error) {
    return recordActionResult(
      {
        success: false,
        error:
          busyDatabaseMessage(error) ??
          (error instanceof Error ? error.message : "Import restock failed."),
        skipped,
      },
      {
        action: "IMPORT",
        entityType: "Stock",
        title: "Import restock",
        branchId: resolved.branchId,
      },
    );
  }
}
