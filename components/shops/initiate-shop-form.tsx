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
  const [name, setName] = useState("");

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
      <div>
        <h2 className="text-sm font-semibold">New shop</h2>
        <p className="mt-1 text-xs text-muted">
          Only a name is required. Code is filled for you — change it if you
          want. Add a login later from the shop page if needed.
        </p>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1">
          <Label>Shop name</Label>
          <Input
            name="name"
            required
            placeholder="Bole Retail Shop"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label>Code</Label>
          <Input
            name="code"
            required
            defaultValue={suggestedCode}
            placeholder="SHOP2"
          />
        </div>
        <div className="space-y-1 md:col-span-2">
          <Label>Address (optional)</Label>
          <Input name="address" placeholder="Bole Road, Addis Ababa" />
        </div>
      </div>

      <div className="space-y-3 rounded-lg border border-border p-4">
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1 rounded"
            checked={createLogin}
            onChange={(e) => setCreateLogin(e.target.checked)}
          />
          <span>
            <span className="font-medium">Also create shop login</span>
            <span className="block text-xs text-muted">
              Optional. You can add staff logins anytime from the shop detail
              page.
            </span>
          </span>
        </label>

        {createLogin && (
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1 md:col-span-2">
              <Label>Staff display name</Label>
              <Input
                name="staffName"
                required={createLogin}
                placeholder={name ? `${name} staff` : "Counter staff"}
                defaultValue={name ? `${name} staff` : undefined}
              />
            </div>
            <div className="space-y-1">
              <Label>Username</Label>
              <Input
                name="username"
                required={createLogin}
                autoComplete="off"
                placeholder="bole_shop"
              />
            </div>
            <div className="space-y-1">
              <Label>Temporary password</Label>
              <Input
                name="password"
                type="password"
                required={createLogin}
                minLength={8}
                autoComplete="new-password"
                placeholder="At least 8 characters"
              />
            </div>
          </div>
        )}
      </div>

      {error && <p className="text-sm text-danger">{error}</p>}

      <Button type="submit" disabled={pending}>
        {pending ? "Creating…" : "Create shop"}
      </Button>
    </form>
  );
}
