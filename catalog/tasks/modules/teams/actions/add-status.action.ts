import { action, z } from "@stackforge/sdk";

import { Status, StatusFamily, StatusFields } from "../domain/entities/status.entity.ts";

export const addStatus = action(
  {
    name: "teams.addStatus",
    description:
      "Add a status to a team's workflow, at the end of its family (backlog, unstarted, started, completed or canceled).",
    access: "write",
    input: StatusFields.extend({
      teamId: z.string(),
      family: StatusFamily.exclude(["triage", "duplicate"]),
      description: StatusFields.shape.description.default(""),
    }),
    output: Status,
    cliArgs: ["teamId", "name", "family"],
  },
  async ({ teamId, ...fields }, { teams, statuses, ids, authorize }) => {
    authorize("team.manage", await teams.get(teamId));
    const family = await statuses.count({ teamId, family: fields.family });
    return statuses.insert(
      Status.create({ ...fields, id: ids.next("st"), teamId, position: family }),
    );
  },
);
