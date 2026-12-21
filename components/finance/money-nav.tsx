import Link from "next/link";

const TABS = [
  { href: "/finance/money", label: "Movements" },
  { href: "/finance/accounts", label: "Accounts" },
] as const;

export function MoneyNav({ active }: { active: (typeof TABS)[number]["href"] }) {
  return (
    <nav className="flex gap-2" aria-label="Money">
      {TABS.map((tab) => (
        <Link
          key={tab.href}
          href={tab.href}
          aria-current={tab.href === active ? "page" : undefined}
          className={`rounded-lg px-3 py-1.5 text-sm ${
            tab.href === active ? "bg-primary text-on-primary" : "bg-page text-muted"
          }`}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
