"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";

import { recordActionResult } from "@/lib/activity-log";
import { adjustFinishedGoodsWithMovement } from "@/lib/finished-goods-stock";
import { createNotificationForAdmins } from "@/lib/notifications";
import { roleHasPermission } from "@/lib/permissions";
import { applyVariantPriceChange, recordInitialPrices } from "@/lib/price-changes";
import { sellingPriceFromMargin } from "@/lib/pricing";
import { prisma } from "@/lib/prisma";
import { recomputeVariantCosts } from "@/lib/product-costs";
import { authorize, isAdminRole, resolveActingBranch } from "@/lib/rbac";
import { getAppSettings } from "@/lib/settings";
import {
  bomLineSchema,
  normalizeVariantAttr,
  pricingSchema,
  productSchema,
  productWithVariantSchema,
  shopProductWithVariantSchema,
  shopVariantSchema,
  variantSchema,
  type BomLineInput,
  type PricingInput,
  type ProductInput,
  type ProductWithVariantInput,
  type ShopProductWithVariantInput,
  type ShopVariantInput,
  type VariantInput,
} from "@/lib/validations/products";

export type ActionResult = {
  success: boolean;
  error?: string;
  id?: string;
  productId?: string;
};

function emptyToNull(value?: string | null) {
  if (!value || value.trim() === "") return null;
  return value;
}

export async function createProductWithVariant(
  input: ProductWithVariantInput | ShopProductWithVariantInput,
): Promise<ActionResult> {
  const auth = await authorize("products.create");
  if (!auth.ok) return { success: false, error: auth.error };
  const session = auth.session;
  // HQ central pricing: only pricing.manage may set prices.
  const canPrice = roleHasPermission(session.user.role.name, "pricing.manage");

  const parsed = canPrice
    ? productWithVariantSchema.safeParse(input)
    : shopProductWithVariantSchema.safeParse(input);
  if (!parsed.success) {
    return recordActionResult(
      { success: false, error: parsed.error.issues[0]?.message },
      {
        action: "CREATE",
        entityType: "Product",
        title: "Create product",
        branchId: session.user.branch?.id,
      },
    );
  }

  const data = parsed.data;
  const code = data.code.trim().toUpperCase();
  const size = normalizeVariantAttr(data.size);
  const color = normalizeVariantAttr(data.color);
  const sku =
    emptyToNull(data.sku) ??
    (size === "—" && color === "—"
      ? code
      : `${code}-${size}-${color}`.replace(/\s+/g, "-").toUpperCase());

  // Without pricing authority both prices start at 0 ("awaiting HQ price").
  const buyingPrice = canPrice
    ? Number(
        "buyingPrice" in data && data.buyingPrice != null
          ? data.buyingPrice
          : 0,
      )
    : 0;
  const sellingPrice = canPrice ? Number(data.sellingPrice ?? 0) : 0;
  const openingQuantity =
    "openingQuantity" in data && data.openingQuantity != null
      ? Math.floor(Number(data.openingQuantity))
      : 0;

  let openingBranchId: string | null = null;
  if (openingQuantity > 0) {
    if (!roleHasPermission(session.user.role.name, "stock.receive")) {
      return { success: false, error: "You cannot add opening stock." };
    }
    const resolved = resolveActingBranch(
      session,
      emptyToNull(data.openingBranchId),
    );
    if (resolved.error !== undefined) {
      return recordActionResult(
        {
          success: false,
          error: isAdminRole(session.user.role.name)
            ? "Select a shop for opening stock quantity."
            : resolved.error,
        },
        {
          action: "CREATE",
          entityType: "Product",
          title: "Create product",
        },
      );
    }
    openingBranchId = resolved.branchId;
  }

  try {
    const existingCode = await prisma.product.findFirst({
      where: { code: { equals: code, mode: "insensitive" }, isActive: true },
    });
    if (existingCode) {
      return recordActionResult(
        { success: false, error: "Product code already exists." },
        {
          action: "CREATE",
          entityType: "Product",
          title: `Create product ${code}`,
          branchId: openingBranchId ?? session.user.branch?.id,
        },
      );
    }

    const settings = await getAppSettings();

    const created = await prisma.$transaction(async (tx) => {
      const maxNo = await tx.product.aggregate({ _max: { productNo: true } });
      const nextNo = (maxNo._max.productNo ?? 0) + 1;
      const buying = new Prisma.Decimal(buyingPrice);
      const product = await tx.product.create({
        data: {
          productNo: nextNo,
          name: data.name,
          code,
          categoryId: data.categoryId,
          description: emptyToNull(data.description),
          garmentInfo: emptyToNull(data.garmentInfo),
          variants: {
            create: {
              size,
              color,
              sku,
              buyingPrice: buying,
              totalCostCached: buying,
              materialCostCached: buying,
              sellingPrice: new Prisma.Decimal(sellingPrice),
              laborCostPerUnit: new Prisma.Decimal(0),
              overheadPercent: new Prisma.Decimal(0),
            },
          },
        },
        include: { variants: true },
      });

      const variant = product.variants[0];
      if (variant) {
        await recordInitialPrices(tx, {
          variantId: variant.id,
          sellingPrice,
          buyingPrice,
          changedById: session.user.id,
          source: "product_create",
        });
      }
      if (variant && openingQuantity > 0 && openingBranchId) {
        await adjustFinishedGoodsWithMovement(tx, {
          variantId: variant.id,
          branchId: openingBranchId,
          delta: openingQuantity,
          type: "RESTOCK_MANUAL",
          note: "Opening stock on product create",
          createdById: session.user.id,
          defaultReorderAt: settings.defaultFinishedGoodsReorderAt,
        });
      }

      return product;
    });

    if (!canPrice) {
      await createNotificationForAdmins({
        title: "Product awaiting HQ price",
        body: `${created.name} (${created.code}) was registered by ${
          session.user.name ?? "a shop"
        } and cannot be sold until it is priced.`,
        href: `/products/${created.id}`,
      });
    }

    revalidatePath("/products");
    revalidatePath("/shops/stock");
    revalidatePath("/shops/restock");
    revalidatePath("/central");
    return recordActionResult(
      {
        success: true,
        id: created.id,
        productId: created.id,
      },
      {
        action: "CREATE",
        entityType: "Product",
        entityId: created.id,
        title: `Product created · ${created.code}`,
        successMessage: `${created.name} (${created.code}) added to catalog${
          openingQuantity > 0 ? ` · opening stock +${openingQuantity}` : ""
        }`,
        href: `/products/${created.id}`,
        branchId: openingBranchId ?? session.user.branch?.id,
        userId: session.user.id,
      },
    );
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return recordActionResult(
        {
          success: false,
          error: "Code, SKU, or size/color already exists.",
        },
        {
          action: "CREATE",
          entityType: "Product",
          title: `Create product ${code}`,
        },
      );
    }
    return recordActionResult(
      {
        success: false,
        error:
          error instanceof Error ? error.message : "Could not create product.",
      },
      {
        action: "CREATE",
        entityType: "Product",
        title: `Create product ${code}`,
      },
    );
  }
}

