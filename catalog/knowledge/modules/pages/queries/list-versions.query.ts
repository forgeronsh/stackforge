import { query, z } from "@stackforge/sdk";

import { VersionName } from "../domain/entities/version.entity.ts";

export const listVersions = query(
  {
    name: "pages.versions",
    description:
      "The history of a page, the latest first, 30 at a time: who worked on it, when, and what changed in one line.",
    access: "read",
    input: z.object({ page: z.string(), after: z.string().nullable().default(null) }),
    output: z.object({
      versions: z.array(
        z.object({
          id: z.string(),
          number: z.int(),
          authorId: z.string(),
          withIds: z.array(z.string()),
          savedAt: z.date(),
          summary: z.string(),
          name: VersionName.nullable(),
        }),
      ),
      next: z.string().nullable(),
    }),
  },
  async ({ page, after }, { pages, versions }) => {
    await pages.get(page);
    const { rows, next } = await versions.page({
      where: { pageId: page },
      orderBy: { number: "desc" },
      limit: 30,
      after,
    });
    const shown = rows.map(({ id, number, authorId, withIds, savedAt, summary, name }) => ({
      ...{ id, number, authorId, withIds, savedAt, summary, name },
    }));
    return { versions: shown, next };
  },
);
