import { describe, expect, it } from "vitest";

import { outlineOf } from "./outline.ts";

describe("outline of a manifest", () => {
  it("reads pages, actions with their interfaces, views, handlers and resources", () => {
    const outline = outlineOf({
      interfaces: { web: true, api: true, mcp: true, cli: false },
      pages: { home: { module: "m", title: "Home", path: "/", access: "read" } },
      actions: {
        "issues.list": {
          effect: "read",
          confirm: false,
          access: "read",
          interfaces: ["web", "mcp"],
        },
        "issues.remove": { effect: "write", confirm: true, access: "delete", interfaces: ["web"] },
      },
      views: { card: { kind: "card", title: "Issue card" } },
      events: {
        emits: { "issue.created": {} },
        handlers: { onIssue: { event: "issue.created", mode: "sync" } },
      },
      bridges: {
        consumes: { paid: { app: "acme.billing", operation: "invoice-paid", event: true } },
        handlers: { onPaid: { on: "paid" } },
      },
      resources: {
        schedules: { reminders: {} },
        secrets: { API_KEY: {} },
        personSecrets: { TOKEN: {} },
      },
    });
    expect(outline.interfaces).toEqual({ web: true, api: true, mcp: true, cli: false });
    expect(outline.pages).toEqual([{ name: "home", title: "Home", path: "/", access: "read" }]);
    expect(outline.actions.map((a) => [a.name, a.effect, a.confirm, a.interfaces])).toEqual([
      ["issues.list", "read", false, ["web", "mcp"]],
      ["issues.remove", "write", true, ["web"]],
    ]);
    expect(outline.views).toEqual([{ name: "card", kind: "card", title: "Issue card" }]);
    expect(outline.handlers).toEqual([
      { name: "onIssue", event: "issue.created", mode: "sync" },
      { name: "onPaid", event: "invoice-paid", mode: "queue", from: "acme.billing" },
    ]);
    expect(outline.emits).toEqual(["issue.created"]);
    expect(outline.schedules).toEqual(["reminders"]);
    expect(outline.secrets).toEqual(["API_KEY"]);
    expect(outline.personSecrets).toEqual(["TOKEN"]);
  });

  it("reads a manifest that declares nothing as nothing", () => {
    expect(outlineOf({})).toEqual({
      interfaces: { web: false, api: false, mcp: false, cli: false },
      pages: [],
      actions: [],
      views: [],
      handlers: [],
      emits: [],
      schedules: [],
      secrets: [],
      personSecrets: [],
    });
  });
});