export async function updateProduct(
  id: string,
  input: ProductInput,
): Promise<ActionResult> {
  const auth = await authorize("products.manage");
  if (!auth.ok) return { success: false, error: auth.error };
  const parsed = productSchema.safeParse(input);
  if (!parsed.success) {
    return recordActionResult(
      { success: false, error: parsed.error.issues[0]?.message },
      {
        action: "UPDATE",
        entityType: "Product",
        entityId: id,
        title: "Update product",
        href: `/products/${id}`,
      },
    );
  }

  try {
    const code = parsed.data.code.trim().toUpperCase();
    const clash = await prisma.product.findFirst({
      where: {
        code: { equals: code, mode: "insensitive" },
        isActive: true,
        NOT: { id },
      },
    });
    if (clash) {
      return recordActionResult(
        { success: false, error: "Product code already exists." },
        {
          action: "UPDATE",
          entityType: "Product",
          entityId: id,
          title: "Update product",
          href: `/products/${id}`,
        },
      );
    }

    await prisma.product.update({
      where: { id },
      data: {
        name: parsed.data.name,
        code,
        categoryId: parsed.data.categoryId,
        description: emptyToNull(parsed.data.description),
        garmentInfo: emptyToNull(parsed.data.garmentInfo),
      },
    });
  } catch {
    return recordActionResult(
      { success: false, error: "Product not found." },
      {
        action: "UPDATE",
        entityType: "Product",
        entityId: id,
        title: "Update product",
        href: `/products/${id}`,
      },
    );
  }

  revalidatePath("/products");
  revalidatePath(`/products/${id}`);
  return recordActionResult(
    { success: true, id },
    {
      action: "UPDATE",
      entityType: "Product",
      entityId: id,
      title: `Product updated · ${parsed.data.code.trim().toUpperCase()}`,
      successMessage: `${parsed.data.name} details saved`,
      href: `/products/${id}`,
    },
  );
}

