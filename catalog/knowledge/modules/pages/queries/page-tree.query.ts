import { query, z } from "@stackforge/sdk";

import { Page } from "../domain/entities/page.entity.ts";

/** Past this, a wiki needs another way to show its menu. */
const MOST = 20_000;

export const pageTree = query(
  {
    name: "pages.tree",
    description:
      "Every page the person opens, without its text, neighbours in order: `spaceId` and `parentId` say where each is, a null space is a private page. With the ids of their favorites.",
    access: "read",
    input: z.object({ space: z.string().optional() }),
    output: z.object({ pages: z.array(Page), favorites: z.array(z.string()) }),
  },
  async ({ space }, { pages, favorites }) => ({
    pages: await pages.list({
      ...(space === undefined ? {} : { where: { spaceId: space } }),
      orderBy: { position: "asc" },
      limit: MOST,
    }),
    favorites: (await favorites.list({ orderBy: { createdAt: "asc" } })).map((f) => f.pageId),
  }),
);
