import { z } from "zod";

/** Main shop expense categories first, then the older detailed ones. */
export const expenseCategories = [
  "RENT",
  "SALARIES",
  "COMMISSION",
  "PETTY_CASH",
  "LABOR",
  "OTHER",
  "UTILITIES",
  "TRANSPORT",
  "MARKETING",
  "PACKAGING",
  "MAINTENANCE",
  "SUPPLIES",
] as const;

export type ExpenseCategoryName = (typeof expenseCategories)[number];

export const expenseCategoryLabels: Record<ExpenseCategoryName, string> = {
  RENT: "House rent",
  SALARIES: "Employee salaries",
  COMMISSION: "Sales commission",
  PETTY_CASH: "Petty cash & miscellaneous",
  LABOR: "Labour",
  OTHER: "Other operational",
  UTILITIES: "Utilities",
  TRANSPORT: "Transport",
  MARKETING: "Marketing",
  PACKAGING: "Packaging",
  MAINTENANCE: "Maintenance",
  SUPPLIES: "Supplies",
};

/** Categories that are staff cost (used so staff estimates are not counted twice). */
export const STAFF_EXPENSE_CATEGORIES: ExpenseCategoryName[] = ["SALARIES", "COMMISSION"];

const dateKey = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date");

const optionalId = z
  .string()
  .trim()
  .optional()
  .nullable()
  .transform((v) => (v ? v : null));

export const expenseSchema = z.object({
  branchId: z.string().min(1, "Shop is required"),
  category: z.enum(expenseCategories),
  title: z.string().trim().min(1, "Title is required").max(120, "Keep the title under 120 characters"),
  amount: z
    .number({ error: "Enter a valid amount" })
    .finite("Enter a valid amount")
    .positive("Amount must be greater than 0"),
  expenseDate: dateKey,
  note: z.string().trim().max(500).optional().nullable(),
  moneyAccountId: optionalId,
});

export type ExpenseInput = z.input<typeof expenseSchema>;

export const voidExpenseSchema = z.object({
  id: z.string().min(1),
  reason: z.string().trim().min(3, "Give a reason (at least 3 characters)").max(200),
});

export const commissionPeriodSchema = z.object({
  branchId: z.string().min(1, "Select a shop"),
  from: dateKey,
  to: dateKey,
});
