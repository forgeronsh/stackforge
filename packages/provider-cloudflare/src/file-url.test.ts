import { Failure, HostState, Uploads } from "@stackforge/host-core";
import { memorySqlite } from "@stackforge/testing";
import { describe, expect, it } from "vitest";

import { fakeBucket } from "../test/fake-bucket.ts";
import {
  openFileUrl,
  serveFileUrl,
  signFileUrl,
  type FileClaims,
  type UploadAnswer,
  type UploadHost,
} from "./file-url.ts";
import { r2FileStore } from "./files.ts";

const SECRET = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 3 + 1)));
const NOW = Date.parse("2026-12-20T09:00:00Z");
const claims = (over: Partial<FileClaims> = {}): FileClaims => ({
  h: "host1",
  r: "main",
  k: "a/report.pdf",
  m: "PUT",
  e: NOW + 60_000,
  l: { maxBytes: 10, types: ["application/pdf"] },
  ...over,
});

function bucket() {
  const { bucket: made, objects } = fakeBucket();
  return { bucket: made, kept: objects };
}

const put = (body: string, type: string | null) =>
  new Request("https://tasks-acme.forgeron.sh/_sf/files/x", {
    method: "PUT",
    body,
    headers: { "content-length": String(body.length), ...(type ? { "content-type": type } : {}) },
  });

describe("file addresses", () => {
  it("open for the platform that signed them, until they expire", async () => {
    const token = await signFileUrl(SECRET, claims());
    expect(await openFileUrl(SECRET, token, NOW)).toEqual(claims());
    expect(await openFileUrl(SECRET, token, NOW + 60_001)).toBeNull();
  });

  it("refuse a changed token, another secret, and a malformed one", async () => {
    const token = await signFileUrl(SECRET, claims());
    const [body, mac] = token.split(".") as [string, string];
    const forged = btoa(JSON.stringify({ ...claims(), k: "other" }))
      .replaceAll("=", "")
      .replaceAll("+", "-")
      .replaceAll("/", "_");
    expect(await openFileUrl(SECRET, `${forged}.${mac}`, NOW)).toBeNull();
    expect(await openFileUrl(SECRET, body, NOW)).toBeNull();
    expect(await openFileUrl(SECRET, "nope", NOW)).toBeNull();
    const other = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 9)));
    expect(await openFileUrl(other, token, NOW)).toBeNull();
  });
});

describe("serving a file address", () => {
  it("keeps an upload under files/<host>/<resource>/<key>", async () => {
    const { bucket: b, kept } = bucket();
    const reply = await serveFileUrl(put("0123456789", "application/pdf"), claims(), b);
    expect(reply.status).toBe(201);
    expect([...kept.keys()]).toEqual(["files/host1/main/a/report.pdf"]);
  });

  it("refuses an upload over the size, of another type, or without a length", async () => {
    const { bucket: b } = bucket();
    expect((await serveFileUrl(put("x".repeat(11), "application/pdf"), claims(), b)).status).toBe(
      413,
    );
    expect((await serveFileUrl(put("x", "text/plain"), claims(), b)).status).toBe(415);
    const chunked = new Request("https://x.test/", { method: "PUT", body: "x" });
    chunked.headers.delete("content-length");
    expect((await serveFileUrl(chunked, claims(), b)).status).toBe(411);
  });

  it("holds the upload to the type the address asked for", async () => {
    const { bucket: b } = bucket();
    const wanted = claims({ t: "application/pdf" });
    expect((await serveFileUrl(put("x", "image/png"), wanted, b)).status).toBe(415);
  });

  it("serves a download safely, and a PUT address does not download", async () => {
    const { bucket: b } = bucket();
    await serveFileUrl(put("hello", "text/html"), claims({ l: undefined }), b);
    const get = claims({ m: "GET" });
    const reply = await serveFileUrl(new Request("https://x.test/"), get, b);
    expect(reply.status).toBe(200);
    expect(await reply.text()).toBe("hello");
    expect(reply.headers.get("content-disposition")).toBe("attachment");
    expect(reply.headers.get("x-content-type-options")).toBe("nosniff");
    expect(reply.headers.get("content-security-policy")).toContain("sandbox");
    expect((await serveFileUrl(new Request("https://x.test/"), claims(), b)).status).toBe(405);
    expect(
      (await serveFileUrl(new Request("https://x.test/"), claims({ m: "GET", k: "no" }), b)).status,
    ).toBe(404);
  });

  it("serves a range, for a player or a download that goes on", async () => {
    const { bucket: b } = bucket();
    await serveFileUrl(put("0123456789", "video/mp4"), claims({ l: undefined }), b);
    const get = claims({ m: "GET", n: "Démo.mp4" });
    const ask = (headers: Record<string, string>) =>
      serveFileUrl(new Request("https://x.test/", { headers }), get, b);
    const part = await ask({ range: "bytes=2-4" });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 2-4/10");
    expect(part.headers.get("content-length")).toBe("3");
    expect(part.headers.get("content-disposition")).toBe(
      `attachment; filename="D_mo.mp4"; filename*=UTF-8''D%C3%A9mo.mp4`,
    );
    expect(await part.text()).toBe("234");
    expect((await ask({ range: "bytes=10-" })).status).toBe(416);
    // The file changed since the first piece: the whole new one, not a mix.
    expect((await ask({ range: "bytes=2-4", "if-range": '"other"' })).status).toBe(200);
  });
});

