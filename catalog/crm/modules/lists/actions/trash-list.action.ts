import { action, z } from "@stackforge/sdk";

export const trashList = action(
  {
    name: "lists.trash",
    description:
      "Move a list to the trash, for 30 days; its companies stay in the CRM. trashed: false brings it back.",
    access: "write",
    confirm: true,
    input: z.object({ listId: z.string(), trashed: z.boolean().default(true) }),
    output: z.object({ trashed: z.boolean() }),
  },
  async ({ listId, trashed }, { lists, realtime }) => {
    if (trashed) await lists.delete(listId);
    else await lists.restore(listId);
    await realtime.publish("crm", "changed");
    return { trashed };
  },
);
