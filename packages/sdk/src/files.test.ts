import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { Files } from "./context.ts";
import { action, app } from "./index.ts";
import { uploadFile, type UploadProgress } from "./pages/upload.ts";
import { testApp } from "./testing.ts";

const MIB = 1024 ** 2;

const drive = app({
  id: "moreau.drive",
  name: "Drive",
  modules: ["files"],
  resources: { blob: { maxSize: "40MB", types: ["text/*", "video/*"] } },
});

/** Runs `work` with the files of the app, as an action of it would. */
let work: (files: Files) => Promise<unknown> = async () => undefined;
const probe = action(
  { name: "files.probe", description: "Runs a test.", access: "read", input: z.object({}) },
  async (_input, { files }) => ((await work(files)) as {}) ?? null,
);

const setup = () => {
  const t = testApp({ app: drive, definitions: [probe] });
  const files = async <T>(task: (files: Files) => Promise<T>): Promise<T> => {
    let result: T | undefined;
    work = async (f) => {
      result = await task(f);
    };
    await t.run(probe, {});
    return result as T;
  };
  return { t, files };
};

const film = (size: number) =>
  Uint8Array.from({ length: size }, (_, i) => (i * 7 + (i >> 12)) & 255);
const same = (a: Uint8Array | null, b: Uint8Array) => a !== null && Buffer.compare(a, b) === 0;
const text = { contentType: "text/plain" };
const video = { contentType: "video/mp4" };

