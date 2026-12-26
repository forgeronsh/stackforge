import { one, table, z } from "@stackforge/sdk";

import { writablePage } from "../../../../shared/access.ts";

export const receipts = table(
  "receipts",
  {
    description: "Who said that they have read a page they were asked to read.",
    row: z.object({
      id: z.string(),
      readingId: z.string(),
      personId: z.string(),
      readAt: z.date(),
    }),
    unique: [["readingId", "personId"]],
    relations: { reading: one("readings", { by: "readingId", onDelete: "cascade" }) },
  },
  {
    // Who has not read yet is between them and those who write the page.
    read: ({ person }) => ({
      OR: [{ personId: person.id }, { reading: { page: writablePage(person) } }],
    }),
    write: ({ person }) => ({ personId: person.id }),
  },
);
