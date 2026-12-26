import { action, z } from "@stackforge/sdk";

export const removeFromList = action(
  {
    name: "lists.remove",
    description:
      "Take companies out of a list; they stay in the CRM. Returns the rows taken out: give them as restore to put them back in the step they were in.",
    access: "write",
    input: z.object({
      listId: z.string(),
      companyIds: z.array(z.string()).max(1000).default([]),
      restore: z.array(z.string()).max(1000).default([]),
    }),
    output: z.object({ rowIds: z.array(z.string()) }),
  },
  async ({ listId, companyIds, restore }, { listed: rows, realtime }) => {
    const found = await rows.list({ where: { listId, companyId: { in: companyIds } } });
    for (const { id } of found) await rows.delete(id);
    for (const id of restore) await rows.restore(id);
    await realtime.publish("crm", "changed");
    return { rowIds: found.map((r) => r.id) };
  },
);
