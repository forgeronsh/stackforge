import { action, z } from "@stackforge/sdk";

export const deleteSpace = action(
  {
    name: "spaces.delete",
    description:
      "Delete a space that holds no page, not even in the trash. For its owner or an admin.",
    access: "delete",
    input: z.object({ space: z.string() }),
    confirm: true,
  },
  async ({ space }, { spaces, authorize, realtime }) => {
    authorize("space.manage", await spaces.get(space));
    // Refused (CONFLICT) while a page points at it, in the trash or not.
    await spaces.delete(space);
    await realtime.publish("pages", "changed");
  },
);
