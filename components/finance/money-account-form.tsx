"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import {
  createMoneyAccount,
  setMoneyAccountActive,
  updateMoneyAccount,
} from "@/lib/actions/money";
import { MONEY_ACCOUNT_KINDS, moneyAccountKindLabels } from "@/lib/validations/money";
import { PAYMENT_METHODS, paymentMethodLabels } from "@/lib/validations/sales";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";

type Shop = { id: string; name: string };

export type MoneyAccountFormValues = {
  id: string;
  name: string;
  kind: (typeof MONEY_ACCOUNT_KINDS)[number];
  branchId: string | null;
  paymentMethod: (typeof PAYMENT_METHODS)[number] | null;
  accountNumber: string | null;
  openingBalance: number;
  openingDate: string;
  isActive: boolean;
};

export function MoneyAccountForm({
  shops,
  account,
  today,
}: {
  shops: Shop[];
  account?: MoneyAccountFormValues;
  today: string;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, setPending] = useState(false);

  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const fd = new FormData(form);
        setPending(true);
        setError(null);
        setSaved(false);
        const input = {
          name: String(fd.get("name") ?? ""),
          kind: String(fd.get("kind")) as MoneyAccountFormValues["kind"],
          branchId: String(fd.get("branchId") ?? "") || null,
          paymentMethod: (String(fd.get("paymentMethod") ?? "") || null) as MoneyAccountFormValues["paymentMethod"],
          accountNumber: String(fd.get("accountNumber") ?? ""),
          openingBalance: Number(fd.get("openingBalance")),
          openingDate: String(fd.get("openingDate") ?? ""),
        };
        const result = account
          ? await updateMoneyAccount(account.id, input)
          : await createMoneyAccount(input);
        setPending(false);
        if (!result.success) {
          setError(result.error ?? "Could not save.");
          return;
        }
        setSaved(true);
        if (!account) form.reset();
        router.refresh();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="name">Name</Label>
          <Input id="name" name="name" required defaultValue={account?.name} placeholder="Bole shop cash" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="kind">Type</Label>
          <Select id="kind" name="kind" defaultValue={account?.kind ?? "CASH"}>
            {MONEY_ACCOUNT_KINDS.map((k) => (
              <option key={k} value={k}>
                {moneyAccountKindLabels[k]}
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="branchId">Shop</Label>
          <Select id="branchId" name="branchId" defaultValue={account?.branchId ?? ""}>
            <option value="">Whole business</option>
            {shops.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="paymentMethod">Sale payments received here</Label>
          <Select id="paymentMethod" name="paymentMethod" defaultValue={account?.paymentMethod ?? ""}>
            <option value="">None</option>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {paymentMethodLabels[m]}
              </option>
            ))}
          </Select>
          <p className="text-xs text-muted">
            Payments by this method at the chosen shop (or at any shop, for the whole business)
          </p>
        </div>
        <div className="space-y-1">
          <Label htmlFor="accountNumber">Account number</Label>
          <Input id="accountNumber" name="accountNumber" defaultValue={account?.accountNumber ?? ""} placeholder="Optional" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label htmlFor="openingBalance">Opening balance</Label>
            <Input
              id="openingBalance"
              name="openingBalance"
              type="number"
              step="0.01"
              required
              defaultValue={account?.openingBalance ?? 0}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="openingDate">On date</Label>
            <Input
              id="openingDate"
              name="openingDate"
              type="date"
              required
              max={today}
              defaultValue={account?.openingDate ?? today}
            />
          </div>
        </div>
      </div>
      <p className="text-xs text-muted">
        The balance counts the opening balance plus everything from that date on.
      </p>
      {error && <p className="text-sm text-danger">{error}</p>}
      {saved && <p className="text-sm text-success">Saved.</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving..." : account ? "Save changes" : "Add account"}
        </Button>
        {account && (
          <Button
            type="button"
            variant="secondary"
            disabled={pending}
            onClick={async () => {
              setPending(true);
              setError(null);
              const result = await setMoneyAccountActive(account.id, !account.isActive);
              setPending(false);
              if (!result.success) setError(result.error ?? "Could not change.");
              else router.refresh();
            }}
          >
            {account.isActive ? "Close account" : "Reopen account"}
          </Button>
        )}
      </div>
    </form>
  );
}
