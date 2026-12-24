import { handler } from "@stackforge/sdk";

import { Issue, type IssueRow } from "../domain/entities/issue.entity.ts";

/** A deleted milestone: its issues stay in the project, without milestone. */
export const clearMilestone = handler(
  { name: "clear-milestone", event: "milestone.deleted", mode: "queue" },
  async (payload, { issues }) => {
    const { milestoneId } = payload as { milestoneId: string };
    for await (const issue of issues.each({ where: { milestoneId } }) as AsyncIterable<IssueRow>)
      await issues.update(Issue.create({ ...issue, milestoneId: null }));
  },
);
