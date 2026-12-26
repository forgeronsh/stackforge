import type { RunView } from "@stackforge/contracts/host-api";
import { describe, expect, it } from "vitest";

import { here, metricsOf } from "../test/console.ts";
import { errorsPage, logsPage, logsQuery, runFilter, runPage } from "./console-logs.tsx";

const now = Date.parse("2026-12-20T12:00:00Z");
const org = here(
  {
    apps: ["crm", "hr"].map((slug) => ({
      app: `acme.${slug}`,
      slug,
      url: `https://${slug}-acme.forgeron.test/`,
      version: "1.0.0",
      live: true,
      pending: false,
    })),
    members: [
      {
        id: "per_1",
        name: "Sam",
        email: "sam@acme.test",
        admin: false,
        disabled: false,
        linked: true,
      },
    ],
  },
  now,
);
const run = (over: Partial<RunView>): RunView => ({
  id: "run_1",
  cursor: 1,
  at: "2026-12-20T11:00:00.000Z",
  kind: "api",
  name: "deals.create",
  path: "/api/deals",
  person: "per_1",
  version: "1.0.0",
  status: 200,
  ok: true,
  ms: 42,
  lines: [],
  dropped: 0,
  error: null,
  ...over,
});
const query = (search: string) => logsQuery(new URLSearchParams(search));
const measured = [metricsOf("acme.crm", "crm", { runs: 9, errors: 1, p50: 4, p95: 9 })];

describe("what the Logs page asks for", () => {
  it("reads its address, and drops what it does not know", () => {
    expect(query("app=crm&show=failed&kind=cron&range=7d&text= late ")).toEqual({
      app: "crm",
      range: "7d",
      show: "failed",
      kind: "cron",
      text: "late",
    });
    expect(query("app=../x&show=all&kind=x&range=9y&from=soon")).toEqual({ range: "24h" });
  });
  it("turns it into the filter of a host", () => {
    expect(runFilter(query("show=warn&range=1h"), now)).toEqual({
      limit: 60,
      since: "2026-12-20T11:00:00.000Z",
      level: "warn",
    });
    expect(
      runFilter(query("show=failed&from=2026-12-20T01:00:00Z&to=2026-12-20T02:00:00Z"), now),
    ).toEqual({
      limit: 60,
      since: "2026-12-20T01:00:00.000Z",
      until: "2026-12-20T02:00:00.000Z",
      failed: true,
    });
  });
});

describe("the Logs page", () => {
  it("mixes the runs of the apps by time, and names the person", () => {
    const { html } = logsPage(org, query(""), {
      measured,
      found: [
        { app: "acme.crm", slug: "crm", more: false, runs: [run({ name: "older" })] },
        {
          app: "acme.hr",
          slug: "hr",
          more: true,
          runs: [run({ id: "run_2", name: "newer", at: "2026-12-20T11:30:00.000Z" })],
        },
      ],
    });
    expect(html.indexOf("newer /api/deals")).toBeLessThan(html.indexOf("older /api/deals"));
    expect(html).toContain("Sam");
    expect(html).toContain('href="/orgs/acme/logs/hr/run_2"');
    // More to read: the next page ends where this one does.
    expect(html).toContain("to=2026-12-20T11%3A00%3A00.000Z");
  });
  it("escapes what an app wrote, and shows why a run failed", () => {
    const failed = run({
      ok: false,
      error: { fingerprint: "f", type: "Error", message: "<b>no deal</b>" },
      lines: [{ level: "error", message: "<script>x</script>", at: "2026-12-20T11:00:00.100Z" }],
    });
    const { html } = logsPage(org, query("show=failed"), {
      measured,
      found: [{ app: "acme.crm", slug: "crm", more: false, runs: [failed] }],
    });
    expect(html).toContain('data-level="error"');
    expect(html).toContain("&lt;b&gt;no deal&lt;/b&gt;");
    expect(html).not.toContain("<script>x");
  });
  it("counts every run in its bars only while no filter hides some of them", () => {
    const none = { measured, found: [] };
    expect(logsPage(org, query(""), none).html).toContain("fg-logs-bars");
    expect(logsPage(org, query("text=x"), none).html).not.toContain('class="fg-logs-bars"');
    expect(logsPage(org, query("text=x"), none).html).toContain("Nothing matches");
  });
  it("loads itself again only when asked", () => {
    const none = { measured, found: [] };
    expect(logsPage(org, query(""), none).html).not.toContain('http-equiv="refresh"');
    expect(logsPage(org, query("live=1"), none).html).toContain('http-equiv="refresh" content="5"');
  });
});

describe("one run, and the errors", () => {
  it("shows what a run asked of its host, in order", () => {
    const { html, status } = runPage(org, "crm", {
      run: run({}),
      calls: [{ op: "db.query", target: "main", start: 5, ms: 3, error: null, detail: "select 1" }],
      spans: [{ name: "price", start: 1, ms: 2, ok: true }],
      stack: null,
    });
    expect(status).toBe(200);
    expect(html.indexOf(">price<")).toBeLessThan(html.indexOf(">db.query<"));
    expect(html).toContain("select 1");
  });
  it("is not found once the run is gone, or for another app", () => {
    expect(runPage(org, "crm", null).status).toBe(404);
    expect(runPage(org, "ghost", { run: run({}), calls: [], spans: [], stack: null }).status).toBe(
      404,
    );
  });
  it("groups the errors, the latest first, each with its last run", () => {
    const { html } = errorsPage(org, [
      {
        app: "acme.crm",
        slug: "crm",
        errors: [
          {
            fingerprint: "f",
            type: "TypeError",
            message: "x is null",
            kind: "api",
            name: "deals.create",
            frame: null,
            count: 1204,
            first_at: "2026-12-19T00:00:00.000Z",
            last_at: "2026-12-20T11:00:00.000Z",
            first_version: "1.0.0",
            last_version: "1.1.0",
            last_run: "run_1",
            stack: null,
          },
        ],
      },
    ]);
    expect(html).toContain("1,204");
    expect(html).toContain("1.0.0 to 1.1.0");
    expect(html).toContain('href="/orgs/acme/logs/crm/run_1"');
    expect(errorsPage(org, []).html).toContain("No error");
  });
});
