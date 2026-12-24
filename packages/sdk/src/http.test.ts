import { describe, expect, it } from "vitest";
import { z } from "zod";

import { action, app } from "./index.ts";
import { testApp } from "./testing.ts";

const shop = app({
  id: "moreau.shop",
  name: "Shop",
  modules: ["orders"],
  permissions: {
    "network.fetch": {
      level: "sensitive",
      why: "Charge the orders.",
      targets: ["api.pay.fr", "*.files.fr"],
    },
  },
});

const call = action(
  {
    name: "orders.call",
    description: "Call an address.",
    access: "read",
    input: z.object({
      url: z.string(),
      redirect: z.enum(["follow", "manual", "error"]).optional(),
    }),
  },
  async (input, { http }) => {
    const reply = await http.fetch(input.url, {
      method: "POST",
      headers: { authorization: "Bearer k1", "content-type": "application/json" },
      body: JSON.stringify({ cents: 100 }),
      ...(input.redirect === undefined ? {} : { redirect: input.redirect }),
    });
    return { status: reply.status, url: reply.url, text: await reply.text() };
  },
);

const seen: { url: string; method: string; authorization: string | null; body: string }[] = [];
const world = async (url: string, init: RequestInit) => {
  const request = new Request(url, init);
  seen.push({
    url,
    method: request.method,
    authorization: request.headers.get("authorization"),
    body: await request.text(),
  });
  if (url === "https://api.pay.fr/moved")
    return new Response(null, {
      status: 302,
      headers: { location: "https://eu.files.fr/receipt" },
    });
  if (url === "https://api.pay.fr/kept")
    return new Response(null, { status: 307, headers: { location: "/charge" } });
  if (url === "https://api.pay.fr/away")
    return new Response(null, { status: 302, headers: { location: "https://evil.org/" } });
  if (url === "https://api.pay.fr/loop")
    return new Response(null, { status: 307, headers: { location: "/loop" } });
  if (url === "https://api.pay.fr/empty") return new Response(null, { status: 204 });
  if (url === "https://api.pay.fr/down") throw new TypeError("fetch failed");
  return new Response(`${request.method} ${new URL(url).pathname}`);
};

describe("ctx.http.fetch", () => {
  const t = testApp({ app: shop, definitions: [call], fetch: world });
  const run = (url: string, redirect?: "manual" | "error") => {
    seen.length = 0;
    return t.run(call, { url, ...(redirect === undefined ? {} : { redirect }) });
  };

  it("calls a declared host through the host, and the host audits its name", async () => {
    expect(await run("https://api.pay.fr/charge?card=4242")).toEqual({
      status: 200,
      url: "https://api.pay.fr/charge?card=4242",
      text: "POST /charge",
    });
    expect(seen).toEqual([
      {
        url: "https://api.pay.fr/charge?card=4242",
        method: "POST",
        authorization: "Bearer k1",
        body: '{"cents":100}',
      },
    ]);
    const last = t.audit.at(-1);
    expect(last).toMatchObject({ op: "http.fetch", decision: "allow", resource: "api.pay.fr" });
    expect(JSON.stringify(t.audit)).not.toContain("4242");
  });

  it("follows a redirect as fetch does, without the credentials on another host", async () => {
    expect(await run("https://api.pay.fr/moved")).toMatchObject({
      url: "https://eu.files.fr/receipt",
      text: "GET /receipt",
    });
    expect(seen[1]).toMatchObject({ method: "GET", authorization: null, body: "" });
    expect(await run("https://api.pay.fr/kept")).toMatchObject({ text: "POST /charge" });
    expect(seen[1]).toMatchObject({ authorization: "Bearer k1", body: '{"cents":100}' });
  });

  it("checks where a redirect leads, and lets the app handle it", async () => {
    await expect(run("https://api.pay.fr/away")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(seen.map((s) => s.url)).toEqual(["https://api.pay.fr/away"]);
    expect(await run("https://api.pay.fr/away", "manual")).toMatchObject({ status: 302 });
    await expect(run("https://api.pay.fr/away", "error")).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
    await expect(run("https://api.pay.fr/loop")).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(seen).toHaveLength(6);
  });

  it("says what went wrong", async () => {
    await expect(run("https://evil.org/")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(seen).toEqual([]);
    await expect(run("https://api.pay.fr/down")).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(await run("https://api.pay.fr/empty")).toMatchObject({ status: 204, text: "" });
    // Without a world, a test reaches nothing.
    const alone = testApp({ app: shop, definitions: [call] });
    await expect(alone.run(call, { url: "https://api.pay.fr/x" })).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
  });
});
