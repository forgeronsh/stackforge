import { action, domainError, z } from "@stackforge/sdk";

import { Page, SPACING, type PageRow } from "../domain/entities/page.entity.ts";
import { Space } from "../../spaces/index.ts";
import type { Desk } from "../services/desk.service.ts";

export const movePage = action(
  {
    name: "pages.move",
    description:
      "Move a page, with everything under it: to a space, under another page (`parent`), or back to private (`space` null). `before` puts it just before one of its new neighbours; without, it goes last.",
    access: "write",
    input: z.object({
      page: z.string(),
      space: z.string().nullable(),
      parent: z.string().nullable().default(null),
      before: z.string().nullable().default(null),
    }),
    output: Page,
  },
  async ({ page: id, space, parent, before }, ctx) => {
    const { pages, person } = ctx;
    const desk = ctx.desk as Desk;
    const page = await desk.governed(id);
    const above = parent === null ? null : await pages.get(parent);
    const spaceId = above ? above.spaceId : space;
    const all = await pages.list({ where: { spaceId: page.spaceId }, limit: 20_000 });
    const branch = Page.branch(page, all);
    if (parent !== null && branch.includes(parent))
      throw domainError("CONFLICT", "A page does not go under itself.");
    if (above?.spaceId === null && above.ownerId !== person.id)
      throw domainError("FORBIDDEN", "Only its author adds pages under a private page.");

    const neighbours = (
      await pages.list({
        where: { spaceId, parentId: parent },
        orderBy: { position: "asc" },
        limit: 20_000,
      })
    ).filter((p) => p.id !== id);
    let position = Page.placeAmong(page, neighbours, before);
    if (position === null) {
      for (const [i, one] of neighbours.entries())
        await pages.patch(one.id, { position: (i + 1) * SPACING });
      position = (neighbours.findIndex((p) => p.id === before) + 0.5) * SPACING;
    }

    let life: Partial<PageRow> = {};
    if (spaceId !== page.spaceId) {
      const rest = all.filter((p) => branch.includes(p.id));
      if (spaceId === null && rest.some((p) => p.ownerId !== person.id))
        throw domainError("FORBIDDEN", "Only your own pages become private.");
      const target = spaceId === null ? null : await desk.spaces().space(spaceId);
      // What its new place asks for: a private page is a draft, and a space where a second
      // person says yes gets to say it.
      const lived = (p: PageRow): Partial<PageRow> => {
        const { status, requestedBy, verifiedBy, verifiedUntil } = Page.unpublished(p);
        if (target === null) return { status, requestedBy, verifiedBy, verifiedUntil };
        return p.status === "published" && Space.asksFirst(target, person.id)
          ? { status: "review", requestedBy: person.id, verifiedBy, verifiedUntil }
          : {};
      };
      for (const p of rest) if (p.id !== id) await pages.patch(p.id, { spaceId, ...lived(p) });
      life = { spaceId, tag: null, ...lived(page) };
    }
    const after = await pages.patch(id, { parentId: parent, position, ...life });
    if (spaceId !== page.spaceId) await desk.recheck({ pageId: { in: branch } });
    await desk.changed(id);
    return after;
  },
);
