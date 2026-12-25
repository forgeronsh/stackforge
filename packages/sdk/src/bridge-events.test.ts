import { describe, expect, it } from "vitest";

import { action, app, bridge, consume, event, on, table, trigger, z } from "./index.ts";
import { testApp } from "./testing.ts";

const why = "Follows the tasks of a request.";

/** Tasks, which publishes: an event, an operation open to apps, and one for people alone. */
const closed = event({ name: "issue.closed", payload: z.object({ issue: z.string() }) });
const input = z.object({ issue: z.string() });
const close = action(
  {
    name: "issues.close",
    description: "Closes a task.",
    access: "write",
    input,
    output: z.object({ by: z.string(), kind: z.string(), levels: z.array(z.string()) }),
    emits: ["issue.closed"],
  },
  async ({ issue }, { events, person: { id, kind, levels } }) => {
    events.emit("issue.closed", { issue });
    return { by: id, kind, levels: [...levels] };
  },
);
const tasks = {
  app: app({ id: "forgeron.tasks", name: "Tasks", modules: ["issues"] }),
  definitions: [
    {
      closed,
      close,
      bridge: bridge({
        major: 1,
        provides: {
          issueClosed: { event: "issue.closed", version: "1.0.0" },
          "close-issue": { action: "issues.close", version: "1.0.0", unattended: true },
        },
      }),
    },
  ],
};

/** Requests, which follows them. */
const issueClosed = consume({
  name: "issue-closed",
  app: "forgeron.tasks",
  event: "issue-closed",
  major: 1,
  payload: z.object({ issue: z.string() }),
});
const contract = { major: 1, input, output: z.object({ by: z.string() }) };
const closeIssue = consume({
  name: "close-issue",
  app: "forgeron.tasks",
  operation: "close-issue",
  unattended: true,
  ...contract,
});
const closeForMe = consume({
  name: "close-for-me",
  app: "forgeron.tasks",
  operation: "close-issue",
  ...contract,
});
const seen = table("seen", { row: z.object({ id: z.string(), by: z.string() }) });
const requests = (permissions = ["bridges.consume", "bridges.unattended"]) =>
  app({
    id: "forgeron.requests",
    name: "Requests",
    modules: ["requests"],
    permissions: Object.fromEntries(permissions.map((p) => [p, { level: "sensitive", why }])),
  });
const follow = (through: typeof closeIssue) =>
  trigger({ name: "follow-issue", on: on.bridge(issueClosed) }, async ({ data, id }, ctx) => {
    const { by } = await ctx.bridges.call(through, { issue: data.issue });
    await (ctx as any).seen.insert({ id, by: `${ctx.person.kind} ${by}` });
  });
const providers = { "forgeron.tasks": { "close-issue": (_: unknown, by: string) => ({ by }) } };

describe("an event for the other apps", () => {
  it("is told once the writes are saved, under its published name", async () => {
    const t = testApp(tasks);
    await t.run(close, { issue: "OPS-143" });
    expect(t.events.published("issue-closed")).toEqual([{ issue: "OPS-143" }]);
    expect(t.host.told[0]).toMatchObject({ from: "forgeron.tasks", hops: 0 });
  });

  it("is told again when the platform fails, with the same id", async () => {
    const t = testApp(tasks);
    t.fail("bridge.publish", { times: 1 });
    await t.run(close, { issue: "OPS-143" });
    expect(t.host.told).toHaveLength(0);
    await t.clock.advance("1 minute");
    expect(t.host.told).toHaveLength(1);
  });

  it("is refused when too big, and nothing is saved", async () => {
    const t = testApp(tasks);
    await expect(t.run(close, { issue: "x".repeat(140_000) })).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
    expect(t.host.told).toHaveLength(0);
  });
});

