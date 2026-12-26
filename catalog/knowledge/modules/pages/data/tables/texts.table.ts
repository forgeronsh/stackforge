import { one, table, z } from "@stackforge/sdk";

import { readablePage, writablePage } from "../../../../shared/access.ts";
import { PageContent } from "../../domain/value-objects/page-content.vo.ts";

export const texts = table(
  "texts",
  {
    description: "The text of each page, apart from the page so that the tree reads fast.",
    row: z.object({
      /** That of the page. */
      id: z.string(),
      pageId: z.string(),
      title: z.string(),
      /** The words alone, for the search. */
      text: z.string(),
      content: PageContent,
      /** Counts the saves: a save made on an older one is refused. */
      revision: z.int(),
    }),
    unique: [["pageId"]],
    search: { title: 5, text: 1 },
    relations: { page: one("pages", { by: "pageId", onDelete: "cascade" }) },
  },
  {
    read: ({ person }) => ({ page: readablePage(person) }),
    write: ({ person }) => ({ page: writablePage(person) }),
  },
);
