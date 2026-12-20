-- Phase 1: multi-shop user access, role model, HQ price history,
-- race-free document numbers, and duplicate-safe sales imports.
--
-- Order matters: user shop assignments are copied into UserBranchAccess
-- before User.branchId is dropped.

-- CreateEnum
CREATE TYPE "PriceType" AS ENUM ('SELLING', 'STANDARD_COST');

-- AlterEnum
ALTER TYPE "FinishedGoodsMovementType" ADD VALUE 'PRODUCTION_OUTPUT';

-- CreateTable
CREATE TABLE "UserBranchAccess" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserBranchAccess_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentCounter" (
    "key" TEXT NOT NULL,
    "value" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentCounter_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "UserBranchAccess_branchId_idx" ON "UserBranchAccess"("branchId");

-- CreateIndex
CREATE UNIQUE INDEX "UserBranchAccess_userId_branchId_key" ON "UserBranchAccess"("userId", "branchId");

-- AddForeignKey
ALTER TABLE "UserBranchAccess" ADD CONSTRAINT "UserBranchAccess_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserBranchAccess" ADD CONSTRAINT "UserBranchAccess_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Data: roles. Old shop logins used the role "Shop"; it becomes "Shop Manager"
-- (same permissions as before). "Manager" stays and is treated as Admin.
-- ---------------------------------------------------------------------------
UPDATE "Role" SET "name" = 'Shop Manager', "updatedAt" = CURRENT_TIMESTAMP
WHERE "name" = 'Shop'
  AND NOT EXISTS (SELECT 1 FROM "Role" WHERE "name" = 'Shop Manager');

INSERT INTO "Role" ("id", "name", "description", "createdAt", "updatedAt")
SELECT 'role_' || md5(r.name), r.name, r.description, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (VALUES
  ('Admin', 'System administrator — full access to every shop'),
  ('Accountant', 'Finance, expenses, payroll and reports across all shops'),
  ('Shop Manager', 'Runs assigned shops — sales, stock, staff, expenses'),
  ('Salesperson', 'Sells in assigned shops'),
  ('Stock Manager', 'Receives and manages stock in assigned shops')
) AS r(name, description)
WHERE NOT EXISTS (SELECT 1 FROM "Role" x WHERE x."name" = r.name);

-- ---------------------------------------------------------------------------
-- Data: each shop-role user keeps access to the shop they were assigned to.
-- Organisation-wide users (Admin/Manager/Accountant) see all shops and get
-- no rows (the old admin login was tied to the HQ branch only as a default).
-- ---------------------------------------------------------------------------
INSERT INTO "UserBranchAccess" ("id", "userId", "branchId", "createdAt")
SELECT 'uba_' || md5(u."id" || ':' || u."branchId"), u."id", u."branchId", CURRENT_TIMESTAMP
FROM "User" u
JOIN "Role" r ON r."id" = u."roleId"
WHERE u."branchId" IS NOT NULL
  AND r."name" NOT IN ('Admin', 'Manager', 'Accountant')
ON CONFLICT ("userId", "branchId") DO NOTHING;

-- DropForeignKey
ALTER TABLE "User" DROP CONSTRAINT "User_branchId_fkey";

-- AlterTable
ALTER TABLE "User" DROP COLUMN "branchId";

-- ---------------------------------------------------------------------------
-- Price history: existing rows are all selling-price changes.
-- ---------------------------------------------------------------------------
-- AlterTable
ALTER TABLE "PriceHistory" ADD COLUMN     "priceType" "PriceType" NOT NULL DEFAULT 'SELLING',
ADD COLUMN     "reason" TEXT,
ADD COLUMN     "source" TEXT;

-- CreateIndex
CREATE INDEX "PriceHistory_priceType_createdAt_idx" ON "PriceHistory"("priceType", "createdAt");

-- ---------------------------------------------------------------------------
-- Employee ↔ login link (optional, one login per employee).
-- ---------------------------------------------------------------------------
-- AlterTable
ALTER TABLE "Employee" ADD COLUMN     "userId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Employee_userId_key" ON "Employee"("userId");

-- AddForeignKey
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Sales: external receipt reference so the same import cannot be loaded twice.
-- Earlier imports stored it as receiptNumber "EXT-<ref>".
-- ---------------------------------------------------------------------------
-- AlterTable
ALTER TABLE "Sale" ADD COLUMN     "externalRef" TEXT;

UPDATE "Sale"
SET "externalRef" = substring("receiptNumber" FROM 5)
WHERE "receiptNumber" LIKE 'EXT-%'
  AND "isReturn" = false;

-- CreateIndex
CREATE INDEX "Sale_originalSaleId_idx" ON "Sale"("originalSaleId");

-- CreateIndex
CREATE UNIQUE INDEX "Sale_branchId_externalRef_key" ON "Sale"("branchId", "externalRef");

-- ---------------------------------------------------------------------------
-- Document counters start after the highest number already issued.
-- ---------------------------------------------------------------------------
INSERT INTO "DocumentCounter" ("key", "value", "updatedAt")
SELECT 'sale', COALESCE(MAX(substring("receiptNumber" FROM 5)::int), 0), CURRENT_TIMESTAMP
FROM "Sale" WHERE "receiptNumber" ~ '^RCP-[0-9]+$';

INSERT INTO "DocumentCounter" ("key", "value", "updatedAt")
SELECT 'sale_import', COALESCE(MAX(substring("receiptNumber" FROM 5)::int), 0), CURRENT_TIMESTAMP
FROM "Sale" WHERE "receiptNumber" ~ '^IMP-[0-9]+$';

INSERT INTO "DocumentCounter" ("key", "value", "updatedAt")
SELECT 'production_order', COALESCE(MAX(substring("orderNumber" FROM 4)::int), 0), CURRENT_TIMESTAMP
FROM "ProductionOrder" WHERE "orderNumber" ~ '^PO-[0-9]+$';

INSERT INTO "DocumentCounter" ("key", "value", "updatedAt")
SELECT 'shop_order', COALESCE(MAX(substring("orderNumber" FROM 4)::int), 0), CURRENT_TIMESTAMP
FROM "ShopStockOrder" WHERE "orderNumber" ~ '^SO-[0-9]+$';
