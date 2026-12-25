import { one, table } from "@stackforge/sdk";

import { Profile } from "../../domain/entities/profile.entity.ts";

export const profiles = table(
  "profiles",
  {
    description: "What each person says of themselves: how to reach them, what to ask them.",
    row: Profile,
    unique: [["personId"]],
    relations: { person: one("people", { by: "personId", onDelete: "cascade" }) },
  },
  {
    read: () => true,
    write: ({ person }) => person.has("hr") || { person: { memberId: person.id } },
  },
);