export async function addProductVariant(
  productId: string,
  input: VariantInput | ShopVariantInput,
): Promise<ActionResult> {
  const auth = await authorize("products.create");
  if (!auth.ok) return { success: false, error: auth.error };
  const session = auth.session;
  const canPrice = roleHasPermission(session.user.role.name, "pricing.manage");
  const parsed = canPrice
    ? variantSchema.safeParse(input)
    : shopVariantSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message };
  }

  try {
    const size = normalizeVariantAttr(parsed.data.size);
    const color = normalizeVariantAttr(parsed.data.color);
    const buyingPriceNum = canPrice
      ? Number(
          "buyingPrice" in parsed.data && parsed.data.buyingPrice != null
            ? parsed.data.buyingPrice
            : 0,
        )
      : 0;
    const sellingPriceNum = canPrice ? Number(parsed.data.sellingPrice ?? 0) : 0;
    const buying = new Prisma.Decimal(buyingPriceNum);
    const variant = await prisma.$transaction(async (tx) => {
      const created = await tx.productVariant.create({
        data: {
          productId,
          size,
          color,
          sku: parsed.data.sku,
          buyingPrice: buying,
          totalCostCached: buying,
          materialCostCached: buying,
          sellingPrice: new Prisma.Decimal(sellingPriceNum),
          laborCostPerUnit: new Prisma.Decimal(0),
          overheadPercent: new Prisma.Decimal(0),
        },
      });
      await recordInitialPrices(tx, {
        variantId: created.id,
        sellingPrice: sellingPriceNum,
        buyingPrice: buyingPriceNum,
        changedById: session.user.id,
        source: "variant_create",
      });
      return created;
    });

    revalidatePath(`/products/${productId}`);
    revalidatePath("/products");
    return { success: true, id: variant.id, productId };
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return {
        success: false,
        error: "SKU or size/color combination already exists.",
      };
    }
    return { success: false, error: "Could not add variant." };
  }
}

export async function updateProductVariant(
  variantId: string,
  input: VariantInput | ShopVariantInput,
): Promise<ActionResult> {
  const auth = await authorize("products.manage");
  if (!auth.ok) return { success: false, error: auth.error };
  const session = auth.session;
  const canPrice = roleHasPermission(session.user.role.name, "pricing.manage");
  const parsed = canPrice
    ? variantSchema.safeParse(input)
    : shopVariantSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message };
  }

  try {
    const variant = await prisma.$transaction(async (tx) => {
      const existing = await tx.productVariant.findUnique({
        where: { id: variantId },
      });
      if (!existing) throw new Error("not found");

      const updated = await tx.productVariant.update({
        where: { id: variantId },
        data: {
          size: normalizeVariantAttr(parsed.data.size),
          color: normalizeVariantAttr(parsed.data.color),
          sku: parsed.data.sku,
        },
      });

      if (canPrice && "buyingPrice" in parsed.data) {
        const buying = new Prisma.Decimal(Number(parsed.data.buyingPrice ?? 0));
        await applyVariantPriceChange(tx, {
          variantId,
          sellingPrice: Number(parsed.data.sellingPrice ?? 0),
          buyingPrice: buying,
          changedById: session.user.id,
          source: "manual",
          extraData: { totalCostCached: buying, materialCostCached: buying },
        });
        if ((await tx.billOfMaterial.count({ where: { variantId } })) > 0) {
          await recomputeVariantCosts(tx, variantId);
        }
      }
      return updated;
    });

    revalidatePath(`/products/${variant.productId}`);
    revalidatePath(`/products/${variant.productId}/variants/${variantId}`);
    revalidatePath(
      `/products/${variant.productId}/variants/${variantId}/pricing`,
    );
    return { success: true, id: variantId, productId: variant.productId };
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return {
        success: false,
        error: "SKU or size/color combination already exists.",
      };
    }
    return { success: false, error: "Variant not found." };
  }
}

export async function upsertBomLine(
  variantId: string,
  input: BomLineInput,
): Promise<ActionResult> {
  const auth = await authorize("factory.manage");
  if (!auth.ok) return { success: false, error: auth.error };
  const parsed = bomLineSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message };
  }

  try {
    const variant = await prisma.$transaction(async (tx) => {
      const existing = await tx.productVariant.findUnique({
        where: { id: variantId },
      });
      if (!existing) {
        throw new Error("Variant not found.");
      }

      await tx.billOfMaterial.upsert({
        where: {
          variantId_rawMaterialId: {
            variantId,
            rawMaterialId: parsed.data.rawMaterialId,
          },
        },
        update: {
          quantityPerUnit: new Prisma.Decimal(parsed.data.quantityPerUnit),
        },
        create: {
          variantId,
          rawMaterialId: parsed.data.rawMaterialId,
          quantityPerUnit: new Prisma.Decimal(parsed.data.quantityPerUnit),
        },
      });

      await recomputeVariantCosts(tx, variantId);
      return existing;
    });

    revalidatePath(`/products/${variant.productId}`);
    revalidatePath(`/products/${variant.productId}/variants/${variantId}`);
    revalidatePath(
      `/products/${variant.productId}/variants/${variantId}/pricing`,
    );
    return { success: true, id: variantId, productId: variant.productId };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Could not save BOM line.",
    };
  }
}

