import { expect, test } from "vitest";

import { app } from "./app.ts";
import { query } from "./operations.ts";
import { json, testApp } from "./testing.ts";
import { z } from "zod";

const orders = query(
  { name: "orders.list", description: "The open orders.", access: "read", input: z.object({}) },
  async (_, ctx) => {
    if (!(await ctx.connectors.erp!.status()).connected) return "not connected";
    const response = await ctx.connectors.erp!.fetch("/orders?open=1");
    return response.json();
  },
);
const order = query(
  { name: "orders.add", description: "Orders.", access: "read", input: z.object({}) },
  async (_, ctx) => {
    const response = await ctx.connectors.erp!.fetch("/orders", { json: { sku: "A1" } });
    return response.status;
  },
);
const crm = app({
  id: "moreau.crm",
  name: "CRM",
  modules: [],
  permissions: { "connectors.use": { level: "sensitive", why: "Reads the ERP." } },
  connectors: { erp: { type: "http", mode: "application", why: "Reads the orders." } },
});

test("an app reaches an API through its connector, and never writes the key", async () => {
  const t = testApp({
    app: crm,
    definitions: [orders, order],
    connections: {
      erp: { url: "https://erp.test/api", auth: { kind: "bearer", token: "t-1" } },
    },
    http: {
      "GET erp.test/api/orders": json([{ id: 1 }]),
      "POST erp.test/api/orders": json({}, { status: 201 }),
    },
  });
  expect(await t.run(orders, {})).toEqual([{ id: 1 }]);
  expect(await t.run(order, {})).toBe(201);
  const [read, write] = t.http.calls;
  expect(read!.url).toBe("https://erp.test/api/orders?open=1");
  expect(read!.headers.get("authorization")).toBe("Bearer t-1");
  expect(write!.json()).toEqual({ sku: "A1" });
  expect(write!.headers.get("content-type")).toBe("application/json");
});

const mine = query(
  { name: "agenda.mine", description: "My visits.", access: "read", input: z.object({}) },
  async (_, { connectors }) => {
    const { connected, account, connectUrl } = await connectors.agenda!.status();
    if (!connected) return connectUrl;
    await connectors.agenda!.fetch("/calendar/v3/events");
    return account;
  },
);

test("each person calls with their own account", async () => {
  const t = testApp({
    app: app({
      id: "moreau.crm",
      name: "CRM",
      modules: [],
      permissions: { "connectors.use": { level: "sensitive", why: "Books visits." } },
      connectors: { agenda: { type: "google", mode: "delegated", why: "Books visits." } },
    }),
    definitions: [mine],
    personConnections: { marie: { agenda: { account: "marie@moreau.fr" } } },
    http: { "www.googleapis.com/calendar/v3/events": json([]) },
  });
  expect(await t.as({ id: "marie" }).run(mine, {})).toBe("marie@moreau.fr");
  expect(await t.as({ id: "paul" }).run(mine, {})).toBe("/_sf/connect/agenda");
  expect(t.http.calls).toHaveLength(1);
});

test("a connector nobody connected yet says so", async () => {
  const t = testApp({ app: crm, definitions: [orders, order] });
  expect(await t.run(orders, {})).toBe("not connected");
  await expect(t.run(order, {})).rejects.toMatchObject({ code: "NOT_CONNECTED" });
});
