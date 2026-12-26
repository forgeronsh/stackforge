import { domainError, query, z } from "@stackforge/sdk";

import type { PersonRow } from "../domain/entities/person.entity.ts";

export const managerOf = query(
  {
    name: "directory.managerOf",
    description:
      "The managers above a member of the Organization, nearest first, by the id of their accounts. Empty when nobody is above: HR decides.",
    access: "read",
    input: z.object({ person: z.string() }),
    output: z.object({ managers: z.array(z.string()) }),
  },
  async ({ person }, { people }) => {
    const [found]: PersonRow[] = await people.list({ where: { memberId: person }, limit: 1 });
    if (found === undefined) throw domainError("NOT_FOUND", "This person is not in the directory.");
    return { managers: found.above.filter((id) => id !== person) };
  },
);
