import { on, trigger } from "@stackforge/sdk";

import { Issue, type IssueRow } from "../domain/entities/issue.entity.ts";

/**
 * A cycle ended: its unfinished issues (todo and started) go to the next cycle, as in Linear.
 * Issues sent back to the backlog or triage leave the cycle; done and canceled ones stay.
 */
export const rollOverCycle = trigger(
  { name: "roll-over-cycle", on: on.event("cycle.completed", { mode: "queue" }) },
  async (payload, { issues, tracker }) => {
    const { cycleId, nextCycleId } = payload as { cycleId: string; nextCycleId: string | null };
    for await (const issue of issues.each({ where: { cycleId } }) as AsyncIterable<IssueRow>) {
      if (issue.trashedAt) continue;
      const open = issue.family === "unstarted" || issue.family === "started";
      const leaves = issue.family === "backlog" || issue.family === "triage";
      if (!open && !leaves) continue;
      const next = Issue.create({ ...issue, cycleId: open ? nextCycleId : null });
      await tracker.save(issue, next);
    }
  },
);
