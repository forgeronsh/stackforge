import { action, domainError, z } from "@stackforge/sdk";

import { Comment } from "../domain/entities/comment.entity.ts";
import { Issue } from "../domain/entities/issue.entity.ts";

export const declineIssue = action(
  {
    name: "issues.decline",
    description:
      "Decline an issue in triage: it goes to the team's canceled status, with the reason as a comment for whoever asked.",
    access: "write",
    input: z.object({ issue: z.string(), reason: z.string().trim().min(1).max(2000).optional() }),
    output: Issue,
    emits: ["issue.updated"],
  },
  async ({ issue: ref, reason }, { tracker, comments, ids, person, clock }) => {
    const { issue, team } = await tracker.writable(ref);
    if (issue.family !== "triage") throw domainError("CONFLICT", `${issue.key} is not in triage.`);
    if (reason) {
      await comments.insert(
        Comment.create({
          id: ids.next("cm"),
          issueId: issue.id,
          authorId: person.id,
          body: reason,
          parentId: null,
          editedAt: null,
          deletedAt: null,
        }),
      );
    }
    const canceled = await tracker.firstOf(team, "canceled");
    return tracker.save(issue, Issue.setStatus(issue, canceled, clock.now()));
  },
);
