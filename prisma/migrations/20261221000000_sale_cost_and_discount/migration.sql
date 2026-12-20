-- Step 1: cost and discount saved on each sale line.

-- AlterTable
ALTER TABLE "Sale" ADD COLUMN     "discountTotal" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "SaleItem" ADD COLUMN     "discount" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "unitCost" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- Past sales did not record their cost. Use today's cost price as the best
-- available estimate so profit reports have a value for them.
UPDATE "SaleItem" AS si
SET "unitCost" = v."buyingPrice"
FROM "ProductVariant" AS v
WHERE v."id" = si."variantId";

-- CreateIndex
CREATE INDEX "SaleItem_saleId_idx" ON "SaleItem"("saleId");

-- CreateIndex
CREATE INDEX "SaleItem_variantId_idx" ON "SaleItem"("variantId");
