-- F1: money accounts, money movements, VAT on each sale. Additive only.
-- CreateEnum
CREATE TYPE "MoneyAccountKind" AS ENUM ('CASH', 'BANK', 'MOBILE_MONEY');

-- CreateEnum
CREATE TYPE "MoneyEntryType" AS ENUM ('CAPITAL_IN', 'OWNER_DRAWING', 'OTHER_INCOME', 'TRANSFER');

-- AlterTable
ALTER TABLE "AppSetting" ADD COLUMN     "vatRatePercent" DECIMAL(5,2) NOT NULL DEFAULT 15,
ADD COLUMN     "vatRegistered" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "Sale" ADD COLUMN     "vatAmount" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "MoneyAccount" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "MoneyAccountKind" NOT NULL,
    "branchId" TEXT,
    "paymentMethod" "PaymentMethod",
    "accountNumber" TEXT,
    "openingBalance" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "openingDate" TIMESTAMP(3) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MoneyAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MoneyEntry" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "type" "MoneyEntryType" NOT NULL,
    "accountId" TEXT NOT NULL,
    "toAccountId" TEXT,
    "amount" DECIMAL(14,2) NOT NULL,
    "entryDate" TIMESTAMP(3) NOT NULL,
    "description" TEXT NOT NULL,
    "reference" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" TIMESTAMP(3),
    "voidReason" TEXT,
    "voidedById" TEXT,

    CONSTRAINT "MoneyEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MoneyAccount_name_key" ON "MoneyAccount"("name");

-- CreateIndex
CREATE INDEX "MoneyAccount_paymentMethod_branchId_idx" ON "MoneyAccount"("paymentMethod", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "MoneyEntry_number_key" ON "MoneyEntry"("number");

-- CreateIndex
CREATE INDEX "MoneyEntry_accountId_entryDate_idx" ON "MoneyEntry"("accountId", "entryDate");

-- CreateIndex
CREATE INDEX "MoneyEntry_toAccountId_entryDate_idx" ON "MoneyEntry"("toAccountId", "entryDate");

-- CreateIndex
CREATE INDEX "MoneyEntry_entryDate_idx" ON "MoneyEntry"("entryDate");

-- AddForeignKey
ALTER TABLE "MoneyAccount" ADD CONSTRAINT "MoneyAccount_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MoneyEntry" ADD CONSTRAINT "MoneyEntry_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "MoneyAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MoneyEntry" ADD CONSTRAINT "MoneyEntry_toAccountId_fkey" FOREIGN KEY ("toAccountId") REFERENCES "MoneyAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MoneyEntry" ADD CONSTRAINT "MoneyEntry_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MoneyEntry" ADD CONSTRAINT "MoneyEntry_voidedById_fkey" FOREIGN KEY ("voidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- A movement always has a positive amount; the type gives its direction.
ALTER TABLE "MoneyEntry" ADD CONSTRAINT "MoneyEntry_amount_positive" CHECK ("amount" > 0);

-- Transfers, and only transfers, name a different account to move money to.
ALTER TABLE "MoneyEntry" ADD CONSTRAINT "MoneyEntry_transfer_target" CHECK (
  ("type" = 'TRANSFER' AND "toAccountId" IS NOT NULL AND "toAccountId" <> "accountId")
  OR ("type" <> 'TRANSFER' AND "toAccountId" IS NULL)
);

-- Existing sales: selling prices include VAT at the default 15%.
UPDATE "Sale" SET "vatAmount" = ROUND("total" * 15 / 115, 2);
