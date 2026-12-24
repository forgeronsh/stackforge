import { AsyncLocalStorage } from "node:async_hooks";

import { HostFake } from "@stackforge/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StackforgeError, action, app, z } from "./index.ts";
import { plain } from "./runtime/telemetry.ts";
import { testApp } from "./testing.ts";
import { createWorker } from "./worker.ts";

const shop = app({
  id: "moreau.shop",
  name: "Shop",
  modules: ["orders"],
  interfaces: ["web", "mcp"],
});

const order = action(
  {
    name: "orders.create",
    description: "Creates an order.",
    access: "write",
    input: z.object({ title: z.string() }),
  },
  async ({ title }, { logger, telemetry }) => {
    if (title === "crash") {
      const cause = new Error("the drawer is stuck");
      throw new TypeError("no price", { cause });
    }
    if (title === "refused") throw new StackforgeError("CONFLICT", "Already ordered.");
    logger.info("Order created", { title, at: new Date(0), error: new Error("not a problem") });
    const price = await telemetry.trace("price", async () => 42);
    telemetry.count("orders.created");
    telemetry.count("orders.total", price);
    await new Promise((resolve) => setTimeout(resolve, 5));
    console.log("priced", title, { price });
    return price;
  },
);

afterEach(() => vi.restoreAllMocks());

function serve(refuses = false) {
  const host = new HostFake({
    recording: "host-api/1",
    name: "worker",
    description: "An app that logs",
    now: "2027-01-01T09:00:00Z",
    app: { id: "moreau.shop", version: "1.0.0" },
    resources: [],
  });
  const worker = createWorker({
    definitions: [shop, order],
    connect: () => ({
      call: async (call) =>
        refuses
          ? {
              ok: false,
              error: { kind: "unknown_op", code: "SF4001", message: "", retryable: false },
            }
          : host.call(call),
    }),
  });
  const run = async (id: string, title: string, cloud = false) => {
    const later: Promise<unknown>[] = [];
    const response = await worker.fetch(
      new Request("http://app/api/orders.create", {
        method: "POST",
        headers: { "x-stackforge-request-id": id },
        body: JSON.stringify({ title }),
      }),
      { dev: true },
      {
        waitUntil: (work: Promise<unknown>) => later.push(work),
        ...(cloud ? { props: { host: { call: (call: unknown) => host.call(call) } } } : {}),
      },
    );
    await Promise.all(later);
    return response;
  };
  return { host, run };
}

describe("the log of a run", () => {
  it("reaches the host with the lines, spans and counters of the request", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { host, run } = serve();
    expect((await run("r1", "Roof")).status).toBe(200);
    const detail = host.telemetry.run("r1");
    expect(detail?.run.lines[0]).toMatchObject({
      level: "info",
      message: "Order created",
      fields: {
        title: "Roof",
        at: "1970-01-01T00:00:00.000Z",
        error: { name: "Error", message: "not a problem" },
      },
    });
    expect(detail?.spans).toMatchObject([{ name: "price", ok: true }]);
    expect(host.telemetry.metrics({ step: "minute" }).counts).toEqual({
      "orders.created": 1,
      "orders.total": 42,
    });
  });

  it("groups the errors nobody expected, with their cause, and not the refusals", async () => {
    const printed = vi.spyOn(console, "log").mockImplementation(() => {});
    const { host, run } = serve();
    expect((await run("r1", "crash")).status).toBe(500);
    expect((await run("r2", "crash")).status).toBe(500);
    expect((await run("r3", "refused")).status).toBe(409);
    // A refusal is an answer: its reason is in the log.
    expect(host.telemetry.run("r3")?.run).toMatchObject({
      error: null,
      lines: [{ level: "info", message: "CONFLICT: Already ordered." }],
    });
    const errors = host.telemetry.errors();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ type: "TypeError", message: "no price", count: 2 });
    expect(errors[0]?.stack).toContain("Caused by: Error: the drawer is stuck");
    expect(String(printed.mock.calls[0]?.[0])).toContain("no price");
  });

  it("prints the lines once when the host is too old to keep them", async () => {
    const printed = vi.spyOn(console, "log").mockImplementation(() => {});
    const { run } = serve(true);
    await run("r1", "Roof");
    const lines = printed.mock.calls.filter(([line]) => String(line).includes("Order created"));
    expect(lines).toHaveLength(1);
  });

  it("puts what console.log prints in the run that wrote it, even with others going on", async () => {
    const symbol = Symbol.for("stackforge.run-context");
    const scope = globalThis as Record<symbol, unknown>;
    scope[symbol] = new AsyncLocalStorage();
    const printed = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const { host, run } = serve();
      await Promise.all([run("r1", "Roof", true), run("r2", "Door", true)]);
      for (const [id, title] of [
        ["r1", "Roof"],
        ["r2", "Door"],
      ] as const)
        expect(host.telemetry.run(id)?.run.lines[1]).toMatchObject({
          level: "info",
          message: `priced ${title}`,
          fields: { price: 42 },
        });
      // In the cloud, the platform's own log no longer holds what an app says of its people.
      expect(printed).not.toHaveBeenCalled();
    } finally {
      delete scope[symbol];
    }
  });

  it("is there for a test to read", async () => {
    const test = testApp({ app: shop, definitions: [order] });
    await test.run(order, { title: "Roof" });
    expect(test.telemetry.counts).toEqual({ "orders.created": 1, "orders.total": 42 });
    expect(test.telemetry.spans).toMatchObject([{ name: "price", ok: true }]);
  });
});

describe("plain", () => {
  it("writes any value as JSON", () => {
    const loop: Record<string, unknown> = { n: 1n, f: () => 1, u: undefined, x: Number.NaN };
    loop["self"] = loop;
    loop["bytes"] = new Uint8Array(3);
    loop["map"] = new Map([["a", new Set([1])]]);
    expect(plain(loop)).toEqual({
      n: "1",
      f: "() => 1",
      u: null,
      x: "NaN",
      self: "[…]",
      bytes: "[3 bytes]",
      map: { a: [1] },
    });
  });
});
