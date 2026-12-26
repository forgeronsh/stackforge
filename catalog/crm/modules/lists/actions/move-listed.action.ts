import { action, domainError, z } from "@stackforge/sdk";

import { Listed } from "../domain/entities/company-list.entity.ts";

export const moveListed = action(
  {
    name: "lists.move",
    description:
      "Move a company of a list to another step, above the row beforeId or at the end of the step.",
    access: "write",
    input: z.object({
      rowId: z.string(),
      stepId: z.string(),
      beforeId: z.string().nullable().default(null),
    }),
    output: Listed,
  },
  async ({ rowId, stepId, beforeId }, { lists, listed: rows, realtime }) => {
    const row = await rows.get(rowId);
    const list = await lists.get(row.listId);
    if (!list.steps.some((s) => s.id === stepId))
      throw domainError("NOT_FOUND", "This step no longer exists.");
    const { listId } = row;
    const below = beforeId === null ? null : await rows.find(beforeId);
    const [above] = await rows.list({
      where: { listId, id: { ne: rowId }, ...(below ? { position: { lt: below.position } } : {}) },
      orderBy: { position: "desc" },
      limit: 1,
    });
    const low = above?.position ?? (below ? below.position - 2048 : 0);
    const position = below ? (low + below.position) / 2 : low + 1024;
    await realtime.publish("crm", "changed");
    return rows.patch(rowId, { stepId, position });
  },
);
