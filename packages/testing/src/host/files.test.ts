import { RecordingHeader } from "@stackforge/contracts/host-api";
import { HostState, stateFiles, withLegacyFiles } from "@stackforge/host-core";
import { describe, expect, it } from "vitest";

import { HostFake } from "./fake.ts";
import { memorySqlite } from "./sqlite.ts";

const header = RecordingHeader.parse({
  recording: "host-api/1",
  name: "files",
  description: "Limits of the files an app declares.",
  now: "2026-12-20T09:00:00Z",
  app: { id: "moreau.tasks", version: "1.0.0" },
  resources: [{ kind: "blob", name: "main" }],
});

const put = (host: HostFake, key: string, text: string, content_type?: string) =>
  host.call({
    op: "blob.put",
    resource: "main",
    args: {
      key,
      body: Buffer.from(text).toString("base64"),
      ...(content_type === undefined ? {} : { content_type }),
    },
  });

describe("the limits of an app's files", () => {
  const host = () =>
    new HostFake(header, { files: { maxBytes: 10, types: ["image/*", "application/pdf"] } });

  it("keeps a file within the size and the types declared", async () => {
    const reply = await put(host(), "a.pdf", "0123456789", "application/pdf");
    expect(reply.ok).toBe(true);
  });

  it("refuses a file over the size with too_large", async () => {
    const reply = await put(host(), "a.pdf", "01234567890", "application/pdf");
    expect(reply).toMatchObject({ ok: false, error: { kind: "too_large" } });
  });

  it("refuses a type the app did not declare, parameters ignored", async () => {
    const fake = host();
    expect(await put(fake, "a.txt", "hi", "text/plain")).toMatchObject({
      ok: false,
      error: { kind: "constraint_failed" },
    });
    expect(await put(fake, "b", "hi")).toMatchObject({ ok: false });
    expect((await put(fake, "c.png", "hi", "IMAGE/PNG; charset=binary")).ok).toBe(true);
  });

  it("limits nothing when the app declared nothing", async () => {
    const reply = await put(new HostFake(header), "a.txt", "x".repeat(1000), "text/plain");
    expect(reply.ok).toBe(true);
  });
});

describe("files an older host kept in SQLite", () => {
  it("move to the object store before the first op", async () => {
    const state = new HostState(memorySqlite(), {
      now: () => "2026-12-17T09:00:00Z",
      nextId: (p) => `${p}_1`,
    });
    state.putBlob("main", {
      key: "old.txt",
      body: new TextEncoder().encode("legacy"),
      contentType: "text/plain",
      metadata: {},
    });
    const kept = new Map<string, Uint8Array>();
    const store = withLegacyFiles(
      {
        ...stateFiles(new HostState(memorySqlite(), { now: () => "", nextId: (p) => p })),
        head: async () => null,
        get: async (_r, key) => {
          const body = kept.get(key);
          return body === undefined
            ? null
            : {
                body,
                info: {
                  key,
                  size: body.length,
                  etag: "e",
                  content_type: null,
                  uploaded_at: "",
                  metadata: {},
                },
              };
        },
        put: async (_r, f) => {
          kept.set(f.key, f.body);
          return {
            key: f.key,
            size: f.body.length,
            etag: "e",
            content_type: f.contentType,
            uploaded_at: "",
            metadata: f.metadata,
          };
        },
        delete: async () => 0,
        list: async () => ({ objects: [], prefixes: [], cursor: null }),
      },
      state,
    );
    const found = await store.get("main", "old.txt");
    expect(new TextDecoder().decode(found?.body)).toBe("legacy");
    expect(state.takeLegacyBlobs(10)).toEqual([]);
  });
});

describe("blob.url", () => {
  const url = (host: HostFake, args: Record<string, unknown>) =>
    host.call({ op: "blob.url", resource: "main", args: { key: "a.pdf", ...args } });
  const sign = (g: { key: string; method: string; expiresAt: string }) =>
    `https://x.test/${g.method}/${g.key}?until=${g.expiresAt}`;

  it("hands out nothing on a host that does not sign", async () => {
    expect(await url(new HostFake(header), { method: "PUT" })).toMatchObject({
      ok: false,
      error: { kind: "unavailable" },
    });
  });

  it("signs a PUT for a type the app accepts, for 5 minutes by default", async () => {
    const host = new HostFake(header, {
      files: { maxBytes: 10, types: ["application/pdf"] },
      fileUrl: sign,
    });
    expect(await url(host, { method: "PUT", content_type: "application/pdf" })).toEqual({
      ok: true,
      result: {
        url: "https://x.test/PUT/a.pdf?until=2026-12-20T09:05:00Z",
        method: "PUT",
        expires_at: "2026-12-20T09:05:00Z",
      },
    });
  });

  it("refuses a PUT for a type the app did not declare", async () => {
    const host = new HostFake(header, {
      files: { maxBytes: 10, types: ["application/pdf"] },
      fileUrl: sign,
    });
    expect(await url(host, { method: "PUT", content_type: "text/plain" })).toMatchObject({
      ok: false,
      error: { kind: "constraint_failed" },
    });
  });

  it("signs a GET only for a file that exists", async () => {
    const host = new HostFake(header, { fileUrl: sign });
    expect(await url(host, { method: "GET" })).toMatchObject({
      ok: false,
      error: { kind: "precondition_failed" },
    });
    await put(host, "a.pdf", "x", "application/pdf");
    expect((await url(host, { method: "GET" })).ok).toBe(true);
  });

  it("refuses an expiry past an hour", async () => {
    const host = new HostFake(header, { fileUrl: sign });
    expect(await url(host, { method: "GET", expires_seconds: 3601 })).toMatchObject({
      ok: false,
      error: { kind: "malformed_call" },
    });
  });
});
