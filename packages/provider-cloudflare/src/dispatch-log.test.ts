import { afterEach, describe, expect, it, vi } from "vitest";

import type { BackupStore } from "./backup.ts";
import { appCode, loadedCode } from "./code.ts";
import { dispatch, type Dispatch } from "./dispatch.ts";

const person = { id: "p1", session: "s1", levels: [], assurance: "none" };

function make(issue: () => Promise<string>, status = 200): Dispatch {
  return {
    request: new Request("https://app.forgeron.sh/api/x?token=secret", {
      method: "POST",
      body: "{}",
    }),
    host: { issueRequestTicket: issue } as unknown as Dispatch["host"],
    hostName: "org/app",
    capability: () => ({}),
    code: { entrypoint: () => ({ fetch: async () => new Response("ok", { status }) }) },
    person: person as unknown as Dispatch["person"],
  };
}

afterEach(() => vi.restoreAllMocks());

describe("dispatch logs", () => {
  it("says why the app is unavailable", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await dispatch(make(async () => Promise.reject(new Error("no config"))));
    expect(response.status).toBe(503);
    const line = JSON.parse(String(error.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(line).toMatchObject({
      source: "platform",
      event: "dispatch.unavailable",
      host: "org/app",
      error: "no config",
    });
  });

  it("logs one line per request, without the query", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await dispatch(make(async () => "ticket", 201));
    const text = String(log.mock.calls[0]?.[0]);
    expect(text).not.toContain("secret");
    expect(JSON.parse(text)).toMatchObject({
      source: "platform",
      event: "app.request",
      host: "org/app",
      method: "POST",
      path: "/api/x",
      status: 201,
    });
  });
});

describe("loadedCode tails", () => {
  it("passes the tail to the loader, and none without one", async () => {
    const seen: unknown[] = [];
    const loader = {
      get(_id: string, code: () => Promise<Record<string, unknown>>) {
        void code().then((c) => seen.push(c.tails));
        return { getEntrypoint: () => ({ fetch: async () => new Response("") }) };
      },
    };
    const modules = async () => ({ mainModule: "m.js", modules: {} });
    await loadedCode(loader, "a", modules, () => "TAIL")
      .entrypoint({ host: null })
      .fetch(new Request("https://x/"));
    await loadedCode(loader, "b", modules)
      .entrypoint({ host: null })
      .fetch(new Request("https://x/"));
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual([["TAIL"], undefined]);
  });
});

describe("appCode tails", () => {
  const store = {
    get: async () => new TextEncoder().encode('{"mainModule":"m.js","modules":{"m.js":{"js":""}}}'),
  } as unknown as BackupStore;
  const seen: unknown[] = [];
  const SF_LOADER = {
    get(_id: string, code: () => Promise<Record<string, unknown>>) {
      void code().then((c) => seen.push(c.tails));
      return { getEntrypoint: () => ({ fetch: async () => new Response("") }) };
    },
  };
  const run = async (exports?: Parameters<typeof appCode>[3], SF_APP_TAIL?: string) => {
    await appCode({ SF_APP_CODE: "loader", SF_LOADER, SF_APP_TAIL }, store, "d1", exports)
      .entrypoint({ host: null })
      .fetch(new Request("https://x/"));
    await new Promise((r) => setTimeout(r, 0));
  };

  it("uses ctx.exports of a worker, with the digest as props", async () => {
    seen.length = 0;
    await run({ AppLogTail: (o) => ({ tail: o.props.digest }) }, "SERVICE");
    expect(seen).toEqual([[{ tail: "d1" }]]);
  });

  it("uses the service binding where there is no ctx.exports (a Durable Object)", async () => {
    seen.length = 0;
    await run(undefined, "SERVICE");
    await run();
    expect(seen).toEqual([["SERVICE"], undefined]);
  });
});
