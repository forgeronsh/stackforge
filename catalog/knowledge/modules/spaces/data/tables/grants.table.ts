import { one, table } from "@stackforge/sdk";

import { readableSpace } from "../../../../shared/access.ts";
import { Access } from "../../domain/entities/access.entity.ts";

export const grants = table(
  "grants",
  {
    description: "Who opens each space, and what they do there.",
    row: Access,
    unique: [["spaceId", "subject"]],
    relations: { space: one("spaces", { by: "spaceId", onDelete: "cascade" }) },
  },
  {
    read: ({ person }) => person.has("admin") || { space: readableSpace(person) },
    write: ({ person }) => person.has("admin") || { space: { ownerId: person.id } },
  },
);
