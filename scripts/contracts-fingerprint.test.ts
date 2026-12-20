import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { contractsFingerprint } from "./contracts-fingerprint.ts";

describe("contracts fingerprint", () => {
  it("changes with a schema and not with the order of creation", () => {
    const a = mkdtempSync(join(tmpdir(), "fp-"));
    const b = mkdtempSync(join(tmpdir(), "fp-"));
    writeFileSync(join(a, "x.schema.json"), "{}");
    writeFileSync(join(a, "y.schema.json"), "[]");
    writeFileSync(join(b, "y.schema.json"), "[]");
    writeFileSync(join(b, "x.schema.json"), "{}");
    expect(contractsFingerprint(a)).toBe(contractsFingerprint(b));
    writeFileSync(join(b, "y.schema.json"), "[1]");
    expect(contractsFingerprint(a)).not.toBe(contractsFingerprint(b));
  });
  it("has one for the real schemas", () => {
    expect(contractsFingerprint()).toMatch(/^[0-9a-f]{64}$/);
  });
});
