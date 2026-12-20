import { z } from "zod";

import { ROLES } from "@/lib/permissions";
import { usernameSchema } from "@/lib/validations/auth";

/** Checkbox groups submit a string for one box, an array for several. */
export const branchIdsSchema = z.preprocess(
  (value) =>
    Array.isArray(value)
      ? value.filter((v) => typeof v === "string" && v.length > 0)
      : typeof value === "string" && value.length > 0
        ? [value]
        : [],
  z.array(z.string()),
);

export const SHOP_ROLE_NAMES = [
  ROLES.SHOP_MANAGER,
  ROLES.SALESPERSON,
  ROLES.STOCK_MANAGER,
] as const;

/** Shared password rules for create + reset. */
export const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .regex(/[A-Za-z]/, "Include a letter")
  .regex(/[0-9]/, "Include a number");

export const createUserSchema = z.object({
  name: z.string().trim().min(1, "Name is required"),
  username: usernameSchema,
  email: z
    .union([z.literal(""), z.string().trim().email("Valid email is required")])
    .optional(),
  password: passwordSchema,
  roleId: z.string().min(1, "Select a role"),
  /** Shops the user may work in (shop roles only). */
  branchIds: branchIdsSchema,
});

export const updateUserSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required"),
    username: usernameSchema,
    roleId: z.string().min(1, "Select a role"),
    branchIds: branchIdsSchema,
    isActive: z.enum(["true", "false"]),
    password: z.string().optional().or(z.literal("")),
  })
  .superRefine((data, ctx) => {
    const pwd = data.password?.trim() ?? "";
    if (pwd.length === 0) return;
    const parsed = passwordSchema.safeParse(pwd);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({
          code: "custom",
          message: issue.message,
          path: ["password"],
        });
      }
    }
  });

/** Create a login for a specific shop (admin only). */
export const shopLoginSchema = z.object({
  branchId: z.string().min(1, "Shop is required"),
  roleName: z.enum(SHOP_ROLE_NAMES),
  name: z.string().trim().min(1, "Display name is required"),
  username: usernameSchema,
  password: passwordSchema,
});

/** Update shop login identity / password (admin only). */
export const updateShopLoginSchema = z
  .object({
    name: z.string().trim().min(1, "Display name is required"),
    username: usernameSchema,
    isActive: z.enum(["true", "false"]),
    password: z.string().optional().or(z.literal("")),
  })
  .superRefine((data, ctx) => {
    const pwd = data.password?.trim() ?? "";
    if (pwd.length === 0) return;
    const parsed = passwordSchema.safeParse(pwd);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({
          code: "custom",
          message: issue.message,
          path: ["password"],
        });
      }
    }
  });

export type CreateUserInput = z.infer<typeof createUserSchema>;
export type CreateUserFormValues = z.input<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
export type UpdateUserFormValues = z.input<typeof updateUserSchema>;
export type UpdateUserPayload = Omit<UpdateUserInput, "isActive"> & {
  isActive: boolean;
};
export type ShopLoginInput = z.infer<typeof shopLoginSchema>;
export type UpdateShopLoginInput = z.infer<typeof updateShopLoginSchema>;
export type UpdateShopLoginPayload = Omit<UpdateShopLoginInput, "isActive"> & {
  isActive: boolean;
};

/** Internal email when admin only sets a username. */
export function emailFromUsername(username: string) {
  return `${username.toLowerCase()}@users.local`;
}