describe("on.bridge", () => {
  const mounted = (through = closeIssue, permissions?: string[]) =>
    testApp({
      app: requests(permissions),
      definitions: [{ issueClosed, closeIssue, closeForMe, seen, follow: follow(through) }],
      providers,
    });

  it("runs for the app itself, which calls the other one by its own name", async () => {
    const t = mounted();
    await t.tell(issueClosed, { issue: "OPS-143" }, { id: "evt_1" });
    expect(t.logs).toEqual([]);
    expect(await t.rows(seen)).toMatchObject([{ id: "evt_1", by: "job forgeron.requests" }]);
    expect(t.audit.at(-1)).toMatchObject({
      op: "bridge.call",
      decision: "allow",
      permission: "bridges.unattended",
      actor: { kind: "job" },
    });
  });

  it("runs once for an event told twice", async () => {
    const t = mounted();
    await t.tell(issueClosed, { issue: "OPS-143" }, { id: "evt_1" });
    await t.tell(issueClosed, { issue: "OPS-143" }, { id: "evt_1" });
    expect(t.logs).toEqual([]);
    expect(await t.rows(seen)).toHaveLength(1);
  });

  it("does not call by itself what it consumes for people alone", async () => {
    const t = mounted(closeForMe);
    await t.tell(issueClosed, { issue: "OPS-143" });
    expect(await t.rows(seen)).toEqual([]);
    expect(t.audit.at(-1)).toMatchObject({ decision: "deny", reason: "person_unknown" });
  });

  it("does not call by itself without bridges.unattended", async () => {
    const t = mounted(closeIssue, ["bridges.consume"]);
    await t.tell(issueClosed, { issue: "OPS-143" });
    expect(await t.rows(seen)).toEqual([]);
    expect(t.audit.at(-1)).toMatchObject({
      decision: "deny",
      reason: "permission_denied",
      permission: "bridges.unattended",
    });
  });
});

describe("another app that calls by itself", () => {
  it("has the level of the operation and nothing else", async () => {
    const t = testApp(tasks).as({ app: "forgeron.requests" });
    await expect(t.run(close, { issue: "OPS-143" })).resolves.toEqual({
      by: "forgeron.requests",
      kind: "app",
      levels: ["write"],
    });
  });

  it("reaches only what is published as unattended", async () => {
    const other = action(
      { name: "issues.other", description: "Not published.", access: "read", input: z.object({}) },
      async () => null,
    );
    const t = testApp({ ...tasks, definitions: [...tasks.definitions, { other }] });
    await expect(t.as({ app: "forgeron.requests" }).run(other, {})).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
  });

  it("does not make this app call a third one", async () => {
    const pass = action(
      {
        name: "requests.pass",
        description: "Calls on.",
        access: "write",
        input,
        output: z.object({ by: z.string() }),
      },
      async (given, { bridges }) => bridges.call(closeIssue, given),
    );
    const open = bridge({
      major: 1,
      provides: { pass: { action: "requests.pass", version: "1.0.0", unattended: true } },
    });
    const t = testApp({
      app: requests(),
      definitions: [{ closeIssue, pass, open }],
      providers,
    });
    await expect(t.as({ app: "forgeron.crm" }).run(pass, { issue: "x" })).rejects.toThrow(
      "A bridge call needs the ticket",
    );
    expect(t.audit.at(-1)).toMatchObject({
      decision: "deny",
      reason: "person_unknown",
      actor: { kind: "app", id: "forgeron.crm" },
    });
  });
});

describe("two apps that answer each other", () => {
  it("stop after eight turns, whatever the runs in between", async () => {
    const pinged = event({ name: "ping.sent", payload: z.object({ n: z.number() }) });
    const pong = consume({
      name: "pong",
      app: "forgeron.other",
      event: "pong",
      major: 1,
      payload: z.object({ n: z.number() }),
    });
    const answer = trigger({ name: "answer", on: on.bridge(pong) }, ({ data }, { events }) => {
      events.emit("ping.sent", data);
    });
    const t = testApp({
      app: requests(),
      definitions: [
        {
          pinged,
          pong,
          answer,
          open: bridge({
            major: 1,
            provides: { ping: { event: "ping.sent", version: "1.0.0" } },
          }),
        },
      ],
    });
    const contract = { app: "forgeron.other", operation: "pong", major: 1, hash: "h" };
    const { bridgeRuns } = await import("@stackforge/host-core");
    let hops = 1;
    for (let turn = 0; turn < 20; turn += 1) {
      const before = t.host.told.length;
      const at = t.clock.now();
      t.host.runs.start(
        bridgeRuns(
          {
            consumes: { pong: { ...contract, event: true } },
            handlers: { answer: { module: "requests", on: "pong" } },
          },
          {
            from: "forgeron.other",
            name: "pong",
            id: `${turn}`,
            at: at.toISOString(),
            data: { n: turn },
            hops,
          },
          { pong: { event: "pong.sent", version: "1.0.0", hash: "h" } },
        ),
        at.getTime(),
      );
      await t.clock.advance("1 second");
      if (t.host.told.length === before) break;
      hops = t.host.told.at(-1)!.hops + 1;
    }
    expect(t.host.told).toHaveLength(3);
    expect(t.logs.at(-1)).toMatchObject({
      message: "An event could not be told to the other apps.",
    });
  });
});