export async function removeBomLine(
  variantId: string,
  bomLineId: string,
): Promise<ActionResult> {
  const auth = await authorize("factory.manage");
  if (!auth.ok) return { success: false, error: auth.error };
  try {
    const variant = await prisma.$transaction(async (tx) => {
      const existing = await tx.productVariant.findUnique({
        where: { id: variantId },
      });
      if (!existing) {
        throw new Error("Variant not found.");
      }

      await tx.billOfMaterial.delete({ where: { id: bomLineId, variantId } });
      await recomputeVariantCosts(tx, variantId);
      return existing;
    });

    revalidatePath(`/products/${variant.productId}`);
    revalidatePath(`/products/${variant.productId}/variants/${variantId}`);
    revalidatePath(
      `/products/${variant.productId}/variants/${variantId}/pricing`,
    );
    return { success: true, id: variantId, productId: variant.productId };
  } catch {
    return { success: false, error: "Could not remove BOM line." };
  }
}

export async function refreshVariantCost(
  variantId: string,
): Promise<ActionResult> {
  const auth = await authorize("pricing.manage");
  if (!auth.ok) return { success: false, error: auth.error };
  try {
    const variant = await prisma.$transaction(async (tx) => {
      const existing = await tx.productVariant.findUnique({
        where: { id: variantId },
      });
      if (!existing) {
        throw new Error("Variant not found.");
      }
      await recomputeVariantCosts(tx, variantId);
      return existing;
    });

    revalidatePath(`/products/${variant.productId}`);
    revalidatePath(`/products/${variant.productId}/variants/${variantId}`);
    revalidatePath(
      `/products/${variant.productId}/variants/${variantId}/pricing`,
    );
    revalidatePath("/products");
    return { success: true, id: variantId, productId: variant.productId };
  } catch {
    return { success: false, error: "Could not refresh cost." };
  }
}

export async function updateVariantPricing(
  variantId: string,
  input: PricingInput,
): Promise<ActionResult> {
  const auth = await authorize("pricing.manage");
  if (!auth.ok) return { success: false, error: auth.error };
  const session = auth.session;
  const parsed = pricingSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message };
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const breakdown = await recomputeVariantCosts(tx, variantId);
      const variant = await tx.productVariant.findUnique({
        where: { id: variantId },
      });
      if (!variant) {
        throw new Error("Variant not found.");
      }

      const costBase =
        parsed.data.buyingPrice !== undefined
          ? parsed.data.buyingPrice
          : Number(variant.buyingPrice.toString()) || breakdown.totalCost;
      const newPrice =
        parsed.data.mode === "margin"
          ? sellingPriceFromMargin(
              costBase,
              parsed.data.marginPercent ?? 0,
            )
          : parsed.data.sellingPrice ?? 0;

      await applyVariantPriceChange(tx, {
        variantId,
        sellingPrice: newPrice,
        buyingPrice: parsed.data.buyingPrice ?? null,
        changedById: session.user.id,
        source: parsed.data.mode === "margin" ? "margin_tool" : "manual",
        reason: parsed.data.reason ?? null,
        extraData:
          parsed.data.buyingPrice !== undefined
            ? { totalCostCached: new Prisma.Decimal(parsed.data.buyingPrice) }
            : undefined,
      });

      return variant;
    });

    revalidatePath(`/products/${result.productId}`);
    revalidatePath(`/products/${result.productId}/variants/${variantId}`);
    revalidatePath(
      `/products/${result.productId}/variants/${variantId}/pricing`,
    );
    revalidatePath("/products");
    return { success: true, id: variantId, productId: result.productId };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Could not update pricing.",
    };
  }
}

