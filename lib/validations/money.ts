import { z } from "zod";

import { PAYMENT_METHODS } from "@/lib/validations/sales";

export const MONEY_ACCOUNT_KINDS = ["CASH", "BANK", "MOBILE_MONEY"] as const;
export const moneyAccountKindLabels: Record<(typeof MONEY_ACCOUNT_KINDS)[number], string> = {
  CASH: "Cash",
  BANK: "Bank",
  MOBILE_MONEY: "Mobile money",
};

export const MONEY_ENTRY_TYPES = [
  "CAPITAL_IN",
  "OWNER_DRAWING",
  "OTHER_INCOME",
  "TRANSFER",
] as const;
export type MoneyEntryTypeName = (typeof MONEY_ENTRY_TYPES)[number];

export const moneyEntryTypeLabels: Record<MoneyEntryTypeName, string> = {
  CAPITAL_IN: "Capital in",
  OWNER_DRAWING: "Owner drawing",
  OTHER_INCOME: "Other income",
  TRANSFER: "Transfer",
};

export const moneyEntryTypeHints: Record<MoneyEntryTypeName, string> = {
  CAPITAL_IN: "Money the owners put into the business",
  OWNER_DRAWING: "Money the owners take out for themselves",
  OTHER_INCOME: "Income that is not a sale (e.g. interest, rent received)",
  TRANSFER: "Move money between your own accounts (e.g. cash deposited to the bank)",
};

const dateKey = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date");

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));

const optionalId = z
  .string()
  .optional()
  .nullable()
  .transform((v) => (v ? v : null));

export const moneyAccountSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(60),
  kind: z.enum(MONEY_ACCOUNT_KINDS),
  branchId: optionalId,
  paymentMethod: z
    .enum(PAYMENT_METHODS)
    .optional()
    .nullable()
    .or(z.literal(""))
    .transform((v) => (v ? v : null)),
  accountNumber: optionalText(60),
  openingBalance: z
    .number({ error: "Enter the opening balance (0 if none)" })
    .finite()
    .min(-1_000_000_000_000)
    .max(1_000_000_000_000),
  openingDate: dateKey,
});
export type MoneyAccountInput = z.input<typeof moneyAccountSchema>;

export const moneyEntrySchema = z
  .object({
    type: z.enum(MONEY_ENTRY_TYPES),
    accountId: z.string().min(1, "Choose an account"),
    toAccountId: optionalId,
    amount: z
      .number({ error: "Enter an amount" })
      .positive("Amount must be greater than 0")
      .max(1_000_000_000_000),
    entryDate: dateKey,
    description: z.string().trim().min(1, "Say what this is for").max(200),
    reference: optionalText(80),
  })
  .superRefine((v, ctx) => {
    if (v.type === "TRANSFER") {
      if (!v.toAccountId) {
        ctx.addIssue({ code: "custom", path: ["toAccountId"], message: "Choose the account the money goes to" });
      } else if (v.toAccountId === v.accountId) {
        ctx.addIssue({ code: "custom", path: ["toAccountId"], message: "Choose two different accounts" });
      }
    }
  })
  .transform((v) => ({ ...v, toAccountId: v.type === "TRANSFER" ? v.toAccountId : null }));
export type MoneyEntryInput = z.input<typeof moneyEntrySchema>;

export const voidMoneyEntrySchema = z.object({
  id: z.string().min(1),
  reason: z.string().trim().min(3, "Say why this is being voided").max(200),
});
