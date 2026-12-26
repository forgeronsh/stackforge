import { query, z } from "@stackforge/sdk";

import { PageContent } from "../domain/value-objects/page-content.vo.ts";

export const getVersion = query(
  {
    name: "pages.version",
    description:
      "What a page said in one version, with what that version changed: the words it added carry the mark `added`, those it took away the mark `removed`.",
    access: "read",
    input: z.object({ version: z.string() }),
    output: z.object({
      id: z.string(),
      pageId: z.string(),
      number: z.int(),
      savedAt: z.date(),
      content: z.looseObject({ type: z.literal("doc") }),
    }),
  },
  async ({ version: id }, { versions }) => {
    const version = await versions.get(id);
    const { pageId, number, savedAt, content } = version;
    const [before] = await versions.list({
      where: { pageId, number: { lt: number } },
      orderBy: { number: "desc" },
      limit: 1,
    });
    const shown = before ? PageContent.compareTo(before.content, content) : content;
    return { id, pageId, number, savedAt, content: { ...shown, type: "doc" as const } };
  },
);
