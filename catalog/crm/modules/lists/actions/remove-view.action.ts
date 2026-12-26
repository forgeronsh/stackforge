import { action, domainError, z } from "@stackforge/sdk";

export const removeView = action(
  {
    name: "lists.removeView",
    description: "Delete a saved view of yours; a manager may delete any shared one.",
    access: "write",
    input: z.object({ viewId: z.string() }),
    output: z.object({ removed: z.literal(true) }),
  },
  async ({ viewId }, { views, person, realtime }) => {
    const view = await views.get(viewId);
    if (view.ownerId !== person.id && !person.has("manage"))
      throw domainError("FORBIDDEN", "This view is someone else's.");
    await views.delete(viewId);
    await realtime.publish("crm", "changed");
    return { removed: true as const };
  },
);
