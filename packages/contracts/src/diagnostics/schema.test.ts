import { describe, expect, it } from "vitest";

import { jsonCases } from "../testing.ts";
import { CODES, docsUrl, familyOf, isCode } from "./codes.ts";
import { CODE_PATTERN, DiagnosticsReport, FIX_NAME_PATTERN } from "./schema.ts";

const valid = jsonCases("diagnostics/valid");
const invalid = jsonCases("diagnostics/invalid");

describe("diagnostics/1 fixtures", () => {
  it("has fixtures on both sides", () => {
    expect(valid.length).toBeGreaterThan(0);
    expect(invalid.length).toBeGreaterThan(0);
  });

  it.each(valid)("accepts valid/%s", (_, document) => {
    expect(DiagnosticsReport.safeParse(document).error).toBeUndefined();
  });

  it.each(invalid)("refuses invalid/%s", (_, document) => {
    expect(DiagnosticsReport.safeParse(document).success).toBe(false);
  });

  it.each(valid)("valid/%s uses only registered codes and their fixes", (_, document) => {
    const report = DiagnosticsReport.parse(document);
    for (const diagnostic of report.diagnostics) {
      if (diagnostic.code === null) continue;
      if (!isCode(diagnostic.code)) throw new Error(`${diagnostic.code} is not in codes.ts`);
      expect(diagnostic.rule).toBe(diagnostic.code);
      expect(diagnostic.provider).toBe("stackforge");
      const allowed: readonly string[] = CODES[diagnostic.code].fixes;
      for (const fix of diagnostic.fixes) expect(allowed).toContain(fix.name);
      expect(diagnostic.docs_url).toBe(docsUrl(diagnostic.code));
    }
  });

  it("keeps the keys a newer writer added", () => {
    const [, document] = valid.find(([file]) => file === "newer-writer-keys") ?? [];
    const report = DiagnosticsReport.parse(document);
    expect(report).toHaveProperty("host", "ci");
  });
});

describe("codes", () => {
  it.each(Object.entries(CODES))("%s is well formed", (code, entry) => {
    expect(code).toMatch(CODE_PATTERN);
    expect(familyOf(code)).toBeDefined();
    expect(entry.title).not.toMatch(/\.$/);
    for (const fix of entry.fixes) expect(fix).toMatch(FIX_NAME_PATTERN);
  });

  it("names the family by the first digit", () => {
    expect(familyOf("SF6001")).toBe("trust");
    expect(familyOf("SF0001")).toBe("cli");
    expect(familyOf("SF123")).toBeUndefined();
  });
});
