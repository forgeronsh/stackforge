import { action, z } from "@stackforge/sdk";

import { RoleValue } from "../domain/entities/access.entity.ts";
import { Space, SpaceName, Stamp } from "../domain/entities/space.entity.ts";

export const createSpace = action(
  {
    name: "spaces.create",
    description:
      "Create a space for pages. The person owns it. `everyone` is what the whole Organization does there; null keeps it closed until access is given.",
    access: "write",
    input: z.object({
      name: SpaceName,
      description: z.string().trim().max(300).default(""),
      stamp: Stamp.default("knowledge"),
      everyone: RoleValue.nullable().default("read"),
    }),
    output: Space,
    cliArgs: ["name"],
  },
  async ({ name, description, stamp, everyone }, ctx) => {
    const { spaces, grants, ids, person, realtime } = ctx;
    const space = await spaces.insert(
      Space.create({
        id: ids.next("sp"),
        name,
        description,
        stamp,
        ownerId: person.id,
        approval: false,
        verifyMonths: 6,
      }),
    );
    if (everyone !== null)
      await grants.insert({
        id: ids.next("ac"),
        spaceId: space.id,
        subject: "everyone",
        role: everyone,
      });
    await realtime.publish("pages", "changed");
    return space;
  },
);