describe("the address of an upload in parts", () => {
  const MIB = 1024 ** 2;
  const at = "https://tasks-acme.forgeron.sh/_sf/files/x";
  const setup = () => {
    const made = fakeBucket();
    let counter = 0;
    let now = "2026-12-20T09:00:00Z";
    const clock = { now: () => now, nextId: (p: string) => `${p}_${(counter += 1)}` };
    const state = new HostState(memorySqlite(), clock);
    const uploads = new Uploads(
      state.uploads,
      r2FileStore(made.bucket, "host1"),
      { maxBytes: 100 * MIB, types: ["video/*"] },
      clock,
      async () => undefined,
    );
    const answer = async <T>(work: () => T | Promise<T>): Promise<UploadAnswer<T>> => {
      try {
        return { ok: true, result: await work() };
      } catch (error) {
        if (Failure.is(error)) return { ok: false, error: error.error };
        throw error;
      }
    };
    const host: UploadHost = {
      uploadStatus: async (id) => uploads.status(id),
      uploadExpects: (id, part, size) => answer(() => uploads.expect(id, part, size)),
      uploadArrived: async (id, sent) => uploads.arrived(id, sent),
      uploadComplete: (id) => answer(() => uploads.complete(id)),
      uploadAbort: (id) => uploads.abort(id),
    };
    const send = (id: string, method: string, part?: number, body?: Uint8Array<ArrayBuffer>) =>
      serveFileUrl(
        new Request(part === undefined ? at : `${at}?part=${part}`, {
          method,
          ...(body === undefined
            ? {}
            : { body, headers: { "content-length": String(body.length) } }),
        }),
        claims({ m: "UPLOAD", k: "film.mp4", u: id }),
        made.bucket,
        host,
      );
    const later = (at: string) => {
      now = at;
    };
    return { ...made, uploads, send, later };
  };
  const film = (size: number) =>
    Uint8Array.from({ length: size }, (_, i) => (i * 7 + (i >> 12)) & 255);

  it("takes the parts in any order, says what arrived, and makes the file at the end", async () => {
    const { uploads, send, bucket: b } = setup();
    const body = film(17 * MIB);
    const { id, part_bytes, parts } = await uploads.open("main", {
      key: "film.mp4",
      size: body.length,
      content_type: "video/mp4",
      expires_seconds: 3600,
    });
    expect([part_bytes, parts]).toEqual([8 * MIB, 3]);
    const piece = (n: number) => body.slice((n - 1) * part_bytes, n * part_bytes);
    for (const n of [3, 1]) expect((await send(id, "PUT", n, piece(n))).status).toBe(200);
    // The browser was closed: it asks what is left.
    const state = (await (await send(id, "GET")).json()) as { upload: { received: number[] } };
    expect(state.upload.received).toEqual([1, 3]);
    const early = await send(id, "POST");
    expect(early.status).toBe(409);
    expect(JSON.stringify(await early.json())).toContain("part 2 missing");
    expect((await send(id, "PUT", 2, piece(2))).status).toBe(200);
    for (const _ of [1, 2]) {
      const done = await send(id, "POST");
      expect(done.status).toBe(201);
      expect(await done.json()).toMatchObject({
        object: { key: "film.mp4", size: body.length, content_type: "video/mp4" },
      });
    }
    const kept = await r2FileStore(b, "host1").get("main", "film.mp4");
    expect(Buffer.compare(kept!.body, body)).toBe(0);
    expect((await send(id, "PUT", 2, piece(2))).status).toBe(409);
  });

  it("refuses a part of another size, one too many, and an upload given up or expired", async () => {
    const { uploads, send, later } = setup();
    const open = () =>
      uploads.open("main", {
        key: "film.mp4",
        size: 9 * MIB,
        content_type: "video/mp4",
        expires_seconds: 60,
      });
    const { id } = await open();
    expect((await send(id, "PUT", 2, film(5))).status).toBe(400);
    expect((await send(id, "PUT", 3, film(5))).status).toBe(400);
    expect((await send(id, "PUT", undefined, film(5))).status).toBe(400);
    expect(await (await send(id, "DELETE")).json()).toEqual({ aborted: true });
    expect((await send(id, "PUT", 2, film(MIB))).status).toBe(409);
    expect((await send(id, "GET")).status).toBe(404);
    const next = await open();
    later("2026-12-20T09:01:00Z");
    expect((await send(next.id, "GET")).status).toBe(404);
    expect((await send(next.id, "POST")).status).toBe(409);
    expect((await send(next.id, "PATCH")).status).toBe(405);
  });
});
