import { action, z } from "@stackforge/sdk";

import { Status, StatusFields } from "../domain/entities/status.entity.ts";

export const editStatus = action(
  {
    name: "teams.editStatus",
    description: "Rename a status, or change its colour or description.",
    access: "write",
    input: StatusFields.partial().extend({ statusId: z.string() }),
    output: Status,
  },
  async ({ statusId, ...changes }, { teams, statuses, authorize }) => {
    const status = await statuses.get(statusId);
    authorize("team.manage", await teams.get(status.teamId));
    return statuses.update(Status.edit(status, changes));
  },
);
