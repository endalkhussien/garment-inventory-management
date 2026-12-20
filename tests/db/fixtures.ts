import { getServerSession, type Session } from "next-auth";
import { vi } from "vitest";

import { prisma } from "@/lib/prisma";

let seq = 0;
export function uniq(prefix: string) {
  seq += 1;
  return `${prefix}${Date.now().toString(36)}${seq}`.toUpperCase();
}

export async function createShop(name = "Test shop") {
  return prisma.branch.create({
    data: { name: `${name} ${uniq("")}`, code: uniq("S"), isShop: true },
  });
}

export async function createUser(roleName: string, branchIds: string[] = []) {
  const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
  const handle = uniq("u").toLowerCase();
  return prisma.user.create({
    data: {
      email: `${handle}@test.local`,
      username: handle,
      name: handle,
      passwordHash: "not-used",
      roleId: role.id,
      branchAccess: { create: branchIds.map((branchId) => ({ branchId })) },
    },
    include: { role: true },
  });
}

export async function createVariant(prices: { sellingPrice: number; buyingPrice?: number }) {
  const sku = uniq("SKU");
  const product = await prisma.product.create({
    data: {
      name: `Shirt ${sku}`,
      variants: {
        create: {
          size: "M",
          color: "Blue",
          sku,
          sellingPrice: prices.sellingPrice,
          buyingPrice: prices.buyingPrice ?? 0,
        },
      },
    },
    include: { variants: true },
  });
  return product.variants[0];
}

export async function setStock(variantId: string, branchId: string, quantity: number) {
  return prisma.finishedGoodsStock.upsert({
    where: { variantId_branchId: { variantId, branchId } },
    update: { quantity },
    create: { variantId, branchId, quantity },
  });
}

export async function stockOf(variantId: string, branchId: string) {
  const row = await prisma.finishedGoodsStock.findUnique({
    where: { variantId_branchId: { variantId, branchId } },
  });
  return row?.quantity ?? 0;
}

type TestUser = Awaited<ReturnType<typeof createUser>>;

/** Make the mocked getServerSession return this user. */
export async function signInAs(user: TestUser, activeBranchId?: string) {
  const access = await prisma.userBranchAccess.findMany({
    where: { userId: user.id },
    include: { branch: true },
    orderBy: { branch: { name: "asc" } },
  });
  const branches = access.map((a) => ({
    id: a.branch.id,
    name: a.branch.name,
    code: a.branch.code,
  }));
  const branch =
    branches.find((b) => b.id === activeBranchId) ?? branches[0] ?? null;
  const session: Session = {
    expires: new Date(Date.now() + 3_600_000).toISOString(),
    sessionId: "",
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      username: user.username,
      role: { id: user.role.id, name: user.role.name },
      branch,
      branches,
    },
  };
  vi.mocked(getServerSession).mockResolvedValue(session);
  return session;
}
