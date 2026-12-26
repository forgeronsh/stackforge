import { action, domainError, z } from "@stackforge/sdk";

import { PageContent, readMarkdown } from "../domain/value-objects/page-content.vo.ts";
import type { Desk } from "../services/desk.service.ts";

export const writePage = action(
  {
    name: "pages.write",
    description:
      "Replace the text of a page, as Markdown or as the JSON of the editor. `revision` is the one that was read: if someone changed the page since, nothing is saved and the answer is CONFLICT.",
    access: "write",
    input: z.object({
      page: z.string(),
      revision: z.int(),
      markdown: z.string().max(400_000).optional(),
      content: PageContent.optional(),
    }),
    output: z.object({ revision: z.int(), editedAt: z.date() }),
    emits: ["page.told"],
  },
  async ({ page: id, revision, markdown, content }, ctx) => {
    const desk = ctx.desk as Desk;
    const text =
      content ?? (markdown === undefined ? null : PageContent.parse(readMarkdown(markdown)));
    if (text === null)
      throw domainError("INVALID_INPUT", "Give the text: `markdown` or `content`.");
    return desk.write(await desk.unlocked(id), text, { revision });
  },
);
