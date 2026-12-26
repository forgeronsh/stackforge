import { action, z } from "@stackforge/sdk";

import { RecordKind } from "../domain/target.ts";
import type { Ledger } from "../services/ledger.service.ts";

export const trashRecords = action(
  {
    name: "records.trash",
    description:
      "Move deals, companies or people to the trash, for 30 days. A company takes its people, its deals and their activity along. records.restore brings them back.",
    access: "write",
    confirm: true,
    input: z.object({ kind: RecordKind, ids: z.array(z.string()).min(1).max(1000) }),
    output: z.object({ trashed: z.int() }),
  },
  async ({ kind, ids }, ctx) => {
    const ledger = ctx.ledger as Ledger;
    await ledger.mayManage();
    for (const id of new Set(ids)) await ctx[kind].delete(id);
    ctx.audit.record("records.trashed", { kind, count: ids.length });
    await ledger.changed();
    return { trashed: ids.length };
  },
);
