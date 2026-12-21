import type { MoneyEntryType } from "@prisma/client";

import { businessDayKey, startOfBusinessDay, startOfBusinessDayKey } from "@/lib/business-time";
import type { MoneyHistoryFilter } from "@/lib/money";
import { MONEY_ENTRY_TYPES } from "@/lib/validations/money";

export type MoneyFilterParams = {
  from?: string;
  to?: string;
  account?: string;
  type?: string;
  voided?: string;
};

/** Movements-page filters from the URL; shared by the page and its export. */
export function parseMoneyFilters(params: MoneyFilterParams = {}): {
  filter: MoneyHistoryFilter;
  fromKey: string;
  toKey: string;
} {
  const todayKey = businessDayKey(new Date());
  const defaultFrom = businessDayKey(startOfBusinessDay(29));
  let fromKey = params.from && startOfBusinessDayKey(params.from) ? params.from : defaultFrom;
  let toKey = params.to && startOfBusinessDayKey(params.to) ? params.to : todayKey;
  if (fromKey > toKey) [fromKey, toKey] = [toKey, fromKey];

  const from = startOfBusinessDayKey(fromKey)!;
  // Inclusive "to" day: count up to the start of the next day.
  const toStart = startOfBusinessDayKey(toKey)!;
  const to = new Date(toStart.getTime() + 36 * 3600_000);
  const nextDay = startOfBusinessDayKey(businessDayKey(to))!;

  const type =
    params.type === "SALES" || (MONEY_ENTRY_TYPES as readonly string[]).includes(params.type ?? "")
      ? (params.type as MoneyEntryType | "SALES")
      : undefined;

  return {
    fromKey,
    toKey,
    filter: {
      from,
      to: nextDay,
      accountId: params.account || undefined,
      type,
      includeVoided: params.voided === "1",
    },
  };
}
