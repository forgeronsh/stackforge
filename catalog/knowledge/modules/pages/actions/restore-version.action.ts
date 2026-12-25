import { action, z } from "@stackforge/sdk";

import type { Desk } from "../services/desk.service.ts";

export const restoreVersion = action(
  {
    name: "pages.restoreVersion",
    description:
      "Bring the text of a page back to what an earlier version said. Nothing is lost: it is one more line in the history, and `undo` is the version to restore to come back.",
    access: "write",
    input: z.object({ version: z.string() }),
    output: z.object({ revision: z.int(), undo: z.string() }),
    emits: ["page.told"],
  },
  async ({ version: id }, ctx) => {
    const { versions } = ctx;
    const desk = ctx.desk as Desk;
    const version = await versions.get(id);
    const page = await desk.unlocked(version.pageId);
    const [last] = await versions.list({
      where: { pageId: page.id },
      orderBy: { number: "desc" },
      limit: 1,
    });
    const summary = `Back to version ${version.number}${version.name === null ? "" : `, “${version.name}”`}`;
    const { revision } = await desk.write(page, version.content, { summary });
    return { revision, undo: last!.id };
  },
);
