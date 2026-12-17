import { describe, expect, it } from "vitest";
import { z } from "zod";

import { jsonCases } from "../testing.ts";
import { CodebaseDiagnostic, fromCodebase, NotCodebaseError, toCodebase } from "./from-codebase.ts";
import { Diagnostic } from "./schema.ts";

// Real outputs of `codebase lint --json` (codebase.diagnostics/v1), kept as captured.
const outputs = jsonCases("diagnostics/codebase");
const CodebaseOutput = z.looseObject({
  schema: z.literal("codebase.diagnostics/v1"),
  diagnostics: z.array(CodebaseDiagnostic),
});
const findings = outputs.flatMap(([file, document]) =>
  CodebaseOutput.parse(document).diagnostics.map((d): [string, CodebaseDiagnostic] => [
    `${file} ${d.id}`,
    d,
  ]),
);

describe("codebase.diagnostics/v1 to diagnostics/1", () => {
  it("reads at least one real codebase output", () => {
    expect(findings.length).toBeGreaterThan(0);
  });

  it.each(findings)("%s converts and back without loss", (_, finding) => {
    const converted = fromCodebase(finding);
    expect(Diagnostic.safeParse(converted).error).toBeUndefined();
    expect(toCodebase(converted)).toStrictEqual(finding);
  });

  it("names codebase's fix `default`", () => {
    const [, withFix] = findings.find(([, f]) => f.fix !== null) ?? [];
    if (!withFix) throw new Error("no codebase finding with a fix");
    expect(fromCodebase(withFix).fixes.map((f) => f.name)).toEqual(["default"]);
  });

  it("refuses to write back what codebase cannot hold", () => {
    const [, finding] = findings[0] ?? [];
    if (!finding) throw new Error("no finding");
    const withCode = { ...fromCodebase(finding), code: "SF1003", notes: [] };
    expect(() => toCodebase(withCode)).toThrow(NotCodebaseError);
    const named = {
      ...fromCodebase(finding),
      fixes: [{ name: "move", safe: true, summary: null, edits: [] }],
    };
    expect(() => toCodebase(named)).toThrow(/fixes/);
  });
});
