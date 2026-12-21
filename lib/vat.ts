import { Prisma } from "@prisma/client";

import type { AppSettings } from "@/lib/settings";

type Money = number | Prisma.Decimal;

/**
 * VAT contained in a VAT-inclusive amount, rounded to cents:
 * amount × rate / (100 + rate). Zero when the business is not VAT
 * registered. Works for negative amounts (returns) too.
 *
 * Saved on each sale when it is made, so a later rate change never
 * rewrites past sales.
 */
export function vatIncluded(
  amount: Money,
  settings: Pick<AppSettings, "vatRegistered" | "vatRatePercent">,
): Prisma.Decimal {
  const gross = amount instanceof Prisma.Decimal ? amount : new Prisma.Decimal(amount);
  if (!settings.vatRegistered || settings.vatRatePercent <= 0) {
    return new Prisma.Decimal(0);
  }
  const rate = new Prisma.Decimal(settings.vatRatePercent);
  return gross
    .mul(rate)
    .div(rate.add(100))
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}
