import { describe, expect, it } from "vitest";

import { fileLimits, parseSize, typeAccepted } from "./files.ts";

describe("parseSize", () => {
  it("reads the sizes of the manifest", () => {
    expect(parseSize("25MB")).toBe(25 * 1024 * 1024);
    expect(parseSize("1KB")).toBe(1024);
    expect(parseSize("2GB")).toBe(2 * 1024 ** 3);
  });
  it.each(["0MB", "25", "25mb", "1.5MB", ""])("refuses %j", (size) => {
    expect(parseSize(size)).toBeNull();
  });
});

describe("typeAccepted", () => {
  it("matches exact types and wildcards, ignoring case and parameters", () => {
    expect(typeAccepted(["image/*"], "image/png")).toBe(true);
    expect(typeAccepted(["application/pdf"], "Application/PDF; x=y")).toBe(true);
    expect(typeAccepted(["application/pdf"], "text/plain")).toBe(false);
    expect(typeAccepted(["*/*"], "text/plain")).toBe(true);
  });
  it("reads a missing type as binary", () => {
    expect(typeAccepted(["image/*"], undefined)).toBe(false);
    expect(typeAccepted(["application/octet-stream"], undefined)).toBe(true);
  });
});

describe("fileLimits", () => {
  it("reads resources.blob of a manifest", () => {
    expect(fileLimits({ resources: { blob: { maxSize: "5MB", types: ["Image/*"] } } })).toEqual({
      maxBytes: 5 * 1024 * 1024,
      types: ["image/*"],
    });
  });
  it("is null without a store, or with an unreadable size", () => {
    expect(fileLimits({})).toBeNull();
    expect(fileLimits({ resources: null })).toBeNull();
    expect(fileLimits({ resources: { blob: { maxSize: "big", types: ["*/*"] } } })).toBeNull();
  });
});
