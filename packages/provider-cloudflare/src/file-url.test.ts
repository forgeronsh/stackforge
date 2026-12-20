import { describe, expect, it } from "vitest";

import { openFileUrl, serveFileUrl, signFileUrl, type FileClaims } from "./file-url.ts";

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

/** The part of R2 the address uses, in memory. */
function bucket() {
  const kept = new Map<string, { bytes: Uint8Array; type: string | undefined }>();
  return {
    kept,
    bucket: {
      async put(key: string, body: ReadableStream | null, o?: R2PutOptions) {
        const bytes = new Uint8Array(await new Response(body).arrayBuffer());
        kept.set(key, {
          bytes,
          type: (o?.httpMetadata as R2HTTPMetadata | undefined)?.contentType,
        });
        return { size: bytes.length, etag: "e1" };
      },
      async get(key: string) {
        const o = kept.get(key);
        return o === undefined
          ? null
          : {
              size: o.bytes.length,
              httpEtag: '"e1"',
              httpMetadata: { contentType: o.type },
              body: new Blob([o.bytes as Uint8Array<ArrayBuffer>]).stream(),
            };
      },
      async head(key: string) {
        const o = kept.get(key);
        return o === undefined
          ? null
          : { size: o.bytes.length, httpEtag: '"e1"', httpMetadata: { contentType: o.type } };
      },
    } as unknown as R2Bucket,
  };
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
});
