import { domainError, query, z } from "@stackforge/sdk";

import { WHO_KEYS } from "../../../shared/flow/flow.ts";
import { PersonView } from "../services/directory-book.service.ts";

export const findApprovers = query(
  {
    name: "types.approvers",
    description:
      "Who would approve a request of this type, by role: the manager, the owner of the type, Finance and the others. For the person who asks; an admin may name someone else with `person`.",
    access: "read",
    input: z.object({ type: z.string(), person: z.string().optional() }),
    output: z.object({
      approvers: z.record(z.enum(WHO_KEYS), z.array(z.string())),
      people: z.array(PersonView),
    }),
  },
  async (input, { approvers, book, catalog, person }) => {
    const who = input.person ?? person.id;
    if (who !== person.id && !person.has("admin"))
      throw domainError("FORBIDDEN", "Only an admin tries a type for someone else.");
    const { ownerId } = await catalog.get(input.type);
    const found: Record<string, string[]> = await approvers.of(who, ownerId);
    return { approvers: found, people: await book.people(Object.values(found).flat()) };
  },
);
