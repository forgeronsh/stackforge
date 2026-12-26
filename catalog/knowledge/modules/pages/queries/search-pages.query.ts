import { query, z } from "@stackforge/sdk";

import { Page } from "../domain/entities/page.entity.ts";

export const searchPages = query(
  {
    name: "pages.search",
    description:
      "Find pages by their title and their text, the closest first, with the words around what was found. Only the pages the person opens.",
    access: "read",
    input: z.object({
      text: z.string().max(300),
      space: z.string().optional(),
      limit: z.int().min(1).max(50).default(20),
    }),
    output: z.array(z.object({ page: Page, excerpt: z.string() })),
    cliArgs: ["text"],
  },
  async ({ text, space, limit }, { texts }) => {
    if (text.trim() === "") return [];
    const found = await texts.search(text, {
      with: { page: true },
      limit,
      ...(space === undefined ? {} : { where: { page: { spaceId: space } } }),
    });
    return found.flatMap(({ row, excerpt }) => (row.page ? [{ page: row.page, excerpt }] : []));
  },
);
