import { query, z } from "@stackforge/sdk";

import { RequestType } from "../domain/entities/request-type.entity.ts";

export const listTypes = query(
  {
    name: "types.list",
    description:
      "The types of requests a person can send, with their questions (fields), the steps of approval (rules) and what follows. closed: true adds those that are not open to everyone, for an admin.",
    access: "read",
    input: z.object({ closed: z.boolean().default(false) }),
    output: z.object({
      types: z.array(RequestType),
      me: z.object({ id: z.string(), admin: z.boolean() }),
      /** False until an admin said who approves: a request then has nobody to go to. */
      ready: z.boolean(),
    }),
  },
  async ({ closed }, { catalog, approvers, person }) => {
    const admin = person.has("admin");
    const types = await catalog.all();
    const { roles } = await approvers.setup();
    const ready = roles.direction.teamId !== null || roles.direction.people.length > 0;
    return {
      types: types.filter((t: { live: boolean }) => t.live || (closed && admin)),
      me: { id: person.id, admin },
      ready,
    };
  },
);