export async function setProductActive(
  id: string,
  isActive: boolean,
): Promise<ActionResult> {
  const auth = await authorize("products.manage");
  if (!auth.ok) return { success: false, error: auth.error };
  try {
    const product = await prisma.product.findUnique({
      where: { id },
      select: { id: true, name: true, code: true },
    });
    if (!product) {
      return recordActionResult(
        { success: false, error: "Product not found." },
        {
          action: isActive ? "ACTIVATE" : "DEACTIVATE",
          entityType: "Product",
          entityId: id,
          title: isActive ? "Activate product" : "Deactivate product",
        },
      );
    }

    await prisma.$transaction(async (tx) => {
      await tx.product.update({
        where: { id },
        data: { isActive },
      });
      await tx.productVariant.updateMany({
        where: { productId: id },
        data: { isActive },
      });
    });
    revalidatePath("/products");
    revalidatePath(`/products/${id}`);
    return recordActionResult(
      { success: true, id },
      {
        action: isActive ? "ACTIVATE" : "DEACTIVATE",
        entityType: "Product",
        entityId: id,
        title: isActive
          ? `Product activated · ${product.code}`
          : `Product cancelled · ${product.code}`,
        successMessage: `${product.name} is now ${isActive ? "active" : "inactive"}`,
        href: `/products/${id}`,
      },
    );
  } catch {
    return recordActionResult(
      { success: false, error: "Product not found." },
      {
        action: isActive ? "ACTIVATE" : "DEACTIVATE",
        entityType: "Product",
        entityId: id,
        title: isActive ? "Activate product" : "Deactivate product",
      },
    );
  }
}

/**
 * Permanently remove a product when it has no sales/stock history.
 * Otherwise refuse — use cancel (deactivate) instead.
 */
export async function deleteProduct(id: string): Promise<ActionResult> {
  const auth = await authorize("products.manage");
  if (!auth.ok) return { success: false, error: auth.error };

  const product = await prisma.product.findUnique({
    where: { id },
    include: {
      variants: {
        select: {
          id: true,
          _count: {
            select: {
              saleItems: true,
              stockMovements: true,
              productionOrders: true,
              shopOrderLines: true,
              stockTransfers: true,
            },
          },
          finishedGoods: { select: { quantity: true } },
        },
      },
    },
  });

  if (!product) {
    return recordActionResult(
      { success: false, error: "Product not found." },
      {
        action: "DELETE",
        entityType: "Product",
        entityId: id,
        title: "Delete product",
      },
    );
  }

  const blocked = product.variants.some((v) => {
    const counts = v._count;
    const hasStock = v.finishedGoods.some((fg) => fg.quantity > 0);
    return (
      hasStock ||
      counts.saleItems > 0 ||
      counts.stockMovements > 0 ||
      counts.productionOrders > 0 ||
      counts.shopOrderLines > 0 ||
      counts.stockTransfers > 0
    );
  });

  if (blocked) {
    return recordActionResult(
      {
        success: false,
        error:
          "This product has stock, sales, or history. Use Cancel to remove it from the catalog instead of Delete.",
      },
      {
        action: "DELETE",
        entityType: "Product",
        entityId: id,
        title: `Delete product · ${product.code}`,
        href: `/products/${id}`,
      },
    );
  }

  try {
    // Clear zero stock rows and child rows that block cascade.
    await prisma.$transaction(async (tx) => {
      const variantIds = product.variants.map((v) => v.id);
      if (variantIds.length > 0) {
        await tx.finishedGoodsStock.deleteMany({
          where: { variantId: { in: variantIds } },
        });
        await tx.billOfMaterial.deleteMany({
          where: { variantId: { in: variantIds } },
        });
        await tx.priceHistory.deleteMany({
          where: { variantId: { in: variantIds } },
        });
      }
      await tx.product.delete({ where: { id } });
    });

    revalidatePath("/products");
    revalidatePath("/central");
    return recordActionResult(
      { success: true, id },
      {
        action: "DELETE",
        entityType: "Product",
        entityId: id,
        title: `Product deleted · ${product.code}`,
        successMessage: `${product.name} permanently removed from catalog`,
      },
    );
  } catch {
    return recordActionResult(
      {
        success: false,
        error:
          "Could not delete product. Cancel it instead, or remove linked stock first.",
      },
      {
        action: "DELETE",
        entityType: "Product",
        entityId: id,
        title: `Delete product · ${product.code}`,
      },
    );
  }
}

export async function setVariantActive(
  id: string,
  isActive: boolean,
): Promise<ActionResult> {
  const auth = await authorize("products.manage");
  if (!auth.ok) return { success: false, error: auth.error };
  try {
    const variant = await prisma.productVariant.update({
      where: { id },
      data: { isActive },
    });
    revalidatePath("/products");
    revalidatePath(`/products/${variant.productId}`);
    return { success: true, id };
  } catch {
    return { success: false, error: "Variant not found." };
  }
}
