"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { signOutMyOtherSessions, signOutMySession } from "@/lib/actions/account";

export type SessionRow = {
  id: string;
  device: string;
  ipAddress: string | null;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
};

const fmt = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function SessionList({ sessions }: { sessions: SessionRow[] }) {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const others = sessions.filter((s) => !s.current).length;

  async function run(key: string, action: () => Promise<{ success: boolean; error?: string }>) {
    setPending(key);
    setError(null);
    const result = await action();
    setPending(null);
    if (!result.success) {
      setError(result.error ?? "Failed");
      return;
    }
    router.refresh();
  }

  return (
    <div className="space-y-3">
      <ul className="divide-y divide-border rounded-lg border border-border">
        {sessions.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
            <div className="min-w-0">
              <p className="font-medium">
                {s.device}
                {s.current ? (
                  <span className="ml-2 rounded bg-[var(--surface-container)] px-1.5 py-0.5 text-xs text-muted">
                    This device
                  </span>
                ) : null}
              </p>
              <p className="text-xs text-muted">
                {s.ipAddress ?? "Unknown address"} · signed in {fmt(s.createdAt)} · last active{" "}
                {fmt(s.lastSeenAt)}
              </p>
            </div>
            {!s.current ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={pending !== null}
                onClick={() => run(s.id, () => signOutMySession(s.id))}
              >
                {pending === s.id ? "Signing out…" : "Sign out"}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      {others > 0 ? (
        <Button
          size="sm"
          variant="danger"
          disabled={pending !== null}
          onClick={() => run("all", signOutMyOtherSessions)}
        >
          {pending === "all" ? "Signing out…" : "Sign out all other devices"}
        </Button>
      ) : (
        <p className="text-xs text-muted">You are not signed in anywhere else.</p>
      )}
    </div>
  );
}
