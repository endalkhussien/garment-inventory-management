"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { createMoneyEntry } from "@/lib/actions/money";
import {
  MONEY_ENTRY_TYPES,
  moneyEntryTypeHints,
  moneyEntryTypeLabels,
  type MoneyEntryTypeName,
} from "@/lib/validations/money";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";

type Account = { id: string; name: string };

export function MoneyEntryForm({ accounts, today }: { accounts: Account[]; today: string }) {
  const router = useRouter();
  const [type, setType] = useState<MoneyEntryTypeName>("CAPITAL_IN");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  if (accounts.length === 0) {
    return <p className="text-sm text-muted">Add a money account first.</p>;
  }

  const isTransfer = type === "TRANSFER";
  const fromLabel = isTransfer
    ? "From account"
    : type === "OWNER_DRAWING"
      ? "Paid from"
      : "Received into";

  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const fd = new FormData(form);
        setPending(true);
        setError(null);
        setSaved(null);
        const result = await createMoneyEntry({
          type,
          accountId: String(fd.get("accountId") ?? ""),
          toAccountId: isTransfer ? String(fd.get("toAccountId") ?? "") : null,
          amount: Number(fd.get("amount")),
          entryDate: String(fd.get("entryDate") ?? ""),
          description: String(fd.get("description") ?? ""),
          reference: String(fd.get("reference") ?? ""),
        });
        setPending(false);
        if (!result.success) {
          setError(result.error ?? "Could not save.");
          return;
        }
        setSaved(`${moneyEntryTypeLabels[type]} recorded.`);
        (form.elements.namedItem("amount") as HTMLInputElement).value = "";
        (form.elements.namedItem("description") as HTMLInputElement).value = "";
        (form.elements.namedItem("reference") as HTMLInputElement).value = "";
        router.refresh();
      }}
    >
      <div className="space-y-1">
        <Label htmlFor="type">What happened</Label>
        <Select
          id="type"
          name="type"
          value={type}
          onChange={(e) => setType(e.target.value as MoneyEntryTypeName)}
        >
          {MONEY_ENTRY_TYPES.map((t) => (
            <option key={t} value={t}>
              {moneyEntryTypeLabels[t]}
            </option>
          ))}
        </Select>
        <p className="text-xs text-muted">{moneyEntryTypeHints[type]}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="accountId">{fromLabel}</Label>
          <Select id="accountId" name="accountId">
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </div>
        {isTransfer && (
          <div className="space-y-1">
            <Label htmlFor="toAccountId">To account</Label>
            <Select id="toAccountId" name="toAccountId" defaultValue={accounts[1]?.id ?? ""}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </div>
        )}
        <div className="space-y-1">
          <Label htmlFor="amount">Amount</Label>
          <Input id="amount" name="amount" type="number" step="0.01" min="0.01" required />
        </div>
        <div className="space-y-1">
          <Label htmlFor="entryDate">Date</Label>
          <Input id="entryDate" name="entryDate" type="date" required max={today} defaultValue={today} />
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor="description">Description</Label>
        <Input id="description" name="description" required maxLength={200} placeholder="e.g. Cash deposited at CBE" />
      </div>
      <div className="space-y-1">
        <Label htmlFor="reference">Reference</Label>
        <Input id="reference" name="reference" maxLength={80} placeholder="Receipt or slip number (optional)" />
      </div>
      {error && <p className="text-sm text-danger">{error}</p>}
      {saved && <p className="text-sm text-success">{saved}</p>}
      <Button type="submit" disabled={pending}>
        {pending ? "Saving..." : "Record"}
      </Button>
    </form>
  );
}
