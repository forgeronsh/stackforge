import { query, z } from "@stackforge/sdk";

import { subjectsOf } from "../../../shared/access.ts";
import { Access, RoleValue } from "../domain/entities/access.entity.ts";
import { Space } from "../domain/entities/space.entity.ts";

export const listSpaces = query(
  {
    name: "spaces.list",
    description:
      "The spaces the person opens, by name, with what they may do in each: read, comment, edit or owner. An admin also gets the spaces they only set up (role null).",
    access: "read",
    input: z.object({}),
    output: z.array(
      z.object({
        space: Space,
        role: z.union([RoleValue, z.literal("owner")]).nullable(),
        /** Sets it up: its name, its rules and who opens it. */
        manages: z.boolean(),
      }),
    ),
  },
  async (_input, { spaces, person }) => {
    const rows = await spaces.list({ orderBy: { name: "a-z" }, with: { access: true } });
    const mine = subjectsOf(person);
    return rows.map(({ access, ...space }) => ({
      space,
      manages: space.ownerId === person.id || person.has("admin"),
      role:
        space.ownerId === person.id
          ? ("owner" as const)
          : access[0]
            ? Access.best(access[0], access, mine)
            : null,
    }));
  },
);
