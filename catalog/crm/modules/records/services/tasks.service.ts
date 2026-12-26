// Tasks, seen from the CRM. An Organization may not have it, have an older one, or not let this
// person in: then the CRM offers nothing of it, and what it already knows still shows.
import { isStackforgeError, service, type Context } from "@stackforge/sdk";

import { issueStates, listTeams } from "../../../bridges/tasks.consume.ts";
import type { IssueState } from "../domain/entities/issue-link.entity.ts";

interface TeamOfTasks {
  key: string;
  name: string;
}
export interface TasksApp {
  /** Where this person may file an issue; none when Tasks does not answer. */
  teams(): Promise<TeamOfTasks[]>;
  states(ids: readonly string[]): Promise<Map<string, IssueState>>;
}

const ABSENT = new Set(["UNAVAILABLE", "PRECONDITION_FAILED", "NOT_FOUND", "FORBIDDEN"]);

async function orNothing<T>(ask: Promise<T[]>): Promise<T[]> {
  try {
    return await ask;
  } catch (error) {
    if (isStackforgeError(error) && ABSENT.has(error.code)) return [];
    throw error;
  }
}

export const tasksApp = service("tasksApp", ({ bridges }: Context): TasksApp => ({
  teams: () => orNothing(bridges.call(listTeams, {})),
  async states(ids) {
    if (ids.length === 0) return new Map();
    const found = await orNothing(bridges.call(issueStates, { issues: [...ids] }));
    return new Map(found.map((issue) => [issue.id, issue]));
  },
}));
