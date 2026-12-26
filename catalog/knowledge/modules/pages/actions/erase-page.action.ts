import { action, z } from "@stackforge/sdk";

import type { Desk } from "../services/desk.service.ts";

export const erasePage = action(
  {
    name: "pages.erase",
    description:
      "Delete a page of the trash for good, with everything under it, its history and its files.",
    access: "delete",
    confirm: true,
    input: z.object({ page: z.string() }),
  },
  async ({ page: id }, ctx) => {
    const { pages, files } = ctx;
    const page = await pages.get(id, { trash: "only" });
    const under = await pages.list({
      where: { spaceId: page.spaceId },
      trash: "only",
      limit: 20_000,
    });
    const branch = [page.id];
    for (const one of branch)
      branch.push(...under.filter((p) => p.parentId === one).map((p) => p.id));
    await pages.delete(id, { forever: true });
    for (const one of branch)
      for (const key of await files.list(`pages/${one}/`)) await files.delete(key);
    await (ctx.desk as Desk).changed(id);
  },
);
