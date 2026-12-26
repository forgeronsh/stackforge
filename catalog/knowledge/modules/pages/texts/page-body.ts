import { sharedText, type SharedTextDefinition } from "@stackforge/sdk";

import { asRich, withLastLine } from "../domain/value-objects/page-content.vo.ts";

/** What the desk does of it. The desk imports this file: its own type would go round in a circle. */
interface Follower {
  follow(id: string, people: readonly string[]): Promise<void>;
}

/**
 * The text of a page while people write it. The table `texts` follows it some seconds later: the
 * search, the history and those who read without an editor use that one.
 */
export const pageBody: SharedTextDefinition = sharedText(
  {
    name: "pages.body",
    description: "The text of a page, which several people write at once.",
    access: "read",
    write: "write",
    table: "pages",
  },
  {
    // The rights of the table say who reads and who writes; a lock holds everyone back.
    open: async ({ id }, { pages }) => ((await pages.get(id)).locked ? "read" : "write"),
    start: async ({ id }, { texts }) => {
      const [text] = await texts.list({ where: { pageId: id } });
      return text ? asRich(withLastLine(text.content)) : null;
    },
    saved: ({ id, people }, ctx) => (ctx.desk as Follower).follow(id, people),
  },
);
