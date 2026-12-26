import { query, z } from "@stackforge/sdk";

import { Page, PageStatus } from "../domain/entities/page.entity.ts";
import { PageContent } from "../domain/value-objects/page-content.vo.ts";
import type { Desk } from "../services/desk.service.ts";

export const readPage = query(
  {
    name: "pages.read",
    description:
      "One page as Markdown, with the `revision` that pages.write asks for. `late` says that its owner should check it again before anyone relies on it.",
    access: "read",
    input: z.object({ page: z.string() }),
    output: z.object({
      id: z.string(),
      title: z.string(),
      markdown: z.string(),
      revision: z.int(),
      status: PageStatus,
      ownerId: z.string(),
      verifiedUntil: z.date().nullable(),
      late: z.boolean(),
      editedAt: z.date(),
    }),
    cliArgs: ["page"],
  },
  async ({ page: id }, ctx) => {
    const { pages, texts, clock } = ctx;
    const page = await pages.get(id);
    // What people are writing now, before it reaches the table.
    const live = await (ctx.desk as Desk).live(id);
    const [text] = await texts.list({ where: { pageId: id } });
    const { title, status, ownerId, verifiedUntil, editedAt } = page;
    return {
      ...{ id, title, status, ownerId, verifiedUntil, editedAt },
      markdown: PageContent.markdown(live ?? text!.content),
      revision: text!.revision,
      late: Page.isLate(page, clock.now()),
    };
  },
);
