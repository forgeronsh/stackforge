import { action, z } from "@stackforge/sdk";

import { Issue } from "../domain/entities/issue.entity.ts";

export const moveIssue = action(
  {
    name: "issues.move",
    description:
      "Move an issue to another team. It takes the next key there (ENG-57) and the first status of the same family; the old key still opens it. Labels of the old team, the cycle and the estimate are dropped.",
    access: "write",
    input: z.object({ issue: z.string(), teamId: z.string() }),
    output: Issue,
    emits: ["issue.updated"],
  },
  async ({ issue: ref, teamId }, { tracker, clock, authorize }) => {
    const { issue, team: from } = await tracker.writable(ref);
    if (from.id === teamId) return issue;
    const to = await tracker.teams().team(teamId);
    authorize("team.file", to);
    const kept = (await tracker.teams().labels(issue.labelIds))
      .filter((l: { teamId: string | null }) => l.teamId === null)
      .map((l: { id: string }) => l.id);
    const { number, key } = await tracker.takeKey(to, issue.id);
    const moved = Issue.setStatus(
      Issue.create({
        ...issue,
        teamId,
        number,
        key,
        labelIds: kept,
        cycleId: null,
        estimate: null,
        sortOrder: await tracker.lastSortOrder(teamId),
      }),
      await tracker.firstOf(to, issue.family),
      clock.now(),
    );
    // Sub-issues stay in their team and keep their parent.
    return tracker.save(issue, moved, "moved");
  },
);
