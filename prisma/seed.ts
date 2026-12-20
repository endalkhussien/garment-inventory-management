/**
 * Minimal, re-runnable bootstrap — no demo products, materials, or sales.
 * Creates roles, default categories and settings, and a first admin login.
 *
 * Safe to run against an existing database: it never resets passwords,
 * reactivates closed shops, or overwrites settings changed in the app.
 * There is no central warehouse: shops are created from Shop Management.
 */
import "dotenv/config";
import { hash } from "bcryptjs";
import { Prisma, PrismaClient } from "@prisma/client";

const prisma = new PrismaClient({
  log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
});

async function withRetry<T>(label: string, fn: () => Promise<T>, attempts = 5): Promise<T> {
  let last: unknown;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (error) {
      last = error;
      const msg = error instanceof Error ? error.message : String(error);
      const unreachable =
        msg.includes("Can't reach database server") ||
        msg.includes("P1001") ||
        msg.includes("Timed out");
      if (!unreachable || i === attempts) throw error;
      const waitMs = i * 2000;
      console.warn(`${label}: DB unreachable (attempt ${i}/${attempts}), retrying in ${waitMs}ms…`);
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
  throw last;
}

const ROLE_DEFINITIONS = [
  { name: "Admin", description: "System administrator — full access to every shop" },
  { name: "Accountant", description: "Finance, expenses, payroll and reports across all shops" },
  { name: "Shop Manager", description: "Runs assigned shops — sales, stock, staff, expenses" },
  { name: "Salesperson", description: "Sells in assigned shops" },
  { name: "Stock Manager", description: "Receives and manages stock in assigned shops" },
] as const;

async function main() {
  // Wake Neon / confirm connectivity before writes
  await withRetry("seed connect", () => prisma.$queryRaw`SELECT 1`);

  // Older databases used "Shop" for shop logins: rename it in place.
  const legacyShop = await prisma.role.findUnique({ where: { name: "Shop" } });
  const shopManager = await prisma.role.findUnique({ where: { name: "Shop Manager" } });
  if (legacyShop && !shopManager) {
    await prisma.role.update({
      where: { id: legacyShop.id },
      data: { name: "Shop Manager" },
    });
  }

  for (const role of ROLE_DEFINITIONS) {
    await prisma.role.upsert({
      where: { name: role.name },
      update: { description: role.description },
      create: { name: role.name, description: role.description },
    });
  }
  const adminRole = await prisma.role.findUniqueOrThrow({ where: { name: "Admin" } });

  // Fixed garment categories
  for (const name of ["Male", "Ladies", "Kids"] as const) {
    await prisma.productCategory.upsert({
      where: { name },
      update: {},
      create: { name, isActive: true },
    });
  }

  // First shop only on a brand-new database.
  if ((await prisma.branch.count()) === 0) {
    await prisma.branch.create({
      data: {
        name: "Retail Shop 1",
        code: "SHOP1",
        address: "",
        isWarehouse: false,
        isShop: true,
      },
    });
  }

  // First admin login. An existing account is never modified, so re-running
  // the seed cannot reset a production password.
  const existingAdmin = await prisma.user.findUnique({
    where: { email: "admin@example.com" },
  });
  let createdAdmin = false;
  if (!existingAdmin) {
    const activeAdmins = await prisma.user.count({
      where: { isActive: true, role: { name: { in: ["Admin", "Manager"] } } },
    });
    if (activeAdmins === 0) {
      const password = process.env.SEED_ADMIN_PASSWORD || "admin123";
      await prisma.user.create({
        data: {
          email: "admin@example.com",
          username: "admin",
          name: "Admin",
          passwordHash: await hash(password, 12),
          roleId: adminRole.id,
        },
      });
      createdAdmin = true;
    }
  }

  // Backfill usernames for any users still missing one
  const missing = await prisma.user.findMany({ where: { username: null } });
  for (const u of missing) {
    const base = u.email.split("@")[0]?.replace(/[^a-zA-Z0-9._-]/g, "") || "user";
    let candidate = base.toLowerCase().slice(0, 28);
    let n = 0;
    while (
      await prisma.user.findFirst({
        where: { username: candidate, NOT: { id: u.id } },
      })
    ) {
      n += 1;
      candidate = `${base.slice(0, 24)}${n}`;
    }
    await prisma.user.update({
      where: { id: u.id },
      data: { username: candidate },
    });
  }

  await prisma.appSetting.upsert({
    where: { id: "default" },
    update: {},
    create: {
      id: "default",
      companyName: "Esset Inventory",
      companyTagline: "Ethiopia",
      currencyCode: "ETB",
      locale: "en-ET",
      largeStockOutThreshold: new Prisma.Decimal("50"),
      requirePriceOverrideApproval: false,
      defaultOverheadPercent: new Prisma.Decimal("10"),
      defaultMarginPercent: new Prisma.Decimal("30"),
      defaultFinishedGoodsReorderAt: 5,
      payrollDaysPerMonth: 30,
    },
  });

  console.log("Seed complete.");
  if (createdAdmin) {
    console.log("");
    console.log("Created first admin: admin (admin@example.com).");
    console.log(
      process.env.SEED_ADMIN_PASSWORD
        ? "Password: the value of SEED_ADMIN_PASSWORD."
        : "Password: admin123 — change it after signing in.",
    );
  } else {
    console.log("Existing admin accounts were left unchanged.");
  }
  console.log("Roles: Admin, Accountant (all shops) · Shop Manager, Salesperson, Stock Manager (assigned shops).");
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
