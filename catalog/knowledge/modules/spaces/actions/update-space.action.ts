import { action, z } from "@stackforge/sdk";

import { Space, SpaceName, Stamp } from "../domain/entities/space.entity.ts";

export const updateSpace = action(
  {
    name: "spaces.update",
    description:
      "Change a space: its name, its line, its owner, whether a second person says yes before a page is published, and after how many months a page is checked again. For its owner or an admin.",
    access: "write",
    input: z.object({
      space: z.string(),
      name: SpaceName.optional(),
      description: z.string().trim().max(300).optional(),
      stamp: Stamp.optional(),
      ownerId: z.string().optional(),
      approval: z.boolean().optional(),
      verifyMonths: z.int().min(1).max(24).optional(),
    }),
    output: Space,
    emits: ["space.opened"],
  },
  async ({ space: id, ...change }, { spaces, grants, authorize, ids, realtime, events }) => {
    const before = await spaces.get(id);
    authorize("space.manage", before);
    const set = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined));
    if (Object.keys(set).length === 0) return before;
    // Whoever hands a space over keeps writing in it.
    if (change.ownerId !== undefined && change.ownerId !== before.ownerId) {
      const kept = await grants.list({
        where: { spaceId: id, subject: before.ownerId },
      });
      if (kept[0]) await grants.patch(kept[0].id, { role: "edit" });
      else
        await grants.insert({
          id: ids.next("ac"),
          spaceId: id,
          subject: before.ownerId,
          role: "edit",
        });
    }
    const after = await spaces.patch(id, set);
    if (after.ownerId !== before.ownerId) events.emit("space.opened", { spaceId: id });
    await realtime.publish("pages", "changed");
    return after;
  },
);
