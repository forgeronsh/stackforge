import { one, table } from "@stackforge/sdk";

import { writablePage } from "../../../../shared/access.ts";
import { Share } from "../../domain/entities/share.entity.ts";

export const shares = table(
  "shares",
  {
    description: "The people a single page is opened to, on top of its space.",
    row: Share,
    unique: [["pageId", "personId"]],
    indexes: [["personId"]],
    relations: { page: one("pages", { by: "pageId", onDelete: "cascade" }) },
  },
  {
    read: ({ person }) => ({ OR: [{ personId: person.id }, { page: writablePage(person) }] }),
    write: ({ person }) => ({ page: writablePage(person) }),
  },
);
