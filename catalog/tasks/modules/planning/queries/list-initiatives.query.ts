import { query, z } from "@stackforge/sdk";

import { Initiative, type InitiativeRow } from "../domain/entities/initiative.entity.ts";

export const listInitiatives = query(
  {
    name: "planning.initiatives",
    description: "The initiatives, by target date; archived: true lists the archived ones.",
    access: "read",
    input: z.object({ archived: z.boolean().default(false) }),
    output: z.array(Initiative),
  },
  async ({ archived }, { initiatives }) => {
    const all: InitiativeRow[] = await initiatives.list();
    return all
      .filter((i) => (archived ? i.archivedAt !== null : i.archivedAt === null))
      .sort(
        (a, b) =>
          (a.targetDate ?? "9999").localeCompare(b.targetDate ?? "9999") ||
          a.name.localeCompare(b.name),
      );
  },
);
