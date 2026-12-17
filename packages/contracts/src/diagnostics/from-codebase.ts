/**
 * A finding of forgeronsh/codebase (`codebase.diagnostics/v1`, its `diagnostics[]` entries) read
 * as a Stackforge diagnostic, and back. The conversion loses nothing: `toCodebase(fromCodebase(d))`
 * equals `d` for every codebase diagnostic, which the tests check on a real codebase output.
 *
 * What codebase has no room for is filled with its empty value: no code (a tool's finding), no
 * label, no related span, no note, no docs page. Codebase's one fix becomes the fix named
 * `default`; a Stackforge diagnostic converts back only when it has at most that fix and none of
 * the additions, since codebase could not hold them.
 */
import { z } from "zod";

import { type Diagnostic, Edit, Location, Severity } from "./schema.ts";

/** The name of the fix that comes from a tool with one anonymous fix. */
export const DEFAULT_FIX = "default";

/** One entry of `diagnostics[]` in a `codebase.diagnostics/v1` document, as codebase writes it. */
export const CodebaseDiagnostic = z.strictObject({
  id: z.string(),
  rule: z.string(),
  central_rule: z.string().nullable(),
  severity: Severity,
  message: z.string(),
  provider: z.string(),
  location: Location.nullable(),
  fix: z
    .strictObject({
      safe: z.boolean(),
      summary: z.string().nullable(),
      edits: z.array(Edit).min(1),
    })
    .nullable(),
});

export type CodebaseDiagnostic = z.infer<typeof CodebaseDiagnostic>;

export function fromCodebase(finding: CodebaseDiagnostic): Diagnostic {
  return {
    id: finding.id,
    code: null,
    rule: finding.rule,
    provider: finding.provider,
    central_rule: finding.central_rule,
    severity: finding.severity,
    message: finding.message,
    location: finding.location,
    label: null,
    related: [],
    notes: [],
    fixes: finding.fix === null ? [] : [{ name: DEFAULT_FIX, ...finding.fix }],
    docs_url: null,
  };
}

export class NotCodebaseError extends Error {
  override name = "NotCodebaseError";
}

/**
 * The same finding as codebase writes it.
 *
 * @throws NotCodebaseError when the diagnostic holds what codebase cannot: a code, a label,
 * related spans, notes, a docs page, or fixes other than one named `default`.
 */
export function toCodebase(diagnostic: Diagnostic): CodebaseDiagnostic {
  const extra: string[] = [];
  if (diagnostic.code !== null) extra.push("code");
  if (diagnostic.label !== null) extra.push("label");
  if (diagnostic.related.length > 0) extra.push("related");
  if (diagnostic.notes.length > 0) extra.push("notes");
  if (diagnostic.docs_url !== null) extra.push("docs_url");
  const [fix, ...others] = diagnostic.fixes;
  if (others.length > 0 || (fix !== undefined && fix.name !== DEFAULT_FIX)) extra.push("fixes");
  if (extra.length > 0) {
    throw new NotCodebaseError(`codebase.diagnostics/v1 has no room for: ${extra.join(", ")}`);
  }
  return {
    id: diagnostic.id,
    rule: diagnostic.rule,
    central_rule: diagnostic.central_rule,
    severity: diagnostic.severity,
    message: diagnostic.message,
    provider: diagnostic.provider,
    location: diagnostic.location,
    fix:
      fix === undefined
        ? null
        : { safe: fix.safe, summary: fix.summary, edits: fix.edits.map((edit) => ({ ...edit })) },
  };
}
