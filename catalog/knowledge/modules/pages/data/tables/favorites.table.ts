import { one, table, z } from "@stackforge/sdk";

import { readablePage } from "../../../../shared/access.ts";

export const favorites = table(
  "favorites",
  {
    description: "The pages each person keeps at the top of their menu.",
    row: z.object({ id: z.string(), personId: z.string(), pageId: z.string() }),
    unique: [["personId", "pageId"]],
    relations: { page: one("pages", { by: "pageId", onDelete: "cascade" }) },
  },
  { read: ({ person }) => ({ personId: person.id, page: readablePage(person) }) },
);
