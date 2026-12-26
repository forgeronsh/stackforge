// What the planning module offers the issues module: cycles, projects and milestones, read.
import { publicApi } from "@stackforge/sdk";

import { Cycle, type CycleRow } from "./domain/entities/cycle.entity.ts";
import type { MilestoneRow } from "./domain/entities/milestone.entity.ts";
import type { ProjectRow } from "./domain/entities/project.entity.ts";

export type { CycleRow } from "./domain/entities/cycle.entity.ts";
export { ZonedDay } from "./domain/value-objects/zoned-day.vo.ts";
export type { MilestoneRow } from "./domain/entities/milestone.entity.ts";
export type { ProjectRow } from "./domain/entities/project.entity.ts";

export const planningApi = publicApi("planning", ({ cycles, projects, milestones, clock }) => ({
  cycle: (cycleId: string): Promise<CycleRow> => cycles.get(cycleId),
  project: (projectId: string): Promise<ProjectRow> => projects.get(projectId),
  milestone: (milestoneId: string): Promise<MilestoneRow> => milestones.get(milestoneId),
  /** The cycle running now in a team, or null (no cycles, or a cooldown). */
  current: async (teamId: string): Promise<CycleRow | null> => {
    const rows: CycleRow[] = await cycles.list({ where: { teamId } });
    return rows.find((c) => Cycle.isCurrent(c, clock.now())) ?? null;
  },
  /** The last cycle of a team that ended, for done issues found during a cooldown. */
  previous: async (teamId: string): Promise<CycleRow | null> => {
    const rows: CycleRow[] = await cycles.list({ where: { teamId } });
    const ended = rows.filter((c) => c.endsAt <= clock.now()).sort((a, b) => b.number - a.number);
    return ended[0] ?? null;
  },
  /** Cycles not completed that have started: the ones to take a daily snapshot of. */
  running: async (): Promise<CycleRow[]> => {
    return cycles.list({ where: { completedAt: null, startsAt: { lte: clock.now() } } });
  },
}));

/** The queries and actions pages of other modules call, as types. */
export type { listCycles } from "./queries/list-cycles.query.ts";
export type { getProject } from "./queries/get-project.query.ts";
export type { listProjects } from "./queries/list-projects.query.ts";
export type { listInitiatives } from "./queries/list-initiatives.query.ts";
export type { addMilestone } from "./actions/add-milestone.action.ts";
export type { createProject } from "./actions/create-project.action.ts";
export type { editMilestone } from "./actions/edit-milestone.action.ts";
export type { postUpdate } from "./actions/post-update.action.ts";
export type { saveInitiative } from "./actions/save-initiative.action.ts";
export type { scheduleCycles } from "./actions/schedule-cycles.action.ts";
export type { updateProject } from "./actions/update-project.action.ts";
