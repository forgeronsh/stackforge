// Turns a filter of issues (the conditions of issues.list and of saved views) into what `issues.list` takes.
import { service, type Context } from "@stackforge/sdk";

import type { IssueConditionsValue } from "../../views/index.ts";

export const finder = service("finder", (ctx: Context) => {
  const { clock } = ctx;
  const tracker = ctx.tracker as {
    readableTeamIds(): Promise<string[]>;
    planning(): { current(teamId: string): Promise<{ id: string } | null> };
  };
  return {
    /**
     * The `where` of a filter: every condition met, and one of the `any` groups when
     * there are some. "me" is already resolved; "none" means no value; cycle "current" is the
     * running cycle of each team.
     */
    async matching(filter: IssueConditionsValue & { any?: IssueConditionsValue[] }) {
      const wantsCurrent = [filter, ...(filter.any ?? [])].some((c) =>
        c.cycleIds?.includes("current"),
      );
      const current: string[] = [];
      if (wantsCurrent) {
        for (const teamId of await tracker.readableTeamIds()) {
          const cycle = await tracker.planning().current(teamId);
          if (cycle) current.push(cycle.id);
        }
      }
      const now = clock.now().getTime();
      const ids = (values: string[]) => ({ in: values.map((v) => (v === "none" ? null : v)) });
      const conditions = (c: IssueConditionsValue) => ({
        AND: [
          ...(c.teamIds ? [{ teamId: { in: c.teamIds } }] : []),
          ...(c.families ? [{ family: { in: c.families } }] : []),
          ...(c.statusIds ? [{ statusId: { in: c.statusIds } }] : []),
          ...(c.assigneeIds ? [{ assigneeId: ids(c.assigneeIds) }] : []),
          ...(c.creatorIds ? [{ creatorId: { in: c.creatorIds } }] : []),
          ...(c.subscriberId ? [{ subscriberIds: { has: c.subscriberId } }] : []),
          ...(c.labelIds ? [{ labelIds: { hasAny: c.labelIds } }] : []),
          ...(c.allLabelIds ? [{ labelIds: { hasAll: c.allLabelIds } }] : []),
          ...(c.priorities ? [{ priority: { in: c.priorities } }] : []),
          ...(c.projectIds ? [{ projectId: ids(c.projectIds) }] : []),
          ...(c.milestoneIds ? [{ milestoneId: ids(c.milestoneIds) }] : []),
          ...(c.cycleIds
            ? [{ cycleId: ids(c.cycleIds.flatMap((id) => (id === "current" ? current : [id]))) }]
            : []),
          ...(c.parentId ? [{ parentId: c.parentId }] : []),
          ...(c.topLevel ? [{ parentId: null }] : []),
          ...(c.dueBefore ? [{ dueDate: { lte: c.dueBefore } }] : []),
          ...(c.dueAfter ? [{ dueDate: { gte: c.dueAfter } }] : []),
          ...(c.staleDays
            ? [{ updatedAt: { lte: new Date(now - c.staleDays * 86_400_000) } }]
            : []),
          ...(c.search
            ? [
                {
                  OR: [
                    { title: { contains: c.search } },
                    { description: { contains: c.search } },
                    { key: c.search.toUpperCase() },
                  ],
                },
              ]
            : []),
        ],
      });
      const { any, ...top } = filter;
      return { AND: [conditions(top), ...(any ? [{ OR: any.map(conditions) }] : [])] };
    },
  };
});
