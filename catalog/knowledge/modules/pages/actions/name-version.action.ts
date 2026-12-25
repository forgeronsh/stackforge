import { action, z } from "@stackforge/sdk";

import { VersionName } from "../domain/entities/version.entity.ts";
import type { Desk } from "../services/desk.service.ts";

export const nameVersion = action(
  {
    name: "pages.nameVersion",
    description: "Give a version of a page a name, to find it again; null takes it away.",
    access: "write",
    input: z.object({ version: z.string(), name: VersionName.nullable() }),
  },
  async ({ version: id, name }, ctx) => {
    const { pageId } = await ctx.versions.patch(id, { name });
    await (ctx.desk as Desk).changed(pageId);
  },
);
