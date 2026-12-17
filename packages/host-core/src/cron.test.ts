import { describe, expect, it } from "vitest";

import { Cron } from "./cron.ts";

const next = (expression: string, after: string, zone: string) =>
  Cron.parse(expression).nextAfter(new Date(after), zone)?.toISOString();

describe("crons, as sf-jobs reads them", () => {
  it("fires on weekday mornings in Paris", () => {
    // Thursday 17 Dec 2026, 08:00 in Paris is 07:00 UTC.
    expect(next("0 8 * * 1-5", "2026-12-17T06:00:00Z", "Europe/Paris")).toBe(
      "2026-12-17T07:00:00.000Z",
    );
    expect(next("0 8 * * 1-5", "2026-12-17T07:00:00Z", "Europe/Paris")).toBe(
      "2026-12-18T07:00:00.000Z",
    );
    // Friday then Monday.
    expect(next("0 8 * * mon-fri", "2026-12-18T07:00:00Z", "Europe/Paris")).toBe(
      "2026-12-21T07:00:00.000Z",
    );
  });

  it("reads steps, lists, names and Sunday as 7", () => {
    expect(next("*/15 * * * *", "2026-12-17T09:07:30Z", "UTC")).toBe("2026-12-17T09:15:00.000Z");
    expect(next("0 0 1 jan,jul *", "2026-12-17T00:00:00Z", "UTC")).toBe("2027-01-01T00:00:00.000Z");
    expect(next("30 9 * * 0", "2026-12-17T00:00:00Z", "UTC")).toBe("2026-12-20T09:30:00.000Z");
    expect(next("30 9 * * 7", "2026-12-17T00:00:00Z", "UTC")).toBe("2026-12-20T09:30:00.000Z");
    expect(next("5/20 * * * *", "2026-12-17T09:30:00Z", "UTC")).toBe("2026-12-17T09:45:00.000Z");
  });

  it("follows clock changes", () => {
    // Paris skips 02:00-03:00 on 28 March 2027: 02:30 fires at 03:30 summer time.
    expect(next("30 2 * * *", "2027-03-27T12:00:00Z", "Europe/Paris")).toBe(
      "2027-03-28T01:30:00.000Z",
    );
    // 02:30 happens twice on 31 October 2027: it fires once, the first time.
    expect(next("30 2 * * *", "2027-10-30T12:00:00Z", "Europe/Paris")).toBe(
      "2027-10-31T00:30:00.000Z",
    );
    expect(next("30 2 * * *", "2027-10-31T00:30:00Z", "Europe/Paris")).toBe(
      "2027-11-01T01:30:00.000Z",
    );
    // Summer time: 08:00 is 06:00 UTC.
    expect(next("0 8 * * *", "2027-06-01T00:00:00Z", "Europe/Paris")).toBe(
      "2027-06-01T06:00:00.000Z",
    );
  });

  it("refuses what is not a cron", () => {
    for (const bad of ["* * * *", "60 * * * *", "*/0 * * * *", "* * * foo *", "5-1 * * * *"])
      expect(() => Cron.parse(bad)).toThrow(/cron/);
  });
});
