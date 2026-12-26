import { many, table } from "@stackforge/sdk";

import { editableSpace, readableSpace } from "../../../../shared/access.ts";
import { Space } from "../../domain/entities/space.entity.ts";

export const spaces = table(
  "spaces",
  {
    description: "The spaces pages live in: a team, a subject, the whole company.",
    row: Space,
    relations: {
      access: many("grants", { by: "spaceId" }),
      pages: many("pages", { by: "spaceId" }),
    },
    history: true,
  },
  {
    // An admin sees every space and sets it up, without reading its pages.
    read: ({ person }) => person.has("admin") || readableSpace(person),
    // The policy `space.manage` says who sets it up. This wider right lets an owner hand it over.
    write: ({ person }) => person.has("admin") || editableSpace(person),
    delete: ({ person }) => person.has("admin") || { ownerId: person.id },
    insert: ({ person }) => ({ ownerId: person.id }),
  },
);
