import { action, z } from "@stackforge/sdk";

import { Status, type StatusRow } from "../domain/entities/status.entity.ts";

export const moveStatus = action(
  {
    name: "teams.moveStatus",
    description:
      "Move a status inside its family (index from 0): In review before In progress, say. Families keep their order.",
    access: "write",
    input: z.object({ statusId: z.string(), index: z.int().min(0) }),
    output: z.array(Status),
  },
  async ({ statusId, index }, { teams, statuses, authorize }) => {
    const status = await statuses.get(statusId);
    authorize("team.manage", await teams.get(status.teamId));
    const family = Status.sort(
      status,
      await statuses.list({ where: { teamId: status.teamId, family: status.family } }),
    ).filter((s) => s.id !== statusId);
    family.splice(Math.min(index, family.length), 0, status);
    const moved: StatusRow[] = [];
    for (const [position, s] of family.entries()) {
      moved.push(s.position === position ? s : await statuses.update({ ...s, position }));
    }
    return moved;
  },
);
