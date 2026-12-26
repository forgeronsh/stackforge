import { describe, expect, it } from "vitest";

import { findApps, marketplaceOf, pageOfHub, toneOf } from "./places.ts";

const origin = "https://acme.example";

describe("the hub's addresses", () => {
  it("knows its own pages", () => {
    expect(pageOfHub("https://acme.example/", origin)).toBe("/");
    expect(pageOfHub("/apps", origin)).toBe("/apps");
    expect(pageOfHub("/account/keys", origin)).toBe("/account/keys");
  });

  it("leaves the other apps to the browser, on the same address too", () => {
    expect(pageOfHub("https://acme.example/admin/", origin)).toBeNull();
    expect(pageOfHub("https://acme.example/_sf/sign-out", origin)).toBeNull();
    expect(pageOfHub("https://tasks.acme.example/", origin)).toBeNull();
  });
});

describe("the apps", () => {
  const apps = [
    { id: "tasks", name: "Tasks", summary: "Issues and projects.", url: "https://t.example/" },
    { id: "admin", name: "Administration", summary: null, url: "https://acme.example/admin/" },
  ];

  it("finds one by its name or its line", () => {
    expect(findApps(apps, " issues ").map((a) => a.id)).toEqual(["tasks"]);
    expect(findApps(apps, "ADMIN").map((a) => a.id)).toEqual(["admin"]);
    expect(findApps(apps, "")).toHaveLength(2);
  });

  it("finds the Marketplace in Administration", () => {
    expect(marketplaceOf(apps)).toBe("https://acme.example/admin/marketplace");
    expect(marketplaceOf(apps.slice(0, 1))).toBeNull();
  });

  it("gives an unknown app a grey grain", () => {
    expect(toneOf("tasks")).toBe("orange");
    expect(toneOf("payroll")).toBe("grey");
  });
});
