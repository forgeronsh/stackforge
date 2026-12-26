import { action, domainError, z } from "@stackforge/sdk";

import { Page, PageTitle, SPACING } from "../domain/entities/page.entity.ts";
import { BLANK, PageContent, readMarkdown } from "../domain/value-objects/page-content.vo.ts";
import type { Desk } from "../services/desk.service.ts";

export const createPage = action(
  {
    name: "pages.create",
    description:
      "Write a new page, as a draft: in a space, under another page (`parent`), or private when neither is given. Its text comes as `markdown`, where [Name](person:<id>) and [Title](page:<id>) name a person and a page.",
    access: "write",
    input: z.object({
      title: PageTitle.default(""),
      space: z.string().nullable().default(null),
      parent: z.string().nullable().default(null),
      markdown: z.string().max(400_000).optional(),
      content: PageContent.optional(),
    }),
    output: Page,
    emits: ["page.told"],
    cliArgs: ["title"],
  },
  async ({ title, space, parent, markdown, content }, ctx) => {
    const { pages, texts, versions, ids, clock, person } = ctx;
    const desk = ctx.desk as Desk;
    const above = parent === null ? null : await pages.get(parent);
    if (above?.spaceId === null && above.ownerId !== person.id)
      throw domainError("FORBIDDEN", "Only its author adds pages under a private page.");
    const spaceId = above ? above.spaceId : space;
    if (spaceId !== null) await desk.spaces().space(spaceId);
    const [last] = await pages.list({
      where: { spaceId, parentId: parent },
      orderBy: { position: "desc" },
      limit: 1,
    });
    const now = clock.now();
    const page = await pages.insert(
      Page.create({
        id: ids.next("pg"),
        spaceId,
        parentId: parent,
        position: (last?.position ?? 0) + SPACING,
        title,
        ownerId: person.id,
        status: "draft",
        requestedBy: null,
        verifiedBy: null,
        verifiedUntil: null,
        locked: false,
        collection: null,
        tag: null,
        editedAt: now,
        editedBy: person.id,
      }),
    );
    const text =
      content ?? (markdown === undefined ? BLANK : PageContent.parse(readMarkdown(markdown)));
    await texts.insert({
      id: page.id,
      pageId: page.id,
      title,
      text: PageContent.plain(text),
      content: text,
      revision: 1,
    });
    await versions.insert({
      id: ids.next("vr"),
      pageId: page.id,
      number: 1,
      authorId: person.id,
      withIds: [],
      startedAt: now,
      savedAt: now,
      summary: "Created the page",
      name: null,
      content: text,
    });
    await desk.link(page.id, text);
    desk.tell("mention", page.id, PageContent.people(text));
    await desk.changed(page.id);
    return page;
  },
);
