import { createHash, randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import { fromBase64, toBase64, toBase64Url } from "./bytes.ts";
import { fingerprint, md5Hex, sha256 } from "./digest.ts";

describe("digests in plain JavaScript", () => {
  const samples = [
    new Uint8Array(0),
    new TextEncoder().encode("abc"),
    ...[55, 56, 63, 64, 65, 1000, 70_000].map((n) => new Uint8Array(randomBytes(n))),
  ];

  it("agree with Node's SHA-256 and MD5 on every padding boundary", () => {
    for (const bytes of samples) {
      const text = Buffer.from(bytes).toString("latin1");
      expect(sha256(text)).toBe(
        `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`,
      );
      expect(md5Hex(bytes)).toBe(createHash("md5").update(bytes).digest("hex"));
    }
  });

  it("tells rows apart by their fingerprint, one character anywhere", () => {
    const rows = Array.from({ length: 2000 }, (_, i) => JSON.stringify([["id"], [[`t${i}`, 0]]]));
    expect(new Set(rows.map(fingerprint)).size).toBe(rows.length);
    expect(fingerprint("ab")).not.toBe(fingerprint("ba"));
    expect(fingerprint("a")).toBe(fingerprint("a"));
    expect(fingerprint("")).toMatch(/^[0-9a-f]{32}$/);
  });

  it("encode base64 as Buffer does", () => {
    for (const bytes of samples) {
      expect(toBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
      expect(toBase64Url(bytes)).toBe(Buffer.from(bytes).toString("base64url"));
      expect(fromBase64(toBase64(bytes))).toEqual(bytes);
    }
    expect(fromBase64("aGk")).toEqual(new Uint8Array(Buffer.from("aGk", "base64")));
  });
});
