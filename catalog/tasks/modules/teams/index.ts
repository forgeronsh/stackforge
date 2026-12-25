// What the teams module offers the other modules of Tasks: read access to teams, their
// statuses and labels. Rules stay here: the caller still authorizes against the team policy.
import { publicApi } from "@stackforge/sdk";

import type { LabelRow } from "./domain/entities/label.entity.ts";
import { Status, type StatusRow } from "./domain/entities/status.entity.ts";
import type { TeamRow } from "./domain/entities/team.entity.ts";

export type { LabelRow } from "./domain/entities/label.entity.ts";
export type { StatusFamilyValue, StatusRow } from "./domain/entities/status.entity.ts";
export type { SlaRuleValue, TeamRow, TeamSettingsValue } from "./domain/entities/team.entity.ts";
export { CLOSED_FAMILIES, StatusFamily } from "./domain/entities/status.entity.ts";

export const teamsApi = publicApi("teams", ({ teams, statuses, labels }) => ({
  /** The team, or NOT_FOUND. */
  team: (teamId: string): Promise<TeamRow> => teams.get(teamId),
  /** Every team, archived ones included. */
  all: (): Promise<TeamRow[]> => teams.list(),
  status: (statusId: string): Promise<StatusRow> => statuses.get(statusId),
  /** The statuses of a team in workflow order. */
  statuses: async (teamId: string): Promise<StatusRow[]> => {
    const rows: StatusRow[] = await statuses.list({ where: { teamId } });
    return rows.length === 0 ? [] : Status.sort(rows[0]!, rows);
  },
  /** The labels with these ids; an unknown id is left out. */
  labels: async (ids: readonly string[]): Promise<LabelRow[]> => {
    const found: (LabelRow | null)[] = await Promise.all(ids.map((id) => labels.find(id)));
    return found.filter((l): l is LabelRow => l !== null);
  },
}));

/** The queries pages of other modules call, as types (nothing of the server reaches them). */
export type { getTeam } from "./queries/get-team.query.ts";
export type { listTeams } from "./queries/list-teams.query.ts";
export type { listPeople } from "./queries/list-people.query.ts";
export type { lookup } from "./queries/lookup.query.ts";
export type { addLabel } from "./actions/add-label.action.ts";
export type { addStatus } from "./actions/add-status.action.ts";
export type { createTeam } from "./actions/create-team.action.ts";
export type { joinTeam } from "./actions/join-team.action.ts";
export type { leaveTeam } from "./actions/leave-team.action.ts";
export type { updateTeam } from "./actions/update-team.action.ts";
export type { editLabel } from "./actions/edit-label.action.ts";
export type { editStatus } from "./actions/edit-status.action.ts";
