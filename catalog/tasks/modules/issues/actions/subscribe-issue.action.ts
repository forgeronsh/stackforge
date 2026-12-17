import { action, z } from "@stackforge/sdk";

import { Issue } from "../domain/entities/issue.entity.ts";

export const subscribeIssue = action(
  {
    name: "issues.subscribe",
    description:
      "Follow an issue, to hear of its changes and comments in the inbox; subscribed: false stops.",
    access: "read",
    input: z.object({ issue: z.string(), subscribed: z.boolean().default(true) }),
    output: Issue,
  },
  async ({ issue: ref, subscribed }, { tracker, issues, person }) => {
    const { issue } = await tracker.readable(ref);
    const next = Issue.subscribe(issue, person.id, subscribed);
    return next === issue ? issue : issues.update(next);
  },
);
