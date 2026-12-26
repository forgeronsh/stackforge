import { action, z } from "@stackforge/sdk";

import { FieldShape } from "../domain/field.ts";
import type { Ledger } from "../services/ledger.service.ts";
import { RecordKind } from "../domain/target.ts";

export const defineField = action(
  {
    name: "records.defineField",
    description:
      "Add a field to every deal, company or person: a text, a number, a date, a choice among options, yes or no (boolean), a person of the Organization or a web address (url). Its values then go in custom, by the id of the field.",
    access: "manage",
    input: z.object({
      kind: RecordKind,
      label: FieldShape.shape.label,
      type: FieldShape.shape.type,
      options: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
    }),
    output: FieldShape,
  },
  async ({ kind, ...field }, ctx) => {
    await (ctx.ledger as Ledger).changed();
    return ctx[kind].fields.define(field);
  },
);
