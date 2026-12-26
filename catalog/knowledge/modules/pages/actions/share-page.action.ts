import { action, z } from "@stackforge/sdk";

import { RoleValue } from "../../spaces/index.ts";
import { Share } from "../domain/entities/share.entity.ts";
import type { Desk } from "../services/desk.service.ts";

export const sharePage = action(
  {
    name: "pages.share",
    description:
      "Open one page to one person, on top of what its space gives them: read, comment or edit. A null role takes it back.",
    access: "write",
    input: z.object({ page: z.string(), person: z.string(), role: RoleValue.nullable() }),
    output: z.array(Share),
    emits: ["page.told"],
  },
  async ({ page, person: personId, role }, ctx) => {
    const { shares, ids } = ctx;
    const desk = ctx.desk as Desk;
    await desk.governed(page);
    const [share] = await shares.list({ where: { pageId: page, personId } });
    if (role === null) {
      if (share) await shares.delete(share.id);
    } else if (share) await shares.patch(share.id, { role });
    else {
      await shares.insert({ id: ids.next("sh"), pageId: page, personId, role });
      desk.tell("shared", page, [personId]);
    }
    await desk.recheck({ pageId: page });
    await desk.changed(page);
    return shares.list({ where: { pageId: page }, orderBy: { createdAt: "asc" } });
  },
);
