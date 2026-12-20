import { describe, expect, it } from "vitest";

import {
  BUSINESS_TIME_ZONE,
  businessDayKey,
  businessDayKeys,
  startOfBusinessDay,
  startOfBusinessMonth,
} from "@/lib/business-time";

// Addis Ababa is UTC+3 all year.
describe.skipIf(BUSINESS_TIME_ZONE !== "Africa/Addis_Ababa")("business days", () => {
  const lateEvening = new Date("2026-12-20T22:00:00Z"); // 01:00 on Dec 21 in Addis

  it("starts the day at local midnight", () => {
    expect(startOfBusinessDay(0, lateEvening).toISOString()).toBe("2026-12-20T21:00:00.000Z");
    expect(startOfBusinessDay(1, lateEvening).toISOString()).toBe("2026-12-19T21:00:00.000Z");
    expect(startOfBusinessDay(29, lateEvening).toISOString()).toBe("2026-11-21T21:00:00.000Z");
  });

  it("starts the month at local midnight on the 1st", () => {
    expect(startOfBusinessMonth(new Date("2026-11-30T21:30:00Z")).toISOString()).toBe(
      "2026-11-30T21:00:00.000Z",
    );
  });

  it("labels instants with the local date", () => {
    expect(businessDayKey(lateEvening)).toBe("2026-12-21");
    expect(businessDayKey(new Date("2026-12-20T20:59:59Z"))).toBe("2026-12-20");
  });

  it("lists every day up to today", () => {
    expect(businessDayKeys(startOfBusinessDay(2, lateEvening), lateEvening)).toEqual([
      "2026-12-19",
      "2026-12-20",
      "2026-12-21",
    ]);
  });
});
