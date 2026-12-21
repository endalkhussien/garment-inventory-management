"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { voidMoneyEntry } from "@/lib/actions/money";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function VoidMoneyEntryButton({ id, number }: { id: string; number: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  if (!open) {
    return (
      <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(true)}>
        Void
      </Button>
    );
  }

  return (
    <div className="flex min-w-[220px] flex-col gap-1">
      <Input
        autoFocus
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder={`Why void ${number}?`}
        aria-label={`Reason for voiding ${number}`}
      />
      <div className="flex gap-1">
        <Button
          type="button"
          size="sm"
          disabled={pending || reason.trim().length < 3}
          onClick={async () => {
            setPending(true);
            setError(null);
            const result = await voidMoneyEntry({ id, reason });
            setPending(false);
            if (!result.success) {
              setError(result.error ?? "Could not void.");
              return;
            }
            setOpen(false);
            router.refresh();
          }}
        >
          {pending ? "Voiding..." : "Confirm void"}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  );
}
