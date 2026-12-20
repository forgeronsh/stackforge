import { describe, expect, it } from "vitest";
import type { BuildSummary, OrganizationView } from "./console-page.tsx";
import { UsagePage, buildsOfMonth, usageFigures } from "./console-usage.tsx";
import { doc } from "./console-ui.tsx";

const now = Date.parse("2026-12-20T12:00:00Z");
const build = (
  id: string,
  app: string,
  state: BuildSummary["state"],
  at: string,
): BuildSummary => ({
  id,
  app,
  state,
  createdAt: at,
  updatedAt: at,
});
const org = {
  handle: "acme",
  name: "Acme",
  apps: [
    { app: "tasks", slug: "tasks", url: "https://t", version: "1.0.0", live: true, pending: false },
    { app: "crm", slug: "crm", url: "https://c", version: null, live: false, pending: false },
  ],
  members: [
    { id: "1", name: "A", email: "a@x", admin: true, disabled: false, linked: false },
    { id: "2", name: "B", email: "b@x", admin: false, disabled: true, linked: false },
  ],
  invitations: [{ id: "i", email: "c@x", admin: false, expires: 1 }],
  mcp: {
    classic: false,
    connections: [{ id: "c", who: "A", client: "claude", created: 1, used: 1 }],
    log: [
      { at: now / 1000 - 60, who: "A", op: "execute", detail: "" },
      { at: now / 1000 - 3 * 86400, who: "A", op: "search", detail: "" },
    ],
  },
} as unknown as OrganizationView;
const builds = [
  build("1", "tasks", "live", "2026-12-18T10:00:00Z"),
  build("2", "tasks", "failed", "2026-12-19T10:00:00Z"),
  build("3", "crm", "live", "2026-11-30T10:00:00Z"),
];

describe("usage page", () => {
  it("counts the builds of the month only", () => {
    expect(buildsOfMonth(builds, now).map((b) => b.createdAt)).toEqual([
      builds[0]?.createdAt,
      builds[1]?.createdAt,
    ]);
  });
  it("counts what the console holds", () => {
    expect(usageFigures(org, builds, now)).toMatchObject({
      members: 1,
      appsLive: 1,
      appsTotal: 2,
      builds: 2,
      buildsFailed: 1,
      connections: 1,
      mcpToday: 1,
    });
  });
  it("says metering is missing instead of showing zeros", () => {
    const html = doc(UsagePage({ org, builds, now }));
    expect(html).toContain("Not metered yet");
    expect(html).toContain("Builds by app");
    expect(html).toContain("tasks");
  });
  it("draws an empty state without builds", () => {
    expect(doc(UsagePage({ org, builds: [], now }))).toContain("No build this month");
  });
});
