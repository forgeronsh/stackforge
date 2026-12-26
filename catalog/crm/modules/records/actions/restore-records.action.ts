import { action, z } from "@stackforge/sdk";

import type { Ledger } from "../services/ledger.service.ts";
import { RecordKind } from "../domain/target.ts";

export const restoreRecords = action(
  {
    name: "records.restore",
    description:
      "Take deals, companies or people out of the trash, with what was deleted along with them.",
    access: "write",
    input: z.object({ kind: RecordKind, ids: z.array(z.string()).min(1).max(1000) }),
    output: z.object({ restored: z.int() }),
  },
  async ({ kind, ids }, ctx) => {
    const ledger = ctx.ledger as Ledger;
    await ledger.mayManage();
    for (const id of new Set(ids)) await ctx[kind].restore(id);
    await ledger.changed();
    return { restored: ids.length };
  },
);
