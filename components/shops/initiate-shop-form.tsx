"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { initiateShop } from "@/lib/actions/shops";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function InitiateShopForm({ suggestedCode }: { suggestedCode: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [createLogin, setCreateLogin] = useState(false);

  return (
    <form
      className="space-y-6"
      onSubmit={async (e) => {
        e.preventDefault();
        setPending(true);
        setError(null);
        const fd = new FormData(e.currentTarget);
        const result = await initiateShop({
          name: String(fd.get("name") ?? ""),
          code: String(fd.get("code") ?? ""),
          address: String(fd.get("address") ?? ""),
          createLogin,
          staffName: String(fd.get("staffName") ?? ""),
          username: String(fd.get("username") ?? ""),
          password: String(fd.get("password") ?? ""),
        });
        setPending(false);
        if (!result.success || !result.id) {
          setError(result.error ?? "Failed");
          return;
        }
        router.push(`/setup/shops/${result.id}`);
        router.refresh();
      }}
    >
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1">
          <Label>Name</Label>
          <Input name="name" required placeholder="Shop name" autoFocus />
        </div>
        <div className="space-y-1">
          <Label>Code</Label>
          <Input name="code" required defaultValue={suggestedCode} />
        </div>
        <div className="space-y-1 md:col-span-2">
          <Label>Address</Label>
          <Input name="address" placeholder="Optional" />
        </div>
      </div>

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="rounded"
          checked={createLogin}
          onChange={(e) => setCreateLogin(e.target.checked)}
        />
        <span>Create login</span>
      </label>

      {createLogin && (
        <div className="grid gap-3 md:grid-cols-2">
          <div className="space-y-1 md:col-span-2">
            <Label>Staff name</Label>
            <Input name="staffName" required={createLogin} />
          </div>
          <div className="space-y-1">
            <Label>Username</Label>
            <Input
              name="username"
              required={createLogin}
              autoComplete="off"
            />
          </div>
          <div className="space-y-1">
            <Label>Password</Label>
            <Input
              name="password"
              type="password"
              required={createLogin}
              minLength={8}
              autoComplete="new-password"
            />
          </div>
        </div>
      )}

      {error && <p className="text-sm text-danger">{error}</p>}

      <Button type="submit" disabled={pending}>
        {pending ? "Creating…" : "Create"}
      </Button>
    </form>
  );
}
