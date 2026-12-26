import { action, z } from "@stackforge/sdk";

import type { Desk } from "../services/desk.service.ts";

/** Kept in the key of the file: its name, without what an address or a disk refuses. */
const plainName = (name: string): string =>
  name.replaceAll(/[^\p{L}\p{N}._ -]+/gu, "_").slice(-120);

export const addFile = action(
  {
    name: "pages.addFile",
    description:
      "Open the upload of a file of a page (20 MB at most). The page shows it once its text holds a `file` block with this `key`.",
    access: "write",
    input: z.object({
      page: z.string(),
      name: z.string().trim().min(1).max(200),
      size: z.int().min(1).max(20_000_000),
      type: z.string().max(100),
    }),
    output: z.object({ key: z.string(), upload: z.unknown() }),
  },
  async ({ page, name, size, type }, ctx) => {
    await (ctx.desk as Desk).unlocked(page);
    const key = `pages/${page}/${ctx.ids.next("fl")}/${plainName(name)}`;
    return { key, upload: await ctx.files.upload(key, { size, contentType: type }) };
  },
);
