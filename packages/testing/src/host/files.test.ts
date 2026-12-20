import { RecordingHeader } from "@stackforge/contracts/host-api";
import { HostState, withLegacyFiles } from "@stackforge/host-core";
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
    state.blob("blob.put", "main", {
      key: "old.txt",
      body: btoa("legacy"),
      content_type: "text/plain",
    });
    const kept = new Map<string, Uint8Array>();
    const store = withLegacyFiles(
      {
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
