import { action, z } from "@stackforge/sdk";

export const favoritePage = action(
  {
    name: "pages.favorite",
    description: "Keep a page at the top of the person's menu, or take it away (`on` false).",
    access: "read",
    input: z.object({ page: z.string(), on: z.boolean() }),
  },
  async ({ page, on }, { pages, favorites, person, realtime }) => {
    await pages.get(page);
    const where = { personId: person.id, pageId: page };
    const [kept] = await favorites.list({ where });
    if (on && !kept) await favorites.insert({ id: `${person.id}:${page}`, ...where });
    if (!on && kept) await favorites.delete(kept.id);
    await realtime.publish("pages", "changed");
  },
);
