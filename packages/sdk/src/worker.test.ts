import { HostFake } from "@stackforge/testing";
import { describe, expect, it, vi } from "vitest";

import * as crmModule from "./fixtures/crm.ts";
import { tableSql } from "./index.ts";
import { createWorker } from "./worker.ts";

function serve() {
  const host = new HostFake({
    recording: "host-api/1",
    name: "worker",
    description: "The app's server on the in-memory host",
    now: "2027-01-01T09:00:00Z",
    app: { id: "moreau.crm", version: "1.0.0" },
    resources: [
      { kind: "database", name: "main", migrations: tableSql(crmModule.deals) },
      { kind: "schedule", name: "remind-stale" },
      { kind: "schedule", name: "deal-follow-up" },
      { kind: "job", name: "remind-stale" },
      { kind: "job", name: "deal-follow-up" },
    ],
    tickets: { t_ada: { kind: "user", id: "ada" }, t_job: { kind: "job", id: "remind-stale" } },
  });
  const worker = createWorker({
    definitions: [crmModule],
    connect: () => ({ call: async (call) => host.call(call) }),
  });
  return { host, worker };
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://app${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

describe("createWorker serves the app over HTTP", () => {
  it("runs an action on POST and a query on GET", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { worker } = serve();
    const opened = await worker.fetch(post("/api/deals.open", { title: "Roof", cents: 100 }), {
      dev: true,
    });
    expect(opened.status).toBe(200);
    const body = (await opened.json()) as { ok: boolean; result: { id: string; ownerId: string } };
    expect(body.ok).toBe(true);
    expect(body.result.ownerId).toBe("dev");

    const input = encodeURIComponent(JSON.stringify({ stage: "lead" }));
    const listed = await worker.fetch(new Request(`http://app/api/deals.list?input=${input}`), {
      dev: true,
    });
    expect(((await listed.json()) as { result: unknown[] }).result).toHaveLength(1);
  });

  it("answers 429 and Retry-After past the rate limit of an action", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { action, z } = await import("./index.ts");
    const ping = action(
      {
        name: "deals.ping",
        description: "Answers once a minute.",
        access: "read",
        input: z.object({}),
        rateLimit: { per: "app", max: 1, window: "1m" },
      },
      () => "pong",
    );
    const { host } = serve();
    const worker = createWorker({
      definitions: [crmModule, ping],
      connect: () => ({ call: async (call) => host.call(call) }),
    });
    const call = () => worker.fetch(post("/api/deals.ping", {}), { dev: true });
    expect((await call()).status).toBe(200);
    const refused = await call();
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("61");
    expect(await refused.json()).toMatchObject({
      ok: false,
      error: { code: "RATE_LIMITED", retryAfter: 61 },
    });
  });

  it("accepts a date as an ISO string in the input", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { action, z } = await import("./index.ts");
    const echo = action(
      {
        name: "deals.echoDate",
        description: "Gives back a date.",
        access: "read",
        input: z.object({ at: z.date() }),
      },
      ({ at }) => at.getUTCFullYear(),
    );
    const worker = createWorker({
      definitions: [crmModule, echo],
      connect: () => ({ call: async () => ({ ok: true, result: null }) }),
    });
    const reply = await worker.fetch(post("/api/deals.echoDate", { at: "2027-03-01T10:00:00Z" }), {
      dev: true,
    });
    expect(await reply.json()).toEqual({ ok: true, result: 2027 });
  });

  it("answers errors with their code and HTTP status", async () => {
    const { worker } = serve();
    const notFound = await worker.fetch(post("/api/deals.nope", {}), { dev: true });
    expect(notFound.status).toBe(404);
    const getAction = await worker.fetch(new Request("http://app/api/deals.open"), { dev: true });
    expect(getAction.status).toBe(405);
    const badJson = await worker.fetch(post("/api/deals.open", "{nope"), { dev: true });
    expect(badJson.status).toBe(400);
    const invalid = await worker.fetch(post("/api/deals.open", { title: 3 }), { dev: true });
    expect(await invalid.json()).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  });

  it("takes the person from the front door, never from the client", async () => {
    const { worker } = serve();
    const reader = {
      "x-stackforge-actor": JSON.stringify({ kind: "user", id: "ada", levels: ["read"] }),
    };
    const refused = await worker.fetch(
      post("/api/deals.open", { title: "Roof", cents: 1 }, reader),
      {},
    );
    expect(refused.status).toBe(403);
    const anonymous = await worker.fetch(post("/api/deals.open", { title: "Roof", cents: 1 }), {});
    expect(anonymous.status).toBe(403);
  });

  it("tells the app which instance of the Organization it runs in", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { query, z } = await import("./index.ts");
    const where = query(
      {
        name: "deals.where",
        description: "Where the app runs.",
        access: "read",
        input: z.object({}),
      },
      (_input, { instance }) => instance,
    );
    const worker = createWorker({
      definitions: [crmModule, where],
      connect: () => ({ call: async () => ({ ok: true, result: null }) }),
    });
    const asked = async (headers = {}) =>
      (await (
        await worker.fetch(new Request("http://app/api/deals.where", { headers }), { dev: true })
      ).json()) as { result: unknown };
    expect((await asked()).result).toEqual({ name: "main", main: true });
    expect((await asked({ "x-stackforge-instance": "lyon" })).result).toEqual({
      name: "lyon",
      main: false,
    });
  });

  it("tells the app its own address, and never another site's", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { query, z } = await import("./index.ts");
    const link = query(
      {
        name: "deals.link",
        description: "The address of a page.",
        access: "read",
        input: z.object({ path: z.string() }),
      },
      ({ path }, { app }) => app.url(path),
    );
    const worker = createWorker({
      definitions: [crmModule, link],
      connect: () => ({ call: async () => ({ ok: true, result: null }) }),
    });
    const asked = async (path: string, env = {}, ctx = {}) => {
      const input = encodeURIComponent(JSON.stringify({ path }));
      const request = new Request(`http://app/api/deals.link?input=${input}`);
      return (await (await worker.fetch(request, { dev: true, ...env }, ctx)).json()) as {
        result?: unknown;
        error?: { code: string };
      };
    };
    const origin = "https://support.moreau.example";
    expect((await asked("/t/1?a=é", { origin })).result).toBe(`${origin}/t/1?a=%C3%A9`);
    expect((await asked("/t/1", {}, { props: { origin } })).result).toBe(`${origin}/t/1`);
    for (const path of ["//evil.example/", "https://evil.example/", "t/1", "/\\evil.example"])
      expect((await asked(path, { origin })).error?.code).toBe("INTERNAL");
    expect((await asked("/")).error?.code).toBe("UNAVAILABLE");
  });

  it("passes the ticket and request id to the host", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { worker } = serve();
    const bad = await worker.fetch(
      post("/api/deals.open", { title: "Roof", cents: 1 }, { "x-stackforge-ticket": "t_unknown" }),
      { dev: true },
    );
    expect(await bad.json()).toMatchObject({
      ok: false,
      error: { code: "UNAUTHENTICATED", diagnostic: "SF4007" },
    });
  });

  it("runs a cron when the host fires it", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { worker } = serve();
    const fired = await worker.fetch(
      post("/__stackforge/host/schedule", {
        type: "schedule.fire",
        schedule: "remind-stale",
        ticket: "t_job",
        source: "cron",
        timer_id: null,
        scheduled_at: "2027-01-01T08:00:00Z",
        payload: null,
      }),
      { dev: true },
    );
    expect(await fired.json()).toEqual({ ok: true });
  });

  it("asks again for a queue message it cannot handle, and answers health", async () => {
    const { worker } = serve();
    const queue = await worker.fetch(
      post("/__stackforge/host/queue", {
        type: "queue.deliver",
        queue: "main",
        ticket: "t_job",
        messages: [{ id: "m1" }],
      }),
      {},
    );
    expect(await queue.json()).toEqual({ ack: [], retry: [{ id: "m1", delay_seconds: 10 }] });
    const health = await worker.fetch(new Request("http://app/__stackforge/health"), {});
    expect(await health.json()).toEqual({ ok: true, app: "moreau.crm" });
  });
});

describe("createWorker on Forgeron Cloud", () => {
  it("sends every host call of a request through the capability in its props", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { host } = serve();
    const calls: unknown[] = [];
    // No `connect` and no env.host: the platform's capability is the only way to the host.
    const worker = createWorker({ definitions: [crmModule] });
    const capability = {
      call: async (call: unknown) => {
        calls.push(call);
        return host.call(call);
      },
    };
    const opened = await worker.fetch(
      post(
        "/api/deals.open",
        { title: "Roof", cents: 100 },
        {
          "x-stackforge-actor": JSON.stringify({
            kind: "user",
            id: "ada",
            levels: ["read", "write"],
          }),
          "x-stackforge-ticket": "t_forged",
        },
      ),
      {},
      { props: { host: capability } },
    );
    expect(opened.status).toBe(200);
    expect(calls.length).toBeGreaterThan(0);
    // The ticket is the capability's to carry: a header the app received is never sent on.
    expect(JSON.stringify(calls)).not.toContain("t_forged");

    const outside = await createWorker({ definitions: [crmModule] }).fetch(
      post("/api/deals.open", { title: "Roof", cents: 100 }),
    );
    expect(outside.status).toBe(503);
  });
});
