import { describe, expect, it } from "vitest";
import { z } from "zod";

import { action, app, table } from "./index.ts";
import { down, json, status, testApp, type TestAppOptions } from "./testing.ts";

const shop = app({
  id: "moreau.shop",
  name: "Shop",
  modules: ["orders"],
  permissions: {
    "email.send": { level: "sensitive", why: "Send the receipts." },
    "network.fetch": {
      level: "sensitive",
      why: "Charge the orders.",
      targets: ["api.pay.example", "*.geo.example"],
    },
  },
});

const orders = table("orders", {
  row: z.object({ id: z.string(), state: z.string() }),
});

const receipt = action(
  {
    name: "orders.receipt",
    description: "Send a receipt.",
    access: "write",
    input: z.object({ to: z.string() }),
  },
  async (input, { email }) => {
    await email.send({ to: input.to, subject: "Receipt", text: "Paid." });
    return {};
  },
);

const count = action(
  {
    name: "orders.count",
    description: "Count a visit.",
    access: "write",
    input: z.object({ key: z.string() }),
  },
  async (input, { kv }) => {
    const seen = Number((await kv.get(input.key)) ?? 0);
    await kv.put(input.key, String(seen + 1));
    return { seen };
  },
);

const save = action(
  {
    name: "orders.save",
    description: "Save an order.",
    access: "write",
    input: z.object({ id: z.string() }),
  },
  async (input, ctx) => {
    await ctx.orders.insert({ id: input.id, state: "open" });
    return {};
  },
);

const ask = action(
  {
    name: "orders.ask",
    description: "Call an address.",
    access: "read",
    input: z.object({ url: z.string(), method: z.string().optional() }),
  },
  async (input, { http }) => {
    const method = input.method ?? "GET";
    const reply = await http.fetch(input.url, {
      method,
      ...(method === "GET" ? {} : { body: JSON.stringify({ cents: 100 }) }),
    });
    return { status: reply.status, text: await reply.text() };
  },
);

const open = (options: Partial<TestAppOptions> = {}) =>
  testApp({ app: shop, definitions: [orders, receipt, count, save, ask], ...options });
const home = { key: "home" };
const to = { to: "lea@example.com" };

describe("app.fail", () => {
  it("makes a call fail as the host does, a number of times", async () => {
    const t = open();
    const fault = t.fail("kv.get", { times: 2, error: "rate_limited", retryAfter: 30 });
    for (let i = 0; i < 2; i += 1)
      await expect(t.run(count, home)).rejects.toMatchObject({
        code: "RATE_LIMITED",
        details: { diagnostic: "SF4013", retryAfter: 30 },
      });
    expect(await t.run(count, home)).toEqual({ seen: 0 });
    expect(fault.hits).toBe(2);
  });

  it("lasts until it is ended, and can let calls through first", async () => {
    const t = open();
    const fault = t.fail("kv.put", { after: 1 });
    expect(await t.run(count, home)).toEqual({ seen: 0 });
    await expect(t.run(count, home)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await expect(t.run(count, home)).rejects.toThrow("Simulated: `kv.put` on `main` fails");
    fault.clear();
    expect(await t.run(count, home)).toEqual({ seen: 1 });
    t.fail("kv.*");
    await expect(t.run(count, home)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    t.recover();
    expect(await t.run(count, home)).toEqual({ seen: 2 });
  });

  it("can lose the answer of a call the host did", async () => {
    const t = open();
    t.fail("kv.put", { error: "timeout", answerLost: true, times: 1 });
    await expect(t.run(count, home)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(await t.run(count, home)).toEqual({ seen: 1 });
  });

  it("reaches the mails too, which leave after the action", async () => {
    const t = open();
    t.fail("email.send", { times: 1 });
    await t.run(receipt, to);
    expect(t.outbox.email).toEqual([]);
    expect(t.logs.at(-1)).toMatchObject({ level: "error", message: "A mail could not be sent." });
    await t.run(receipt, to);
    expect(t.outbox.email).toHaveLength(1);
  });

  it("does not touch what the test itself reads and writes", async () => {
    const t = open();
    t.fail("database.*");
    await t.seed(orders, { id: "o1" });
    await expect(t.run(save, { id: "o2" })).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(await t.rows(orders)).toHaveLength(1);
  });

  it("comes after the checks of the host, and refuses a call that does not exist", async () => {
    const t = open({ grants: { except: ["email.send"] } });
    t.fail("email.send");
    await expect(t.run(receipt, to)).rejects.toMatchObject({ code: "FORBIDDEN" });
    // @ts-expect-error: no such call
    expect(() => t.fail("mail.send")).toThrow("No call `mail.send` can fail");
  });

  it("can fail one address only", async () => {
    const t = open({ http: { "api.pay.example": json({}), "*.geo.example": json({}) } });
    t.fail("http.fetch", { on: "api.pay.example", error: "timeout" });
    await expect(t.run(ask, { url: "https://api.pay.example/x" })).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
    expect(await t.run(ask, { url: "https://a.geo.example/x" })).toMatchObject({ status: 200 });
    expect(t.http.calls).toHaveLength(1);
  });
});

describe("the world outside of a test", () => {
  it("answers by address, one answer after the other, and keeps the calls", async () => {
    const t = open({
      http: {
        "POST api.pay.example/charges": [status(503), down("timeout"), json({ id: "ch_1" })],
        "api.pay.example/charges": status(200, "list"),
        "*.geo.example/city/*": (request) => json({ at: new URL(request.url).pathname }),
      },
    });
    const charge = { url: "https://api.pay.example/charges?key=k", method: "POST" };
    expect(await t.run(ask, charge)).toEqual({ status: 503, text: "" });
    await expect(t.run(ask, charge)).rejects.toMatchObject({
      code: "UNAVAILABLE",
      details: { diagnostic: "SF4014" },
    });
    // The last answer stays.
    for (let i = 0; i < 2; i += 1)
      expect(await t.run(ask, charge)).toEqual({ status: 200, text: '{"id":"ch_1"}' });
    expect(await t.run(ask, { url: "https://api.pay.example/charges" })).toMatchObject({
      text: "list",
    });
    expect(await t.run(ask, { url: "https://eu.geo.example/city/lyon" })).toMatchObject({
      text: '{"at":"/city/lyon"}',
    });
    expect(t.http.calls).toHaveLength(6);
    expect(t.http.calls[0]).toMatchObject({ method: "POST", url: charge.url });
    expect(t.http.calls[0]!.json()).toEqual({ cents: 100 });
  });

  it("names an address that has no answer, and takes one later", async () => {
    const t = open();
    const url = "https://api.pay.example/refunds?page=2";
    await expect(t.run(ask, { url })).rejects.toThrow(`No answer is prepared for GET ${url}`);
    t.http.reply("api.pay.example/refunds?page=1", json([]));
    await expect(t.run(ask, { url })).rejects.toMatchObject({ code: "UNAVAILABLE" });
    t.http.reply("api.pay.example/refunds?page=2", json(["r1"]));
    expect(await t.run(ask, { url })).toMatchObject({ text: '["r1"]' });
    expect(() => t.http.reply("get the page", json([]))).toThrow("is no address");
  });
});
