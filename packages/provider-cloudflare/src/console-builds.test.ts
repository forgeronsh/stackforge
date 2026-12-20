import { describe, expect, it } from "vitest";
import type { Deploy, DeployEvent } from "@stackforge/contracts/deploy";

import { buildPage, buildsPage, duration, type OrganizationView } from "./console-page.tsx";

const account = { handle: "ely", name: "Ely", email: "ely@forgeron.test", devices: [] };
const org: OrganizationView = {
  handle: "acme",
  name: "Acme",
  signIn: "https://acme.forgeron.test",
  joined: true,
  forgeron: true,
  defaultApp: null,
  apps: [],
  members: [],
  invitations: [],
  mcp: { classic: false, connections: [], log: [] },
};

const deploy = (over: Partial<Deploy>): Deploy => ({
  id: "dep_0123456789ABCDEFGHJKMNPQRS",
  organization: "acme",
  app: "acme.tasks",
  kind: "deploy",
  state: "building",
  distribution: "internal",
  requestedBy: { identity: "@ely", via: "workstation" },
  createdAt: "2026-12-19T20:00:00Z",
  updatedAt: "2026-12-19T20:00:20Z",
  missing: [],
  steps: [
    {
      name: "upload",
      state: "done",
      startedAt: "2026-12-19T20:00:00Z",
      endedAt: "2026-12-19T20:00:02Z",
    },
    { name: "build", state: "running", startedAt: "2026-12-19T20:00:02Z" },
    { name: "seal", state: "pending" },
  ],
  url: "https://console.forgeron.test/v1/deploys/dep_0123456789ABCDEFGHJKMNPQRS",
  ...over,
});

const log = (
  seq: number,
  step: "build" | "upload",
  line: string,
  stream: "stdout" | "stderr" = "stdout",
): DeployEvent => ({
  type: "log",
  seq,
  at: "2026-12-19T20:00:05Z",
  step,
  stream,
  line,
});

describe("the Builds pages of the console", () => {
  it("says how long a step took", () => {
    expect(duration(340)).toBe("340 ms");
    expect(duration(3200)).toBe("3.2 s");
    expect(duration(22_000)).toBe("22 s");
    expect(duration(65_000)).toBe("1 min 05 s");
  });

  it("lists the builds, newest first, with the cause of a failure", () => {
    const now = Date.parse("2026-12-19T20:10:00Z");
    const { html } = buildsPage(
      account,
      [{ handle: "acme", name: "Acme" }],
      org,
      [
        {
          id: "dep_0123456789ABCDEFGHJKMNPQRS",
          app: "acme.tasks",
          state: "failed",
          createdAt: "2026-12-19T20:00:00Z",
          updatedAt: "2026-12-19T20:00:20Z",
          error: "SF1004 The app does not compile.",
        },
        {
          id: "dep_1123456789ABCDEFGHJKMNPQRS",
          app: "acme.crm",
          state: "live",
          version: "1.2.0",
          createdAt: "2026-12-19T19:00:00Z",
          updatedAt: "2026-12-19T19:00:30Z",
        },
      ],
      "nonce",
      now,
    );
    expect(html).toContain("/orgs/acme/builds/dep_0123456789ABCDEFGHJKMNPQRS");
    expect(html).toContain("SF1004 The app does not compile.");
    expect(html).toContain("10 min ago");
    expect(html).toContain("1.2.0");
  });

  it("draws a running build: open step with its logs, and reloads itself", () => {
    const { html, status } = buildPage(
      account,
      [{ handle: "acme", name: "Acme" }],
      org,
      {
        deploy: deploy({}),
        events: [log(1, "build", "compiling <app>"), log(2, "build", "warning: slow", "stderr")],
      },
      "nonce",
      Date.parse("2026-12-19T20:00:10Z"),
    );
    expect(status).toBe(200);
    expect(html).toContain('http-equiv="refresh"');
    expect(html).toContain("compiling &lt;app&gt;");
    expect(html).toContain('class="err"');
    expect(html).toContain("Upload");
    expect(html).toContain("2.0 s");
    expect(html).toContain('<details class="fc-step" open="">');
  });

  it("shows why a build failed, and stops reloading", () => {
    const { html } = buildPage(
      account,
      [{ handle: "acme", name: "Acme" }],
      org,
      {
        deploy: deploy({
          state: "failed",
          steps: [
            {
              name: "build",
              state: "failed",
              startedAt: "2026-12-19T20:00:02Z",
              endedAt: "2026-12-19T20:00:05Z",
            },
          ],
          error: { code: "SF3001", message: "The build failed." },
        }),
        events: [],
      },
      "nonce",
    );
    expect(html).not.toContain('http-equiv="refresh"');
    expect(html).toContain("SF3001");
    expect(html).toContain("The build failed.");
    expect(buildPage(account, [], org, null, "nonce").status).toBe(404);
  });
});
