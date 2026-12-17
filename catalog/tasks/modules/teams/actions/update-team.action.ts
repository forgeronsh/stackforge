import { action, domainError, z } from "@stackforge/sdk";

import { Status } from "../domain/entities/status.entity.ts";
import { Team, TeamFields, TeamSettings } from "../domain/entities/team.entity.ts";

export const updateTeam = action(
  {
    name: "teams.update",
    description:
      "Change a team: name, key, description, colour, privacy, lead, default status or settings (triage, cycles, estimates, SLA rules, auto close and archive). Settings merge with the current ones.",
    access: "write",
    input: TeamFields.partial().extend({
      teamId: z.string(),
      leadId: z.string().nullable().optional(),
      defaultStatusId: z.string().optional(),
      settings: z
        .object({
          timezone: TeamSettings.shape.timezone.optional(),
          triage: z.object({ enabled: z.boolean() }).partial().optional(),
          cycles: TeamSettings.shape.cycles.unwrap().partial().optional(),
          estimates: TeamSettings.shape.estimates.unwrap().partial().optional(),
          sla: TeamSettings.shape.sla.unwrap().partial().optional(),
          autoCloseMonths: TeamSettings.shape.autoCloseMonths.optional(),
          autoArchiveMonths: TeamSettings.shape.autoArchiveMonths.optional(),
        })
        .optional(),
    }),
    output: Team,
    emits: ["team.keyChanged"],
  },
  async ({ teamId, defaultStatusId, ...changes }, { teams, statuses, authorize, events }) => {
    const team = await teams.get(teamId);
    authorize("team.manage", team);
    if (changes.key !== undefined && changes.key !== team.key) {
      const taken = await teams.list({ where: { key: changes.key } });
      if (taken.length > 0) throw domainError("CONFLICT", `The key ${changes.key} is taken.`);
    }
    let next = Team.edit(team, changes as Parameters<typeof Team.edit>[1]);
    if (defaultStatusId !== undefined) {
      const status = await statuses.get(defaultStatusId);
      if (status.teamId !== teamId || !Status.canBeDefault(status)) {
        throw domainError(
          "CONFLICT",
          "The default status is a backlog or todo status of the team.",
        );
      }
      next = Team.create({ ...next, defaultStatusId });
    }
    if (next.key !== team.key) {
      events.emit("team.keyChanged", { teamId, from: team.key, to: next.key });
    }
    return teams.update(next);
  },
);
