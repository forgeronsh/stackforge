import { many, one, table } from "@stackforge/sdk";

import { readablePage, writablePage } from "../../../../shared/access.ts";
import { Reading } from "../../domain/entities/reading.entity.ts";

export const readings = table(
  "readings",
  {
    description: "Who is asked to read which page, and by when.",
    row: Reading,
    unique: [["pageId", "subject"]],
    relations: {
      page: one("pages", { by: "pageId", onDelete: "cascade" }),
      receipts: many("receipts", { by: "readingId" }),
    },
  },
  {
    read: ({ person }) => ({ page: readablePage(person) }),
    write: ({ person }) => ({ page: writablePage(person) }),
  },
);
