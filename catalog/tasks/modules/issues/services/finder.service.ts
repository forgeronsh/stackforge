// Turns a filter of issues (the conditions of issues.list and of saved views) into SQL.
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
     * The SQL condition of a filter: every condition met, and one of the `any` groups when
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
      const anyOf = (eb: any, column: string, values: string[], extra: string[] = []) => {
        const plain = values.filter((v) => v !== "none" && !extra.includes(v));
        return eb.or([
          ...(plain.length ? [eb(column, "in", plain)] : []),
          ...(values.includes("none") ? [eb(column, "is", null)] : []),
        ]);
      };
      // Ids are generated words ([a-z0-9_]), so the quoted id is enough inside a JSON array.
      const holds = (eb: any, column: string, id: string) => eb(column, "like", `%"${id}"%`);
      const conditions = (eb: any, c: IssueConditionsValue) => {
        const all: unknown[] = [];
        if (c.teamIds) all.push(eb("teamId", "in", c.teamIds));
        if (c.families) all.push(eb("family", "in", c.families));
        if (c.statusIds) all.push(eb("statusId", "in", c.statusIds));
        if (c.assigneeIds) all.push(anyOf(eb, "assigneeId", c.assigneeIds));
        if (c.creatorIds) all.push(eb("creatorId", "in", c.creatorIds));
        if (c.subscriberId) all.push(holds(eb, "subscriberIds", c.subscriberId));
        if (c.labelIds) all.push(eb.or(c.labelIds.map((id) => holds(eb, "labelIds", id))));
        if (c.allLabelIds) all.push(eb.and(c.allLabelIds.map((id) => holds(eb, "labelIds", id))));
        if (c.priorities) all.push(eb("priority", "in", c.priorities));
        if (c.projectIds) all.push(anyOf(eb, "projectId", c.projectIds));
        if (c.milestoneIds) all.push(anyOf(eb, "milestoneId", c.milestoneIds));
        if (c.cycleIds) {
          const ids = c.cycleIds.includes("current") ? [...c.cycleIds, ...current] : c.cycleIds;
          all.push(anyOf(eb, "cycleId", ids, ["current"]));
        }
        if (c.parentId) all.push(eb("parentId", "=", c.parentId));
        if (c.topLevel) all.push(eb("parentId", "is", null));
        if (c.dueBefore) all.push(eb("dueDate", "<=", c.dueBefore));
        if (c.dueAfter) all.push(eb("dueDate", ">=", c.dueAfter));
        if (c.staleDays) {
          const since = new Date(now - c.staleDays * 86_400_000).toISOString();
          all.push(eb("updatedAt", "<=", since));
        }
        if (c.search) {
          const words = c.search.toLowerCase();
          const has = (column: string) =>
            eb(eb.fn("instr", [eb.fn("lower", [eb.ref(column)]), eb.val(words)]), ">", 0);
          all.push(eb.or([has("title"), has("description"), eb("key", "=", words.toUpperCase())]));
        }
        return eb.and(all);
      };
      return (eb: any) => {
        const { any, ...top } = filter;
        return eb.and([
          conditions(eb, top),
          ...(any ? [eb.or(any.map((g) => conditions(eb, g)))] : []),
        ]);
      };
    },
  };
});
