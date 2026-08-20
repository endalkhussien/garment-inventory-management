/**
 * Wipe transactional and catalog data for a clean start.
 * Keeps: roles, AppSetting, HQ warehouse branch, admin@example.com
 *
 * Run: npm run db:clean && npm run db:seed
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  console.log("Clearing all stock, sales, products, and shops…");

  await prisma.payrollLine.deleteMany();
  await prisma.payrollRun.deleteMany();
  await prisma.payment.deleteMany();
  await prisma.saleItem.deleteMany();
  await prisma.sale.deleteMany();
  await prisma.shopStockOrderLine.deleteMany();
  await prisma.shopStockOrder.deleteMany();
  await prisma.stockTransfer.deleteMany();
  await prisma.finishedGoodsMovement.deleteMany();
  await prisma.finishedGoodsStock.deleteMany();
  await prisma.productionWastage.deleteMany();
  await prisma.productionOutput.deleteMany();
  await prisma.materialLot.deleteMany();
  await prisma.productionOrder.deleteMany();
  await prisma.priceHistory.deleteMany();
  await prisma.billOfMaterial.deleteMany();
  await prisma.productVariant.deleteMany();
  await prisma.product.deleteMany();
  await prisma.stocktakeLine.deleteMany();
  await prisma.stocktakeSession.deleteMany();
  await prisma.rawMaterialTransfer.deleteMany();
  await prisma.rawMaterialStock.deleteMany();
  await prisma.stockMovement.deleteMany();
  await prisma.rawMaterial.deleteMany();
  await prisma.capitalAsset.deleteMany();
  await prisma.approval.deleteMany();
  await prisma.notification.deleteMany();
  await prisma.activityLog.deleteMany();
  await prisma.employee.deleteMany();
  await prisma.customer.deleteMany();
  await prisma.supplier.deleteMany();
  await prisma.materialCategory.deleteMany();
  await prisma.productCategory.deleteMany();
  await prisma.assetType.deleteMany();

  await prisma.user.deleteMany({
    where: { email: { not: "admin@example.com" } },
  });

  await prisma.branch.deleteMany({
    where: { code: { not: "HQ" } },
  });

  console.log("Cleared. Kept: roles, HQ, admin, settings.");
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
