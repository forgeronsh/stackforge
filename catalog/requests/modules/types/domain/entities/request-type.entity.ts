import { domainError, entity, z } from "@stackforge/sdk";

import { After, Rule } from "../../../../shared/flow/flow.ts";
import { FormField } from "../../../../shared/flow/form.ts";

/** What an admin changes in the editor. */
export const TypeFields = z.object({
  name: z.string().trim().min(1).max(60),
  line: z.string().trim().max(120),
  ownerId: z.string().nullable(),
  fields: z.array(FormField).min(1).max(20),
  rules: z.array(Rule).min(1).max(8),
  after: z.array(After).max(8),
});

const TypeSchema = z.object({
  id: z.string(),
  ...TypeFields.shape,
  group: z.string(),
  icon: z.string(),
  code: z.string().regex(/^[A-Z]{2,4}$/),
  live: z.boolean(),
  words: z.string(),
});
export type RequestTypeRow = Readonly<z.output<typeof TypeSchema>>;

const unique = (ids: readonly string[]): boolean => new Set(ids).size === ids.length;

/** Refuses what the form or the flow could not run. */
function check(row: RequestTypeRow): RequestTypeRow {
  const refuse = (text: string) => domainError("INVALID_INPUT", text);
  if (!unique(row.fields.map((f) => f.id))) throw refuse("Two questions have the same id.");
  if (!unique([...row.rules, ...row.after].map((r) => r.id)))
    throw refuse("Two steps have the same id.");
  for (const kind of ["money", "period"] as const)
    if (row.fields.filter((f) => f.kind === kind).length > 1)
      throw refuse(`A form has one ${kind === "money" ? "amount" : "period"} at most.`);
  for (const f of row.fields)
    if (f.kind === "choice" && f.options.length === 0)
      throw refuse(`Give at least one choice to "${f.label}".`);
  for (const { when } of row.rules)
    if (when && !row.fields.some((f) => f.kind === (when.field === "amount" ? "money" : "period")))
      throw refuse(`A step depends on the ${when.field}, that the form does not ask.`);
  if (row.rules[0]!.together) throw refuse("The first step cannot run with a step above.");
  return Object.freeze(row);
}

export const RequestType = entity("RequestType", TypeSchema, {
  edit(row, changes: Partial<z.input<typeof TypeFields>>): RequestTypeRow {
    return check(TypeSchema.parse({ ...row, ...changes }));
  },
  /** A new type starts from one that exists, closed until an admin opens it. */
  copy(row, values: { id: string; name: string; code: string; ownerId: string }): RequestTypeRow {
    const words = values.name.toLowerCase();
    return check(TypeSchema.parse({ ...row, ...values, words, line: "", live: false }));
  },
});

/** Three letters from a name, that no other type uses. */
export function codeFor(name: string, taken: readonly string[]): string {
  const letters = name
    .normalize("NFD")
    .toUpperCase()
    .replace(/[^A-Z]/g, "")
    .padEnd(3, "X");
  const free = (code: string) => !taken.includes(code);
  if (free(letters.slice(0, 3))) return letters.slice(0, 3);
  for (let i = 0; i < 26; i += 1) {
    const code = letters.slice(0, 3) + String.fromCharCode(65 + i);
    if (free(code)) return code;
  }
  throw domainError("CONFLICT", "Give this type another name: its letters are all taken.");
}
