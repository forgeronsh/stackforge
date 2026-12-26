import { describe, expect, it } from "vitest";

import { here, metricsOf } from "../test/console.ts";
import { DAY, daysOf, slicesOf } from "./console-metrics.ts";
import { metricOf, niceTop, usagePage } from "./console-usage.tsx";

const now = Date.parse("2026-12-20T12:00:00Z");
const app = (slug: string) => ({
  app: `acme.${slug}`,
  slug,
  url: `https://${slug}-acme.forgeron.test/`,
  version: "1.0.0",
  live: true,
  pending: false,
});
const point = (at: string, runs: number, errors = 0) => ({
  at,
  runs,
  errors,
  p50: 20,
  p95: 90,
  counts: {},
});
const crm = metricsOf(
  "acme.crm",
  "crm",
  { runs: 30, errors: 2, p50: 20, p95: 90 },
  { points: [point("2026-12-19T10:00:00.000Z", 20, 2), point("2026-12-20T09:00:00.000Z", 10)] },
);
const facts = { server: 0, apps: [], backups: [], history: [] };
const org = here({ apps: [app("crm"), app("hr")] }, now);
const silent = { app: "acme.hr", slug: "hr", metrics: null };

describe("the measures of the console", () => {
  it("puts each hour in its day, and keeps the days nothing ran", () => {
    const days = daysOf([crm, silent], now, 3);
    expect(days.map((d) => [d.runs, d.errors])).toEqual([
      [0, 0],
      [20, 2],
      [10, 0],
    ]);
  });
  it("keeps the first hour, which starts a little before the window", () => {
    const slices = slicesOf([crm], {
      since: Date.parse("2026-12-19T10:20:00Z"),
      until: Date.parse("2026-12-19T10:20:00Z") + DAY,
      slices: 24,
    });
    expect(slices[0]?.runs).toBe(20);
  });
  it("gives a scale round steps", () => {
    expect(niceTop(0)).toBe(4);
    expect(niceTop(37)).toBe(40);
    expect(niceTop(1200)).toBe(2000);
  });
});

describe("the Usage page", () => {
  it("draws the days and the apps, and says which app did not answer", () => {
    const { html } = usagePage(org, "runs", { facts, month: [crm, silent], quotas: [] });
    expect(html).toContain('title="Dec 19: 20"');
    expect(html).toContain("100%");
    expect(html).toContain("Unknown");
    expect(html).not.toContain("Close to a limit");
  });
  it("shows the quotas used by half or more", () => {
    const quota = { name: "jobs" as const, ceiling: 100, window_seconds: 86_400 };
    const { html } = usagePage(org, "errors", {
      facts,
      month: [crm],
      quotas: [
        { app: "acme.crm", slug: "crm", quotas: [{ ...quota, limit: 100, used: 80 }] },
        { app: "acme.hr", slug: "hr", quotas: [{ ...quota, limit: 100, used: 10 }] },
      ],
    });
    expect(html).toContain("Crm: Jobs, 24 h");
    expect(html).toContain("80 of 100");
    expect(html).not.toContain("10 of 100");
  });
  it("is an empty page before the first day, not a row of zeros", () => {
    const { html } = usagePage(org, metricOf("nope"), { facts, month: [silent], quotas: [] });
    expect(html).toContain("Nothing to count yet");
  });
});
