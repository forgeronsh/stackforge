import { describe, expect, it } from "vitest";

import { backUpFiles, backedUpRefs, r2FileStore, restoreFiles } from "./files.ts";

interface Stored {
  bytes: Uint8Array;
  contentType: string | undefined;
  custom: Record<string, string>;
  etag: string;
}

/** The part of R2 the file store uses, in memory. */
function fakeBucket() {
  const objects = new Map<string, Stored>();
  let counter = 0;
  const meta = (key: string, o: Stored) => ({
    key,
    size: o.bytes.length,
    etag: o.etag,
    uploaded: new Date("2026-12-20T09:00:00Z"),
    httpMetadata: o.contentType === undefined ? {} : { contentType: o.contentType },
    customMetadata: o.custom,
  });
  const bucket = {
    async head(key: string) {
      const o = objects.get(key);
      return o === undefined ? null : meta(key, o);
    },
    async get(key: string, options: { range?: { offset: number; length?: number } } = {}) {
      const o = objects.get(key);
      if (o === undefined) return null;
      const r = options.range;
      const part = r
        ? o.bytes.slice(r.offset, r.length === undefined ? undefined : r.offset + r.length)
        : o.bytes;
      return {
        ...meta(key, o),
        body: new Blob([part as Uint8Array<ArrayBuffer>]).stream(),
        arrayBuffer: async () =>
          part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength),
      };
    },
    async put(
      key: string,
      input: Uint8Array | ReadableStream,
      options: {
        onlyIf?: { etagDoesNotMatch?: string; etagMatches?: string };
        httpMetadata?: { contentType?: string };
        customMetadata?: Record<string, string>;
      } = {},
    ) {
      const value =
        input instanceof Uint8Array
          ? input
          : new Uint8Array(await new Response(input).arrayBuffer());
      const current = objects.get(key);
      if (options.onlyIf?.etagDoesNotMatch === "*" && current) return null;
      if (options.onlyIf?.etagMatches !== undefined && current?.etag !== options.onlyIf.etagMatches)
        return null;
      counter += 1;
      const stored: Stored = {
        bytes: value,
        contentType: options.httpMetadata?.contentType,
        custom: options.customMetadata ?? {},
        etag: `etag${counter}`,
      };
      objects.set(key, stored);
      return meta(key, stored);
    },
    async delete(keys: string[]) {
      for (const k of keys) objects.delete(k);
    },
    async list(o: { prefix: string; delimiter?: string; limit: number }) {
      const keys = [...objects.keys()].filter((k) => k.startsWith(o.prefix)).sort();
      const delimited = new Set<string>();
      const found: ReturnType<typeof meta>[] = [];
      for (const k of keys) {
        const rest = k.slice(o.prefix.length);
        const cut = o.delimiter ? rest.indexOf(o.delimiter) : -1;
        if (cut >= 0) delimited.add(o.prefix + rest.slice(0, cut + 1));
        else found.push(meta(k, objects.get(k) as Stored));
      }
      return {
        objects: found.slice(0, o.limit),
        delimitedPrefixes: [...delimited],
        truncated: false,
        cursor: undefined,
      };
    },
  };
  return { bucket: bucket as unknown as R2Bucket, objects };
}

const bytes = (text: string) => new TextEncoder().encode(text);
const file = (key: string, text = "hello") => ({
  key,
  body: bytes(text),
  contentType: "text/plain",
  metadata: { by: "test" },
});

describe("the files of an App Host on R2", () => {
  it("keeps, reads, ranges, lists and deletes under the host's own prefix", async () => {
    const { bucket, objects } = fakeBucket();
    const store = r2FileStore(bucket, "host1");
    const saved = await store.put("main", file("a/b.txt", "0123456789"));
    expect(saved).toMatchObject({ key: "a/b.txt", size: 10, content_type: "text/plain" });
    expect([...objects.keys()]).toEqual(["files/host1/main/a/b.txt"]);

    const range = await store.get("main", "a/b.txt", { offset: 2, length: 3 });
    expect(new TextDecoder().decode(range?.body)).toBe("234");
    expect(await store.get("main", "nope")).toBeNull();

    await store.put("main", file("c.txt"));
    const listed = await store.list("main", {
      prefix: "",
      delimiter: "/",
      cursor: null,
      limit: 100,
    });
    expect(listed.objects.map((o) => o.key)).toEqual(["c.txt"]);
    expect(listed.prefixes).toEqual(["a/"]);

    expect(await store.delete("main", ["a/b.txt", "missing"])).toBe(1);
    expect(await store.head("main", "a/b.txt")).toBeNull();
  });

  it("does not see the files of another host", async () => {
    const { bucket } = fakeBucket();
    await r2FileStore(bucket, "one").put("main", file("x"));
    expect(await r2FileStore(bucket, "two").head("main", "x")).toBeNull();
  });

  it("answers null when a precondition fails", async () => {
    const store = r2FileStore(fakeBucket().bucket, "h");
    const first = await store.put("main", file("k"));
    expect(await store.put("main", { ...file("k"), ifNoneMatch: "*" })).toBeNull();
    expect(await store.put("main", { ...file("k"), ifMatch: "wrong" })).toBeNull();
    expect(await store.put("main", { ...file("k"), ifMatch: first?.etag })).not.toBeNull();
  });
});

describe("backups of the files", () => {
  it("copy the bytes once, list them, and put them back after a loss", async () => {
    const live = fakeBucket();
    const saved = fakeBucket();
    const store = r2FileStore(live.bucket, "h1");
    await store.put("main", file("a.txt", "alpha"));
    await store.put("main", file("b.txt", "beta"));

    const listed = await backUpFiles(live.bucket, "h1", saved.bucket, "acme", "tasks");
    expect(listed.map((f) => f.path).sort()).toEqual(["main/a.txt", "main/b.txt"]);
    expect(backedUpRefs("tasks", listed)).toHaveLength(2);
    expect([...saved.objects.keys()].every((k) => k.startsWith("acme.files/tasks/"))).toBe(true);
    // Again: nothing is copied twice.
    const before = saved.objects.size;
    await backUpFiles(live.bucket, "h1", saved.bucket, "acme", "tasks");
    expect(saved.objects.size).toBe(before);

    // Lost a file, and made another since.
    await store.delete("main", ["a.txt"]);
    await store.put("main", file("later.txt"));
    expect(await restoreFiles(live.bucket, "h1", saved.bucket, "acme", "tasks", listed)).toBe(0);
    const back = await store.get("main", "a.txt");
    expect(new TextDecoder().decode(back?.body)).toBe("alpha");
    expect(back?.info.content_type).toBe("text/plain");
    expect(await store.head("main", "later.txt")).toBeNull();
  });
});
