import { query, z } from "@stackforge/sdk";

import { commentablePage } from "../../../shared/access.ts";
import { Page } from "../domain/entities/page.entity.ts";
import { Share } from "../domain/entities/share.entity.ts";
import { monthOf } from "../domain/entities/visit.entity.ts";
import { PageContent } from "../domain/value-objects/page-content.vo.ts";

export const getPage = query(
  {
    name: "pages.get",
    description:
      "One page: its text as the JSON of the editor, the `revision` to give back when it is saved, and what the person may do with it. To read it as Markdown, use pages.read.",
    access: "read",
    input: z.object({ page: z.string() }),
    output: z.object({
      page: Page,
      content: PageContent,
      revision: z.int(),
      can: z.object({
        comment: z.boolean(),
        write: z.boolean(),
        /** Move, publish, share and delete it. */
        govern: z.boolean(),
      }),
      shares: z.array(Share),
      /** The pages that name this one. */
      namedBy: z.array(z.object({ id: z.string(), title: z.string() })),
      /** How many times it was read this month. */
      reads: z.int(),
    }),
  },
  async ({ page: id }, ctx) => {
    const { pages, texts, shares, links, visits, person, clock } = ctx;
    const page = await pages.get(id);
    const [text] = await texts.list({ where: { pageId: id } });
    const rights = (await pages.rights([id]))[id]!;
    const comment = await pages.count({ AND: [{ id }, commentablePage(person)] });
    const from = await links.list({ where: { toId: id }, with: { from: true }, limit: 50 });
    const [read] = await visits.aggregate({
      sum: ["times"],
      where: { pageId: id, month: monthOf(clock.now()) },
    });
    return {
      page,
      content: text!.content,
      revision: text!.revision,
      can: { comment: comment > 0, write: rights.write, govern: rights.delete },
      shares: rights.write
        ? await shares.list({ where: { pageId: id }, orderBy: { createdAt: "asc" } })
        : [],
      namedBy: from.flatMap((l) => (l.from ? [{ id: l.from.id, title: l.from.title }] : [])),
      reads: read?.sum.times ?? 0,
    };
  },
);
