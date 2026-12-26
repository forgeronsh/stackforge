import { one, table, z } from "@stackforge/sdk";

import { readablePage, writablePage } from "../../../../shared/access.ts";

export const links = table(
  "links",
  {
    description: "Which page names which other one in its text.",
    row: z.object({ id: z.string(), fromId: z.string(), toId: z.string() }),
    unique: [["fromId", "toId"]],
    indexes: [["toId"]],
    relations: {
      from: one("pages", { by: "fromId", onDelete: "cascade" }),
      to: one("pages", { by: "toId", onDelete: "cascade" }),
    },
  },
  {
    read: ({ person }) => ({ from: readablePage(person) }),
    write: ({ person }) => ({ from: writablePage(person) }),
  },
);
