import { query, z } from "@stackforge/sdk";

import { Change } from "../domain/entities/change.entity.ts";

export const listChanges = query(
  {
    name: "directory.changes",
    description:
      "The changes planned for the days to come, or the whole history of one person (personId). One's own, one's reports', or everyone's for HR.",
    access: "read",
    input: z.object({ personId: z.string().optional() }),
    output: z.array(Change),
  },
  async ({ personId }, { changes }) =>
    changes.list({
      where:
        personId === undefined ? { state: "planned" } : { personId, state: { ne: "cancelled" } },
      orderBy: { on: "asc", id: "asc" },
    }),
);
