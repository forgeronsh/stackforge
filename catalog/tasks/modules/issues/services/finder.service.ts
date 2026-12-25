// Turns a filter of issues (the conditions of issues.list and of saved views) into what `issues.list` takes.
import { service, type Context, type SearchResult } from "@stackforge/sdk";

import type { IssueConditionsValue } from "../../views/index.ts";

export const finder = service("finder", (ctx: Context) => {
  const { clock, issues } = ctx;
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
        ],
      });
      const group = async (c: IssueConditionsValue) => {
        const where = conditions(c);
        if (!c.search) return where;
        // Among the issues the person reads and the group keeps: the search gives 100 at most.
        const readable = { teamId: { in: await tracker.readableTeamIds() } };
        const found: SearchResult<{ id: string }>[] = await issues.search(c.search, {
          where: { AND: [readable, where] },
          limit: 100,
        });
        // A list has its own order: what takes a mistake to find would sit among exact answers.
        const exact = found.filter((hit) => !hit.approximate);
        const ids = (exact.length > 0 ? exact : found).map((hit) => hit.row.id);
        return { AND: [where, { OR: [{ id: { in: ids } }, { key: c.search.toUpperCase() }] }] };
      };
      const { any, ...top } = filter;
      const [all, ...some] = await Promise.all([top, ...(any ?? [])].map(group));
      return { AND: [all, ...(any ? [{ OR: some }] : [])] };
    },
  };
});
