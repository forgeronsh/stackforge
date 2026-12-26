import { action, domainError, z } from "@stackforge/sdk";

import { CollectionValue, Page, PageTitle, Tag } from "../domain/entities/page.entity.ts";
import type { Desk } from "../services/desk.service.ts";

export const updatePage = action(
  {
    name: "pages.update",
    description:
      "Change what stands around the text of a page: its title, its owner, its lock, its value in the collection above it (`tag`), or whether its own subpages show as a collection.",
    access: "write",
    input: z.object({
      page: z.string(),
      title: PageTitle.optional(),
      ownerId: z.string().optional(),
      locked: z.boolean().optional(),
      tag: Tag.nullable().optional(),
      collection: CollectionValue.nullable().optional(),
    }),
    output: Page,
  },
  async ({ page: id, ...change }, ctx) => {
    const { pages, texts, directory, clock, person } = ctx;
    const desk = ctx.desk as Desk;
    const before = await desk.writable(id);
    if (before.locked && change.locked !== false && change.title !== undefined)
      throw domainError("CONFLICT", "This page is locked. Unlock it to change it.");
    if (change.ownerId !== undefined && change.ownerId !== before.ownerId) {
      const space = await desk.spaceOf(before);
      if (space === null)
        throw domainError(
          "CONFLICT",
          "A private page stays with its author. Move it to a space first.",
        );
      const next = await directory.find(change.ownerId);
      const role =
        next && (await desk.spaces().roleOf(space, { id: next.id, teams: next.teams ?? [] }));
      if (role !== "owner" && role !== "edit")
        throw domainError("CONFLICT", `The owner of a page must be able to edit ${space.name}.`);
    }
    const set = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined));
    if (Object.keys(set).length === 0) return before;
    const titled = change.title !== undefined && change.title !== before.title;
    if (titled) await texts.patch(id, { title: change.title! });
    const after = await pages.patch(id, {
      ...set,
      ...(titled ? { editedAt: clock.now(), editedBy: person.id } : {}),
    });
    if (after.locked !== before.locked) await desk.recheck({ pageId: id });
    await desk.changed(id);
    return after;
  },
);
