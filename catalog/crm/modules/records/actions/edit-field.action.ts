import { action, z } from "@stackforge/sdk";

import { FieldShape } from "../domain/field.ts";
import type { Ledger } from "../services/ledger.service.ts";
import { RecordKind } from "../domain/target.ts";

export const editField = action(
  {
    name: "records.editField",
    description: "Rename a field that a manager added, or change the options of a choice.",
    access: "manage",
    input: z.object({
      kind: RecordKind,
      fieldId: z.string(),
      label: FieldShape.shape.label.optional(),
      options: z.array(z.string().trim().min(1).max(100)).min(1).max(100).optional(),
    }),
    output: FieldShape,
  },
  async ({ kind, fieldId, ...change }, ctx) => {
    await (ctx.ledger as Ledger).changed();
    return ctx[kind].fields.update(fieldId, change);
  },
);
