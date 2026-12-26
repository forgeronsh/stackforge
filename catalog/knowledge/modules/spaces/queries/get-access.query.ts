import { query, z } from "@stackforge/sdk";

import { Access } from "../domain/entities/access.entity.ts";

export const getAccess = query(
  {
    name: "spaces.access",
    description: "Who opens a space: everyone, teams and people, with the role of each.",
    access: "read",
    input: z.object({ space: z.string() }),
    output: z.array(Access),
  },
  async ({ space }, { spaces, grants }) => {
    await spaces.get(space);
    return grants.list({ where: { spaceId: space }, orderBy: { createdAt: "asc" } });
  },
);
