import { HostFake } from "@stackforge/testing";
import { beforeEach, expect, it, vi } from "vitest";

import * as crm from "../fixtures/crm.ts";
import { action, domainError, tableSql, z } from "../index.ts";
import { createWorker } from "../worker.ts";

beforeEach(() => void vi.spyOn(console, "log").mockImplementation(() => {}));

/** The app over HTTP, called by ada unless told otherwise. */
function serve(definitions: unknown[] = [], resources?: []) {
  const host = new HostFake({
    recording: "host-api/1",
    name: "once",
    description: "Calls with a key on the in-memory host",
    now: "2027-01-01T09:00:00Z",
    app: { id: "moreau.crm", version: "1.0.0" },
    resources: resources ?? [
      { kind: "database", name: "main", migrations: tableSql(crm.deals) },
      { kind: "schedule", name: "remind-stale" },
      { kind: "schedule", name: "deal-follow-up" },
      { kind: "job", name: "remind-stale" },
      { kind: "job", name: "deal-follow-up" },
    ],
    tickets: {},
  });
  const worker = createWorker({
    definitions: [crm, ...definitions] as never,
    connect: () => ({ call: async (call) => host.call(call) }),
  });
  const send = async (name: string, input: unknown, key?: string, id = "ada") => {
    const actor = { kind: "user", id, levels: ["read", "write"] };
    const response = await worker.fetch(
      new Request(`http://app/api/${name}`, {
        method: "POST",
        headers: {
          "x-stackforge-actor": JSON.stringify(actor),
          ...(key === undefined ? {} : { "idempotency-key": key }),
        },
        body: JSON.stringify(input),
      }),
    );
    return {
      status: response.status,
      again: response.headers.get("idempotent-replayed") === "true",
      body: (await response.json()) as { result?: any; error?: { code: string; message: string } },
    };
  };
  return { host, send };
}

const opened = async (send: ReturnType<typeof serve>["send"]) =>
  (await send("deals.list", { stage: "lead" })).body.result.length as number;

/** An action whose code is `body`, to look at it in the middle. */
const slow = (body: () => void | Promise<void>) =>
  action(
    {
      name: "deals.slow",
      description: "Takes its time.",
      access: "write",
      input: z.object({ title: z.string() }),
    },
    body,
  );

it("does an action once for its key, and gives the first answer again", async () => {
  const { send } = serve();
  const first = await send("deals.open", { title: "Roof", cents: 100 }, "k1");
  expect(first).toMatchObject({ status: 200, again: false });
  const second = await send("deals.open", { cents: 100, title: "Roof" }, "k1");
  expect(second).toEqual({ ...first, again: true });
  expect(await opened(send)).toBe(1);

  await send("deals.open", { title: "Roof", cents: 100 }, "k2");
  await send("deals.open", { title: "Roof", cents: 100 }, "k1", "bob");
  await send("deals.open", { title: "Roof", cents: 100 });
  expect(await opened(send)).toBe(4);
});

it("refuses the same key with another input, and a key no header can hold", async () => {
  const { send } = serve();
  await send("deals.open", { title: "Roof", cents: 100 }, "k1");
  const other = await send("deals.open", { title: "Roof", cents: 200 }, "k1");
  expect(other).toMatchObject({ status: 409, body: { error: { code: "CONFLICT" } } });
  expect((await send("deals.open", { title: "A", cents: 1 }, "a b")).status).toBe(400);
  expect((await send("deals.open", { title: "A", cents: 1 }, "k".repeat(256))).status).toBe(400);
});

it("runs again what failed, and does not run beside itself", async () => {
  let runs = 0;
  let go = () => {};
  const { send } = serve([
    slow(async () => {
      runs += 1;
      if (runs === 1) throw domainError("CONFLICT", "Not now.");
      await new Promise<void>((done) => (go = done));
    }),
  ]);
  expect((await send("deals.slow", { title: "a" }, "k1")).body.error?.message).toBe("Not now.");
  const running = send("deals.slow", { title: "a" }, "k1");
  await vi.waitFor(() => expect(runs).toBe(2));
  const beside = await send("deals.slow", { title: "a" }, "k1");
  expect(beside).toMatchObject({
    status: 409,
    body: { error: { code: "CONFLICT", retryAfter: 1 } },
  });
  go();
  expect(await running).toEqual({ status: 200, again: false, body: { ok: true } });
  expect(await send("deals.slow", { title: "a" }, "k1")).toMatchObject({
    again: true,
    body: { ok: true },
  });
  expect(runs).toBe(2);
});

it("says so when the app keeps nothing, and leaves a query as it is", async () => {
  const { send } = serve([], []);
  const refused = await send("deals.open", { title: "Roof", cents: 100 }, "k1");
  expect(refused.body.error?.message).toContain("no database");
  const { send: full } = serve();
  expect(await full("deals.list", { stage: "lead" }, "k1")).toMatchObject({
    status: 200,
    again: false,
  });
});
