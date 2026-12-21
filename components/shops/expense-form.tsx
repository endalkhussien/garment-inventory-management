"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";

import { commissionForPeriod, createExpense, type CommissionPreview } from "@/lib/actions/expenses";
import { formatEtb } from "@/lib/format";
import {
  expenseCategories,
  expenseCategoryLabels,
  expenseSchema,
  type ExpenseInput,
} from "@/lib/validations/expenses";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

type BranchOption = { id: string; name: string };
/** branchId null = business-wide account, usable by every shop. */
type AccountOption = { id: string; name: string; branchId: string | null };

export function ExpenseForm({
  branches,
  accounts,
  lockedBranchId,
  defaultBranchId,
  today,
  monthStart,
}: {
  branches: BranchOption[];
  accounts: AccountOption[];
  lockedBranchId?: string | null;
  defaultBranchId?: string;
  today: string;
  monthStart: string;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const [period, setPeriod] = useState({ from: monthStart, to: today });
  const [preview, setPreview] = useState<CommissionPreview | null>(null);
  const [calculating, setCalculating] = useState(false);

  const firstBranch = lockedBranchId ?? defaultBranchId ?? branches[0]?.id ?? "";
  const defaultAccount = (branchId: string) =>
    accounts.find((a) => a.branchId === branchId)?.id ?? "";

  const blank = (branchId: string): ExpenseInput => ({
    branchId,
    category: "RENT",
    title: "",
    amount: 0,
    expenseDate: today,
    note: "",
    moneyAccountId: defaultAccount(branchId),
  });

  const {
    register,
    handleSubmit,
    reset,
    watch,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<ExpenseInput>({
    resolver: zodResolver(expenseSchema),
    defaultValues: blank(firstBranch),
  });

  const branchId = watch("branchId");
  const category = watch("category");
  const accountChoices = accounts.filter((a) => a.branchId === null || a.branchId === branchId);

  const onSubmit = handleSubmit(async (values) => {
    setError(null);
    setOk(false);
    const result = await createExpense(values);
    if (!result.success) {
      setError(result.error ?? "Could not save.");
      return;
    }
    setOk(true);
    setPreview(null);
    reset(blank(values.branchId));
    router.refresh();
  });

  async function calculateCommission() {
    setCalculating(true);
    setError(null);
    const result = await commissionForPeriod({ branchId, ...period });
    setCalculating(false);
    if (!result.success) {
      setPreview(null);
      setError(result.error ?? "Could not calculate commission.");
      return;
    }
    setPreview(result);
    setValue("amount", result.total ?? 0, { shouldValidate: (result.total ?? 0) > 0 });
    setValue("title", `Sales commission ${period.from} to ${period.to}`);
    setValue(
      "note",
      [
        `Net sales ${formatEtb(result.netSales ?? 0)}, ${result.unitsSold ?? 0} units.`,
        ...(result.staff ?? []).map((s) => `${s.name} (${s.rate}): ${formatEtb(s.amount)}`),
      ].join("\n"),
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3">
      {!lockedBranchId && (
        <div className="space-y-1">
          <Label htmlFor="expense-shop">Shop</Label>
          <Select
            id="expense-shop"
            {...register("branchId", {
              onChange: (e) => {
                setValue("moneyAccountId", defaultAccount(e.target.value));
                setPreview(null);
              },
            })}
          >
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="expense-category">Category</Label>
          <Select id="expense-category" {...register("category", { onChange: () => setPreview(null) })}>
            {expenseCategories.map((c) => (
              <option key={c} value={c}>
                {expenseCategoryLabels[c]}
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="expense-date">Date</Label>
          <Input id="expense-date" type="date" max={today} {...register("expenseDate")} />
          {errors.expenseDate && <p className="text-xs text-danger">{errors.expenseDate.message}</p>}
        </div>
      </div>

      {category === "COMMISSION" && (
        <div className="space-y-2 rounded-lg border border-border p-3">
          <p className="text-xs text-muted">
            Work out commission from this shop&apos;s sales and each staff member&apos;s commission rate.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label htmlFor="commission-from">Sales from</Label>
              <Input
                id="commission-from"
                type="date"
                max={today}
                value={period.from}
                onChange={(e) => setPeriod((p) => ({ ...p, from: e.target.value }))}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="commission-to">to</Label>
              <Input
                id="commission-to"
                type="date"
                max={today}
                value={period.to}
                onChange={(e) => setPeriod((p) => ({ ...p, to: e.target.value }))}
              />
            </div>
          </div>
          <Button type="button" size="sm" variant="secondary" disabled={calculating} onClick={calculateCommission}>
            {calculating ? "Calculating..." : "Calculate from sales"}
          </Button>
          {preview?.success && (
            <div className="text-xs">
              {preview.staff && preview.staff.length > 0 ? (
                <ul className="space-y-0.5">
                  {preview.staff.map((s) => (
                    <li key={s.name} className="flex justify-between gap-2">
                      <span>
                        {s.name} <span className="text-muted">· {s.rate}</span>
                      </span>
                      <span className="tabular-nums">{formatEtb(s.amount)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted">No commission due: no staff with a commission rate, or no sales.</p>
              )}
            </div>
          )}
        </div>
      )}

      <div className="space-y-1">
        <Label htmlFor="expense-title">Title</Label>
        <Input id="expense-title" {...register("title")} placeholder="e.g. Shop rent December" />
        {errors.title && <p className="text-xs text-danger">{errors.title.message}</p>}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="expense-amount">Amount (ETB)</Label>
          <Input
            id="expense-amount"
            type="number"
            step="0.01"
            min="0"
            {...register("amount", { valueAsNumber: true })}
          />
          {errors.amount && <p className="text-xs text-danger">{errors.amount.message}</p>}
        </div>
        <div className="space-y-1">
          <Label htmlFor="expense-account">Paid from</Label>
          <Select id="expense-account" {...register("moneyAccountId")}>
            <option value="">Not from a tracked account</option>
            {accountChoices.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor="expense-note">Note</Label>
        <Textarea id="expense-note" rows={2} {...register("note")} />
      </div>
      {error && <p className="text-sm text-danger">{error}</p>}
      {ok && <p className="text-sm text-success">Expense saved.</p>}
      <Button type="submit" disabled={isSubmitting}>
        {isSubmitting ? "Saving..." : "Record expense"}
      </Button>
    </form>
  );
}
