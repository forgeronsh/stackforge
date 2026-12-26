import { action, domainError, z } from "@stackforge/sdk";

import { Person } from "../domain/entities/person.entity.ts";

export const linkAccount = action(
  {
    name: "directory.linkAccount",
    description:
      "Say which account of the Organization is this person's, once an admin opened it; null takes it off.",
    access: "hr",
    input: z.object({ personId: z.string(), memberId: z.string().nullable() }),
    output: Person,
  },
  async ({ personId, memberId }, { people, org, directory }) => {
    if (memberId !== null && (await directory.find(memberId)) === null)
      throw domainError("NOT_FOUND", "No active account of the Organization has this id.");
    await people.patch(personId, { memberId });
    await org.rebuild();
    return people.get(personId);
  },
);
