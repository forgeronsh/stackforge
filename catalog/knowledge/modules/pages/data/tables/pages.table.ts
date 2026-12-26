import { many, one, table } from "@stackforge/sdk";

import { editorOfPlace, readablePage, writablePage } from "../../../../shared/access.ts";
import { Page } from "../../domain/entities/page.entity.ts";

export const pages = table(
  "pages",
  {
    description: "The pages, where each stands in the tree and in its life. Their text is apart.",
    row: Page,
    trash: { days: 30 },
    history: true,
    indexes: [["spaceId", "position"], ["parentId"]],
    relations: {
      space: one("spaces", { by: "spaceId", onDelete: "restrict" }),
      parent: one("pages", { by: "parentId", onDelete: "cascade" }),
      shares: many("shares", { by: "pageId" }),
    },
  },
  {
    read: ({ person }) => readablePage(person),
    write: ({ person }) => writablePage(person),
    // Someone a single page is shared with writes it: they neither add pages nor delete it.
    insert: ({ person }) => editorOfPlace(person),
    delete: ({ person }) => editorOfPlace(person),
  },
);