describe("ctx.files", () => {
  it("writes and reads a small file, its description and a range of it", async () => {
    const { files } = setup();
    const info = await files((f) =>
      f.put("a.txt", "0123456789", { ...text, metadata: { by: "ana" } }),
    );
    expect(info).toMatchObject({ key: "a.txt", size: 10, contentType: "text/plain" });
    expect(info.uploadedAt).toBeInstanceOf(Date);
    expect(await files((f) => f.head("a.txt"))).toEqual(info);
    const read = (range: object) =>
      files(async (f) => new TextDecoder().decode((await f.get("a.txt", { range }))!));
    expect(await read({ offset: 2, length: 3 })).toBe("234");
    expect(await read({ offset: 8 })).toBe("89");
    expect(await read({ offset: 50 })).toBe("");
    expect(await read({ length: 0 })).toBe("");
    expect(await files((f) => f.get("none"))).toBeNull();
    expect(await files((f) => f.stream("none"))).toBeNull();
    await files((f) => f.put("empty", "", text));
    expect(await files((f) => f.get("empty"))).toHaveLength(0);
  });

  it("writes and reads a big one, from memory, a Blob or a stream", async () => {
    const { files } = setup();
    const body = film(17 * MIB + 3);
    const sources = {
      bytes: body,
      blob: new Blob([body], { type: "video/mp4" }),
      stream: new Blob([body]).stream(),
    };
    for (const [key, source] of Object.entries(sources)) {
      const info = await files((f) => f.put(key, source, key === "blob" ? {} : video));
      expect(info).toMatchObject({ size: body.length, contentType: "video/mp4" });
      expect(same(await files((f) => f.get(key)), body)).toBe(true);
    }
    const streamed = await files(
      async (f) =>
        new Uint8Array(
          await new Response(await f.stream("bytes", { range: { offset: 5 } })).arrayBuffer(),
        ),
    );
    expect(same(streamed, body.subarray(5))).toBe(true);
  }, 30_000);

  it("holds a stream to the app's size on the way, and leaves nothing behind", async () => {
    const { files } = setup();
    const endless = new ReadableStream<Uint8Array>({
      pull: (c) => c.enqueue(new Uint8Array(MIB)),
    });
    await expect(files((f) => f.put("big", endless, video))).rejects.toMatchObject({
      code: "TOO_LARGE",
    });
    await expect(files((f) => f.put("a", "x", { contentType: "image/png" }))).rejects.toMatchObject(
      { code: "CONFLICT" },
    );
    expect(await files((f) => f.list())).toEqual([]);
  }, 30_000);

  it("does not replace a file when told not to", async () => {
    const { files } = setup();
    await files((f) => f.put("a", "1", text));
    await expect(
      files((f) => f.put("a", "2", { ...text, overwrite: false })),
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });

  it("lists every file, and browses folder by folder", async () => {
    const { files } = setup();
    for (const key of ["a.txt", "docs/1.txt", "docs/2.txt"])
      await files((f) => f.put(key, "x", text));
    expect(await files((f) => f.list("docs/"))).toEqual(["docs/1.txt", "docs/2.txt"]);
    const root = await files((f) => f.browse({ delimiter: "/" }));
    expect(root.files.map((x) => x.key)).toEqual(["a.txt"]);
    expect(root.folders).toEqual(["docs/"]);
    const page = await files((f) => f.browse({ limit: 2 }));
    expect(page.files).toHaveLength(2);
    const rest = await files((f) => f.browse({ cursor: page.cursor }));
    expect(rest.files.map((x) => x.key)).toEqual(["docs/2.txt"]);
  });
});

describe("a browser that sends and reads files", () => {
  it("sends a big file in parts, and goes on from what arrived after a cut", async () => {
    const { t, files } = setup();
    const body = film(30 * MIB);
    const file = new Blob([body]);
    const upload = await files((f) => f.upload("film.mp4", { size: file.size, ...video }));
    expect(upload).toMatchObject({ parts: 4, partSize: 8 * MIB, received: [] });
    // It crosses to the page as JSON.
    const given = JSON.parse(JSON.stringify(upload)) as typeof upload;

    const closed = new AbortController();
    let parts = 0;
    const first = uploadFile(given, file, {
      parallel: 1,
      signal: closed.signal,
      fetch: async (url, init) => {
        if (init.method === "PUT" && (parts += 1) === 3) closed.abort(new Error("closed"));
        return t.fetch(url, init);
      },
    });
    await expect(first).rejects.toThrow("closed");
    expect((await files((f) => f.uploadStatus(upload.id)))?.received.length).toBeGreaterThan(1);
    expect(await files((f) => f.head("film.mp4"))).toBeNull();

    const sent: string[] = [];
    const progress: UploadProgress[] = [];
    const done = await uploadFile(given, file, {
      onProgress: (p) => progress.push(p),
      fetch: (url, init) => {
        if (init.method === "PUT") sent.push(new URL(url).search);
        return t.fetch(url, init);
      },
    });
    expect(done).toMatchObject({ key: "film.mp4", size: file.size });
    expect(sent.length).toBeLessThan(4);
    expect(progress[0]!.sent).toBeGreaterThan(0);
    expect(progress.at(-1)).toEqual({ sent: file.size, total: file.size });
    expect(same(await files((f) => f.get("film.mp4")), body)).toBe(true);
    // Again, by a page that did not see the answer: the same file, nothing sent.
    sent.length = 0;
    expect(await uploadFile(given, file, { fetch: t.fetch })).toEqual(done);
  }, 30_000);

  it("sends again a part the network lost, not one that is refused", async () => {
    const { t, files } = setup();
    const file = new Blob([film(10)]);
    const upload = await files((f) => f.upload("a", { size: 10, ...video }));
    let lost = 0;
    await uploadFile(upload, file, {
      fetch: async (url, init) => {
        if (init.method === "PUT" && (lost += 1) === 1) throw new TypeError("network");
        return t.fetch(url, init);
      },
    });
    expect(lost).toBe(2);
    const other = await files((f) => f.upload("b", { size: 10, ...video }));
    expect(await files((f) => f.cancelUpload(other.id))).toBe(true);
    await expect(uploadFile(other, file, { fetch: t.fetch })).rejects.toMatchObject({
      name: "ApiError",
      status: 404,
      code: "NOT_FOUND",
    });
    await expect(uploadFile(upload, new Blob(["x"]), { fetch: t.fetch })).rejects.toThrow(
      "10 bytes",
    );
  });

  it("sends an empty file", async () => {
    const { t, files } = setup();
    const upload = await files((f) => f.upload("empty", { size: 0, ...text }));
    const done = await uploadFile(upload, new Blob([]), { fetch: t.fetch });
    expect(done).toMatchObject({ key: "empty", size: 0 });
    expect(await files((f) => f.head("empty"))).toMatchObject({ size: 0 });
  });

  it("downloads at an address until it expires, whole or in part", async () => {
    const { t, files } = setup();
    await files((f) => f.put("a.txt", "0123456789", text));
    const { url } = await files((f) => f.url("a.txt", { filename: "Été.txt" }));
    const whole = await t.fetch(url);
    expect(whole.headers.get("content-disposition")).toContain("%C3%89t%C3%A9.txt");
    expect(await whole.text()).toBe("0123456789");
    const part = await t.fetch(url, { headers: { range: "bytes=-3" } });
    expect([part.status, await part.text()]).toEqual([206, "789"]);
    await t.clock.advance(301_000);
    expect((await t.fetch(url)).status).toBe(403);
    // A new one, made at the clock of the test.
    const next = await files((f) => f.url("a.txt"));
    expect((await t.fetch(next.url)).status).toBe(200);
  });

  it("holds an upload in one go to the app's limits", async () => {
    const { t, files } = setup();
    const { url } = await files((f) => f.url("a", { method: "PUT" }));
    const send = (type: string) =>
      t.fetch(url, { method: "PUT", body: new Blob(["hi"], { type }) });
    expect((await send("image/png")).status).toBe(415);
    expect((await send("text/plain")).status).toBe(201);
    expect((await files((f) => f.head("a")))?.contentType).toBe("text/plain");
  });
});
