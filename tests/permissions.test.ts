import type { Session } from "next-auth";
import { describe, expect, it } from "vitest";

import {
  canAccessPath,
  isOrgWideRole,
  normalizeRole,
  roleHasPermission,
} from "@/lib/permissions";
import { resolveActingBranch } from "@/lib/rbac";

describe("roles", () => {
  it("maps legacy role names", () => {
    expect(normalizeRole("Manager")).toBe("Admin");
    expect(normalizeRole("Shop")).toBe("Shop Manager");
    expect(normalizeRole("Nobody")).toBeNull();
  });

  it("gives only HQ roles price authority", () => {
    expect(roleHasPermission("Admin", "pricing.manage")).toBe(true);
    expect(roleHasPermission("Manager", "pricing.manage")).toBe(true);
    for (const role of ["Accountant", "Shop Manager", "Shop", "Salesperson", "Stock Manager"]) {
      expect(roleHasPermission(role, "pricing.manage")).toBe(false);
    }
  });

  it("keeps salespeople to selling", () => {
    expect(roleHasPermission("Salesperson", "sales.create")).toBe(true);
    expect(roleHasPermission("Salesperson", "sales.return")).toBe(false);
    expect(roleHasPermission("Salesperson", "sales.import")).toBe(false);
    expect(roleHasPermission("Salesperson", "stock.receive")).toBe(false);
  });

  it("treats Admin and Accountant as all-shop roles", () => {
    expect(isOrgWideRole("Admin")).toBe(true);
    expect(isOrgWideRole("Accountant")).toBe(true);
    expect(isOrgWideRole("Shop Manager")).toBe(false);
  });

  it("denies unknown roles everything", () => {
    expect(roleHasPermission("Intern", "dashboard.view")).toBe(false);
    expect(canAccessPath("Intern", "/")).toBe(false);
  });
});

describe("route access", () => {
  it("matches the role's permissions", () => {
    expect(canAccessPath("Salesperson", "/sales")).toBe(true);
    expect(canAccessPath("Salesperson", "/shops/finance")).toBe(false);
    expect(canAccessPath("Shop Manager", "/products/p1/variants/v1/pricing")).toBe(false);
    expect(canAccessPath("Admin", "/products/p1/variants/v1/pricing")).toBe(true);
    expect(canAccessPath("Accountant", "/shops/finance")).toBe(true);
    expect(canAccessPath("Accountant", "/users")).toBe(false);
    expect(canAccessPath("Stock Manager", "/shops/restock")).toBe(true);
    expect(canAccessPath("Stock Manager", "/shops/staff")).toBe(false);
    expect(canAccessPath("Salesperson", "/account")).toBe(true);
  });
});

function sessionFor(role: string, branchIds: string[], active?: string): Session {
  const branches = branchIds.map((id) => ({ id, name: id, code: id }));
  return {
    expires: "",
    sessionId: "",
    user: {
      id: "u1",
      role: { id: "r1", name: role },
      branches,
      branch: branches.find((b) => b.id === active) ?? branches[0] ?? null,
    },
  };
}

describe("resolveActingBranch", () => {
  it("lets a shop user act in any assigned shop", () => {
    const session = sessionFor("Shop Manager", ["A", "B"], "A");
    expect(resolveActingBranch(session, "B")).toEqual({ branchId: "B" });
    expect(resolveActingBranch(session, null)).toEqual({ branchId: "A" });
  });

  it("refuses a shop the user is not assigned to", () => {
    const session = sessionFor("Salesperson", ["A"]);
    expect(resolveActingBranch(session, "C").error).toMatch(/access/);
  });

  it("requires all-shop users to pick a shop", () => {
    const session = sessionFor("Admin", []);
    expect(resolveActingBranch(session, "X")).toEqual({ branchId: "X" });
    expect(resolveActingBranch(session, "").error).toBeTruthy();
  });
});
