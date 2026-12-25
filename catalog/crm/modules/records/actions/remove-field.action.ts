import { action, z } from "@stackforge/sdk";

import type { Ledger } from "../services/ledger.service.ts";
import { RecordKind } from "../domain/target.ts";

export const removeField = action(
  {
    name: "records.removeField",
    description:
      "Remove a field that a manager added to the deals, the companies or the people. Its values are kept for 30 days: removed: false brings it back with them.",
    access: "manage",
    input: z.object({
      kind: RecordKind,
      fieldId: z.string(),
      removed: z.boolean().default(true),
    }),
    output: z.object({ removed: z.boolean() }),
  },
  async ({ kind, fieldId, removed }, ctx) => {
    const { fields } = ctx[kind];
    if (removed) await fields.remove(fieldId);
    else await fields.restore(fieldId);
    await (ctx.ledger as Ledger).changed();
    return { removed };
  },
);
