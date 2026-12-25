import { one, table } from "@stackforge/sdk";

import { readablePage } from "../../../../shared/access.ts";
import { Visit } from "../../domain/entities/visit.entity.ts";

export const visits = table(
  "visits",
  {
    description: "How often each page is read, by month, and what a person read last.",
    row: Visit,
    indexes: [
      ["pageId", "month"],
      ["personId", "lastAt"],
    ],
    relations: { page: one("pages", { by: "pageId", onDelete: "cascade" }) },
  },
  {
    // The pages show how many times, never who.
    read: ({ person }) => ({ page: readablePage(person) }),
    write: ({ person }) => ({ personId: person.id }),
  },
);
