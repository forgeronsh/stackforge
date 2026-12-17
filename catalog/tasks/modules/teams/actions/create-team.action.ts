import { action, domainError } from "@stackforge/sdk";

import { DEFAULT_WORKFLOW, Status } from "../domain/entities/status.entity.ts";
import { Team, TeamFields, TeamSettings } from "../domain/entities/team.entity.ts";

export const createTeam = action(
  {
    name: "teams.create",
    description:
      "Create a team with its key (OPS gives OPS-1, OPS-2...) and the default workflow: Triage, Backlog, Todo, In progress, In review, Done, Canceled, Duplicate. The creator joins it and leads it.",
    access: "admin",
    input: TeamFields.extend({
      description: TeamFields.shape.description.default(""),
      color: TeamFields.shape.color.default("#5e6ad2"),
      private: TeamFields.shape.private.default(false),
      settings: TeamSettings.prefault({}),
    }),
    output: Team,
    emits: ["team.created"],
    cliArgs: ["key", "name"],
  },
  async (input, { teams, statuses, ids, person, events }) => {
    const taken = await teams.list({ where: { key: input.key } });
    if (taken.length > 0) throw domainError("CONFLICT", `The key ${input.key} is taken.`);
    const teamId = ids.next("tm");
    const positions = new Map<string, number>();
    const created = DEFAULT_WORKFLOW.map((s) => {
      const position = positions.get(s.family) ?? 0;
      positions.set(s.family, position + 1);
      return Status.create({ ...s, id: ids.next("st"), teamId, description: "", position });
    });
    for (const status of created) await statuses.insert(status);
    const team = await teams.insert(
      Team.create({
        ...input,
        id: teamId,
        memberIds: [person.id],
        leadId: person.id,
        defaultStatusId: created.find((s) => s.family === "backlog")!.id,
        archivedAt: null,
      }),
    );
    events.emit("team.created", { id: team.id, key: team.key, name: team.name });
    return team;
  },
);
