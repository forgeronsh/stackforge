import { afterEach, describe, expect, it, vi } from "vitest";

import type { BackupStore } from "./backup.ts";
import { appCode, loadedCode } from "./code.ts";
import { dispatch, type Dispatch } from "./dispatch.ts";
import type { AppCode } from "./hosts.ts";

const person = { id: "p1", session: "s1", levels: [], assurance: "none" };

function make(issue: () => Promise<unknown>, status = 200): Dispatch {
  return {
    request: new Request("https://app.forgeron.sh/api/x?token=secret", {
      method: "POST",
      body: "{}",
    }),
    host: { issueRequestTicket: issue, endRun: async () => {} } as unknown as Dispatch["host"],
    address: "moreau",
    hostName: "org/app",
    capability: () => ({}),
    later: () => {},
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

  it("answers 429 with the wait when the app or the person asked too much", async () => {
    const message = "Too many requests: wait 7 seconds.";
    const refused = { kind: "rate_limited", code: "SF4013", message, retry_after: 7 };
    const response = await dispatch(make(async () => ({ refused })));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("7");
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: "RATE_LIMITED", message },
    });
  });

  it("hands the app its own address with the request", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const origin = "https://app-moreau.forgeron.run";
    const entrypoint = vi.fn<AppCode["entrypoint"]>(() => ({
      fetch: async () => new Response("ok"),
    }));
    const asked = make(async () => ({ ticket: "ticket", origin }));
    await dispatch({ ...asked, code: { entrypoint } });
    expect(entrypoint).toHaveBeenCalledWith({ host: {}, origin });
  });

  it("logs one line per request, without the query", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await dispatch(make(async () => ({ ticket: "ticket" }), 201));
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
  const run = async (SF_APP_TAIL?: string) => {
    await appCode({ SF_APP_CODE: "loader", SF_LOADER, SF_APP_TAIL }, store, "d1", "acme/app")
      .entrypoint({ host: null })
      .fetch(new Request("https://x/"));
    await new Promise((r) => setTimeout(r, 0));
  };

  it("passes the SF_APP_TAIL service binding, and none without it", async () => {
    seen.length = 0;
    await run("SERVICE");
    await run();
    expect(seen).toEqual([["SERVICE"], undefined]);
  });
});
