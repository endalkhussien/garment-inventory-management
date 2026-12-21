import type { LucideIcon } from "lucide-react";
import {
  Activity,
  Landmark,
  LayoutDashboard,
  Layers,
  Package,
  ReceiptText,
  RefreshCw,
  Settings,
  Shirt,
  ShoppingCart,
  Store,
  Upload,
  UserRound,
  Users,
  WalletCards,
  Warehouse,
} from "lucide-react";

import { canAccessPath } from "@/lib/permissions";

export type NavItem = {
  label: string;
  href: string;
  icon: LucideIcon;
};

export type NavSection = {
  title: string;
  items: NavItem[];
  /** Pinned to sidebar footer */
  footer?: boolean;
};

/**
 * One menu for every role. Each user sees only the entries their role's
 * permissions allow (the same rules middleware and server actions enforce).
 */
const allSections: NavSection[] = [
  {
    title: "Main",
    items: [
      { label: "Dashboard", href: "/", icon: LayoutDashboard },
      { label: "All-shop stock", href: "/central", icon: Warehouse },
      { label: "Finance", href: "/shops/finance", icon: WalletCards },
      { label: "Money", href: "/finance/money", icon: Landmark },
      { label: "Products", href: "/products", icon: Shirt },
      { label: "Activity", href: "/activity", icon: Activity },
      { label: "Shop Management", href: "/setup/shops", icon: Store },
    ],
  },
  {
    title: "Operations",
    items: [
      { label: "Stock", href: "/shops/stock", icon: Layers },
      { label: "Restock", href: "/shops/restock", icon: RefreshCw },
      { label: "Direct sale", href: "/sales", icon: ShoppingCart },
      { label: "Bulk sales", href: "/shops/sales", icon: Upload },
      { label: "Expenses", href: "/shops/expenses", icon: ReceiptText },
      { label: "Staff", href: "/shops/staff", icon: Users },
      { label: "Categories", href: "/setup/categories", icon: Package },
    ],
  },
  {
    title: "System",
    footer: true,
    items: [
      { label: "Users", href: "/users", icon: Users },
      { label: "Settings", href: "/setup/settings", icon: Settings },
      { label: "Account", href: "/account", icon: UserRound },
    ],
  },
];

export const ADD_PRODUCT_HREF = "/products/new";

export function getNavSectionsForRole(roleName?: string | null): NavSection[] {
  return allSections
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => canAccessPath(roleName, item.href)),
    }))
    .filter((section) => section.items.length > 0);
}
