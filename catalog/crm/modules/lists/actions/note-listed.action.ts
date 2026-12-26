import { action, z } from "@stackforge/sdk";

import { Listed } from "../domain/entities/company-list.entity.ts";

export const noteListed = action(
  {
    name: "lists.note",
    description: "Write a few words on a company of a list, like the day its contract ends.",
    access: "write",
    input: z.object({ rowId: z.string(), note: Listed.shape.note }),
    output: Listed,
  },
  async ({ rowId, note }, { listed: rows, realtime }) => {
    await realtime.publish("crm", "changed");
    return rows.patch(rowId, { note });
  },
);
