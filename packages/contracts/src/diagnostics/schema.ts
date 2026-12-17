/**
 * C6, `stackforge.diagnostics/1`: one shape for every finding, whoever finds it (the build
 * worker, the framework rules, the host, the shell, or a tool such as oxlint or clippy), and
 * whoever reads it (the terminal, `--json`, SARIF, an editor, an agent).
 *
 * It is the document of forgeronsh/codebase (`codebase.diagnostics/v1`) with four additions:
 * a Stackforge `code`, a `label` under the primary span, `related` spans and `notes`, and named
 * `fixes` in place of one anonymous `fix`. A codebase diagnostic converts to it and back
 * without loss (`from-codebase.ts`).
 *
 * Rules of the version, taken from codebase (CB-66):
 * 1. A key may be added within the version; a key is never removed, renamed or retyped.
 * 2. A writer writes every key. An absent value is `null` or `[]`, never a missing key.
 * 3. A reader ignores a key it does not know: objects are open (`looseObject`), so that a
 *    document written by a newer Stackforge still reads.
 *
 * Positions: paths are relative to the project root with `/` and no `.` or `..` segment; lines
 * and columns start at 1 and count Unicode scalar values (not bytes, not UTF-16 units: a
 * TypeScript producer converts); the end column is exclusive, as in SARIF.
 */
import { z } from "zod";

/** `SF` then four digits; the first digit is the family (`codes.ts`). */
export const CODE_PATTERN = /^SF[0-9]{4}$/;

/** A fix's name: what an agent types after `--apply` (`stackforge fix SF1003 --apply move`). */
export const FIX_NAME_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/** The name and version of the document's shape. */
export const DIAGNOSTICS_SCHEMA = "stackforge.diagnostics/1";

const line = z.int().min(1);
const column = z.int().min(1);
// No `..` or `.` segment, no leading `/`, no `\`: SARIF refuses them, and so does codebase.
const relativePath = z
  .string()
  .min(1)
  .regex(/^(?!\/)(?!.*\\)(?!(.*\/)?\.\.?(\/|$)).+$/);

export const Severity = z.enum(["error", "warning", "info"]).meta({
  id: "Severity",
  description: "Only an error fails a result; a warning never does.",
});

export const Location = z
  .looseObject({
    path: relativePath,
    line: line.nullable(),
    column: column.nullable(),
    end_line: line.nullable(),
    end_column: column.nullable(),
  })
  .meta({
    id: "Location",
    description:
      "A file, and a span of it when the producer gives one. `null` line: the whole file.",
  });

export const Edit = z
  .looseObject({
    path: relativePath,
    line,
    column: column.nullable(),
    end_line: line,
    end_column: column.nullable(),
    text: z.string(),
  })
  .meta({ id: "Edit", description: "Replaces the span with `text`; an empty span inserts it." });

export const Fix = z
  .looseObject({
    name: z.string().regex(FIX_NAME_PATTERN),
    safe: z.boolean(),
    summary: z.string().nullable(),
    edits: z.array(Edit).min(1),
  })
  .meta({
    id: "Fix",
    description:
      "A named fix. `safe`: it keeps the meaning of the code and may be applied without a person.",
  });

export const Related = z
  .looseObject({
    location: Location,
    message: z.string(),
  })
  .meta({ id: "Related", description: "A secondary span, with what it says about the finding." });

export const Note = z
  .looseObject({
    kind: z.enum(["note", "help"]),
    message: z.string(),
  })
  .meta({ id: "Note", description: "`note` explains, `help` says what to do." });

export const Diagnostic = z
  .looseObject({
    id: z.string().min(1),
    code: z.string().regex(CODE_PATTERN).nullable(),
    rule: z.string().min(1),
    provider: z.string().min(1),
    central_rule: z.string().nullable(),
    severity: Severity,
    message: z.string().min(1),
    location: Location.nullable(),
    label: z.string().nullable(),
    related: z.array(Related),
    notes: z.array(Note),
    fixes: z.array(Fix),
    docs_url: z.url().nullable(),
  })
  .meta({
    id: "Diagnostic",
    description:
      "One finding. `code` is the Stackforge code (null for another tool's finding), `rule` the producer's own id (the code itself for ours).",
  });

export const DiagnosticsReport = z
  .looseObject({
    schema: z.literal(DIAGNOSTICS_SCHEMA),
    tool: z.looseObject({ name: z.string().min(1), version: z.string().min(1) }),
    ok: z.boolean(),
    exit: z.int().min(0).max(255),
    summary: z.looseObject({
      errors: z.int().min(0),
      warnings: z.int().min(0),
      infos: z.int().min(0),
      files_with_findings: z.int().min(0),
      files_checked: z.int().min(0),
      fixable: z.looseObject({ safe: z.int().min(0), unsafe: z.int().min(0) }),
      duration_ms: z.int().min(0),
    }),
    diagnostics: z.array(Diagnostic),
    next: z.array(z.string()),
  })
  .meta({
    id: "DiagnosticsReport",
    title: DIAGNOSTICS_SCHEMA,
    description: "The result of a command that returns diagnostics, as `--json` prints it.",
  });

export type Severity = z.infer<typeof Severity>;
export type Location = z.infer<typeof Location>;
export type Edit = z.infer<typeof Edit>;
export type Fix = z.infer<typeof Fix>;
export type Related = z.infer<typeof Related>;
export type Note = z.infer<typeof Note>;
export type Diagnostic = z.infer<typeof Diagnostic>;
export type DiagnosticsReport = z.infer<typeof DiagnosticsReport>;
