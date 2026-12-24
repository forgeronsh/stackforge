import { describe, expect, it } from "vitest";

import { fakeBucket } from "../test/fake-bucket.ts";
import { backUpFiles, backedUpRefs, r2FileStore, restoreFiles, tryFiles } from "./files.ts";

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

  it("tries a bucket and leaves nothing in it", async () => {
    const { bucket, objects, uploads } = fakeBucket();
    expect(await tryFiles(bucket)).toBeNull();
    expect(objects.size + uploads.size).toBe(0);
  });

  it("answers no more bytes than asked, and nothing past the end", async () => {
    const store = r2FileStore(fakeBucket().bucket, "h");
    await store.put("main", file("k", "0123456789"));
    await expect(store.get("main", "k", undefined, 9)).rejects.toMatchObject({
      error: { kind: "too_large" },
    });
    const tail = await store.get("main", "k", { offset: 8, length: 100 }, 9);
    expect(new TextDecoder().decode(tail?.body)).toBe("89");
    const past = await store.get("main", "k", { offset: 10 }, 9);
    expect(past?.info.size).toBe(10);
    expect(past?.body).toHaveLength(0);
  });

  it("makes a file of its parts, and says when parts are lost", async () => {
    const { bucket, uploads } = fakeBucket();
    const store = r2FileStore(bucket, "h");
    const big = new Uint8Array(6 * 1024 ** 2).fill(1);
    const last = bytes("end");
    const about = { key: "big", contentType: "video/mp4", metadata: { by: "test" } };
    const upload = await store.startUpload("main", about);
    const parts = [
      { part: 1, size: big.length, etag: await store.putPart("main", "big", upload, 1, big) },
      { part: 2, size: last.length, etag: await store.putPart("main", "big", upload, 2, last) },
    ];
    expect(await store.head("main", "big")).toBeNull();
    const lost = [parts[0]!, { ...parts[1]!, etag: "other" }];
    await expect(store.finishUpload("main", "big", upload, lost)).rejects.toMatchObject({
      upload: false,
    });
    expect(await store.finishUpload("main", "big", upload, parts)).toMatchObject({
      size: big.length + 3,
      content_type: "video/mp4",
      metadata: { by: "test" },
      etag: expect.stringMatching(/^[0-9a-f]{32}-2$/),
    });
    await expect(store.finishUpload("main", "big", upload, parts)).rejects.toMatchObject({
      upload: true,
    });
    const other = await store.startUpload("main", about);
    await store.dropUpload("main", "big", other);
    await store.dropUpload("main", "big", other);
    expect(uploads.size).toBe(0);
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

  const MIB = 1024 ** 2;
  const large = (size: number) =>
    Uint8Array.from({ length: size }, (_, i) => (i * 31 + (i >> 13)) & 255);

  it("copy a file too big for one write in ranges, both ways", async () => {
    const live = fakeBucket();
    const saved = fakeBucket();
    const store = r2FileStore(live.bucket, "h1");
    const body = large(20 * MIB + 5);
    await store.put("main", { ...file("film"), body });
    const whole = 10 * MIB;
    const listed = await backUpFiles(live.bucket, "h1", saved.bucket, "acme", "tasks", whole);
    expect(saved.writes).toHaveLength(3);
    await store.delete("main", ["film"]);
    const missing = await restoreFiles(
      live.bucket,
      "h1",
      saved.bucket,
      "acme",
      "tasks",
      listed,
      whole,
    );
    expect(missing).toBe(0);
    const back = await store.get("main", "film");
    expect(back?.info).toMatchObject({ content_type: "text/plain", metadata: { by: "test" } });
    expect(Buffer.compare(back!.body, body)).toBe(0);
    expect(live.uploads.size + saved.uploads.size).toBe(0);
  });

  it("go on when one file cannot be copied, and a restore leaves that file alone", async () => {
    const live = fakeBucket();
    const saved = fakeBucket();
    const store = r2FileStore(live.bucket, "h1");
    await store.put("main", file("bad", "bad"));
    await store.put("main", file("good", "good"));
    const read = live.bucket.get.bind(live.bucket);
    live.bucket.get = (async (key: string, o: R2GetOptions) => {
      if (key.endsWith("/bad")) throw new Error("internal error (10001)");
      return read(key, o);
    }) as never;
    const listed = await backUpFiles(live.bucket, "h1", saved.bucket, "acme", "tasks");
    expect(listed.map((f) => [f.path, f.missed ?? false])).toEqual([
      ["main/bad", true],
      ["main/good", false],
    ]);
    expect(backedUpRefs("tasks", listed)).toHaveLength(1);
    expect(await restoreFiles(live.bucket, "h1", saved.bucket, "acme", "tasks", listed)).toBe(0);
    expect(live.objects.size).toBe(2);
  });

  it("take a file written again meanwhile as it is now", async () => {
    const live = fakeBucket();
    const saved = fakeBucket();
    const store = r2FileStore(live.bucket, "h1");
    await store.put("main", file("a", "old"));
    const read = live.bucket.get.bind(live.bucket);
    let changed = false;
    live.bucket.get = (async (key: string, o: R2GetOptions) => {
      if (!changed) {
        changed = true;
        await store.put("main", file("a", "new"));
      }
      return read(key, o);
    }) as never;
    const listed = await backUpFiles(live.bucket, "h1", saved.bucket, "acme", "tasks");
    await store.delete("main", ["a"]);
    await restoreFiles(live.bucket, "h1", saved.bucket, "acme", "tasks", listed);
    expect(new TextDecoder().decode((await store.get("main", "a"))?.body)).toBe("new");
  });

  it("a restore does not copy again what did not change", async () => {
    const live = fakeBucket({ pageSize: 2 });
    const saved = fakeBucket();
    const store = r2FileStore(live.bucket, "h1");
    for (const key of ["a", "b", "c", "d", "e"]) await store.put("main", file(key, key));
    const listed = await backUpFiles(live.bucket, "h1", saved.bucket, "acme", "tasks");
    expect(listed).toHaveLength(5);
    await store.put("main", file("c", "changed"));
    live.writes.length = 0;
    expect(await restoreFiles(live.bucket, "h1", saved.bucket, "acme", "tasks", listed)).toBe(0);
    expect(live.writes).toEqual(["files/h1/main/c"]);
  });
});
