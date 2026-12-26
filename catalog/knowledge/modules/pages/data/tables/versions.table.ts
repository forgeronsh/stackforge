import { one, table } from "@stackforge/sdk";

import { readablePage, writablePage } from "../../../../shared/access.ts";
import { Version } from "../../domain/entities/version.entity.ts";

export const versions = table(
  "versions",
  {
    description: "What each page said after each piece of work on it.",
    row: Version,
    unique: [["pageId", "number"]],
    relations: { page: one("pages", { by: "pageId", onDelete: "cascade" }) },
  },
  {
    read: ({ person }) => ({ page: readablePage(person) }),
    write: ({ person }) => ({ page: writablePage(person) }),
  },
);
