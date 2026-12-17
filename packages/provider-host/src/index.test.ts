import { HostReply } from "@stackforge/contracts/host-api";
import { describe, expect, it, vi } from "vitest";

import { hostAddress, hostClient, hostClientFromEnv } from "./index.ts";

describe("hostClient", () => {
  it("posts a call to the op's path with the app's token, over the Unix socket", async () => {
    const fetch = vi.fn<
      (input: string, init: RequestInit & { unix?: string }) => Promise<Response>
    >(async () => Response.json({ ok: true, result: { value: null } }));
    const client = hostClient({ url: "unix:/tmp/host.sock", token: "sfh_1", fetch });
    const reply = await client.call({
      op: "kv.get",
      resource: "main",
      args: { key: "a" },
      ctx: { request_id: "r1", ticket: "t1" },
    });
    expect(reply).toEqual({ ok: true, result: { value: null } });
    expect(fetch).toHaveBeenCalledWith("http://host/host-api/1/kv.get", {
      method: "POST",
      headers: { authorization: "Bearer sfh_1", "content-type": "application/json" },
      body: JSON.stringify({
        resource: "main",
        args: { key: "a" },
        ctx: { request_id: "r1", ticket: "t1" },
      }),
      unix: "/tmp/host.sock",
    });
  });

  it("gives a refusal as a reply, and a host out of reach as `unavailable`", async () => {
    const refused = {
      ok: false,
      error: { kind: "unknown_op", code: "SF4002", message: "x", retryable: false },
    };
    const client = hostClient({
      url: "http://127.0.0.1:9/",
      token: "t",
      fetch: async () => Response.json(refused, { status: 404 }),
    });
    expect(await client.call({ op: "nope", resource: null, args: {} })).toEqual(refused);

    const down = hostClient({
      url: "http://127.0.0.1:9",
      token: "t",
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    const reply = await down.call({ op: "host.hello", resource: null, args: {} });
    expect(HostReply.parse(reply)).toMatchObject({
      ok: false,
      error: { kind: "unavailable", retryable: true },
    });

    const garbled = hostClient({
      url: "http://127.0.0.1:9",
      token: "t",
      fetch: async () => new Response("oops", { status: 502 }),
    });
    expect(await garbled.call({ op: "host.hello", resource: null, args: {} })).toMatchObject({
      ok: false,
      error: { kind: "internal" },
    });
  });

  it("reads its address and token from the environment", () => {
    expect(hostAddress("http://127.0.0.1:4401/")).toEqual({ origin: "http://127.0.0.1:4401" });
    expect(hostAddress("http://127.0.0.1:4401///")).toEqual({ origin: "http://127.0.0.1:4401" });
    expect(() => hostClientFromEnv({})).toThrow(/stackforge dev/);
    expect(
      hostClientFromEnv({ STACKFORGE_HOST_URL: "unix:/s", STACKFORGE_HOST_TOKEN: "t" }),
    ).toBeDefined();
  });
});
