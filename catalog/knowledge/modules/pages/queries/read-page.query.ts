import { query, z } from "@stackforge/sdk";

import { Page, PageStatus } from "../domain/entities/page.entity.ts";
import { PageContent } from "../domain/value-objects/page-content.vo.ts";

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
  async ({ page: id }, { pages, texts, clock }) => {
    const page = await pages.get(id);
    const [text] = await texts.list({ where: { pageId: id } });
    const { title, status, ownerId, verifiedUntil, editedAt } = page;
    return {
      ...{ id, title, status, ownerId, verifiedUntil, editedAt },
      markdown: PageContent.markdown(text!.content),
      revision: text!.revision,
      late: Page.isLate(page, clock.now()),
    };
  },
);
