import { action, domainError, z } from "@stackforge/sdk";

import { Issue } from "../domain/entities/issue.entity.ts";

export const snoozeIssue = action(
  {
    name: "issues.snooze",
    description:
      "Put an issue in triage aside until a moment (until, ISO date and time): it leaves the triage queue and comes back then. until: null brings it back now.",
    access: "write",
    input: z.object({ issue: z.string(), until: z.coerce.date().nullable() }),
    output: Issue,
  },
  async ({ issue: ref, until }, { tracker, issues, clock }) => {
    const { issue } = await tracker.writable(ref);
    if (issue.family !== "triage") throw domainError("CONFLICT", `${issue.key} is not in triage.`);
    if (until !== null && until <= clock.now())
      throw domainError("INVALID_INPUT", "Snooze until a moment to come.");
    return issues.update(Issue.create({ ...issue, snoozedUntil: until }));
  },
);
