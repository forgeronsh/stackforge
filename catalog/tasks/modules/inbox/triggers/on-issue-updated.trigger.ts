import { on, trigger } from "@stackforge/sdk";

type Change = { field: string; from: unknown; to: unknown };
type Line = [string, "assigned" | "unassigned" | "statusChanged" | "priorityRaised", string];

/**
 * Changes worth an inbox line: the new assignee and the one taken off; for the subscribers, a
 * new status and a priority raised to urgent or high.
 */
export const onIssueUpdated = trigger(
  { name: "inbox-on-issue-updated", on: on.event("issue.updated", { mode: "sync" }) },
  async (payload, { deliver }) => {
    const p = payload as {
      issueId: string;
      key: string;
      title: string;
      actorId: string;
      changes: Change[];
      subscriberIds: string[];
    };
    const lines: Line[] = [];
    for (const { field, from, to } of p.changes) {
      if (field === "assigneeId") {
        if (typeof to === "string") lines.push([to, "assigned", `${p.key} was assigned to you`]);
        if (typeof from === "string")
          lines.push([from, "unassigned", `${p.key} is no longer yours`]);
      }
      if (field === "statusId") {
        for (const id of p.subscriberIds)
          lines.push([id, "statusChanged", `${p.key} changed status`]);
      }
      if (
        field === "priority" &&
        typeof to === "number" &&
        to >= 1 &&
        to <= 2 &&
        (from === 0 || (from as number) > to)
      ) {
        const level = to === 1 ? "urgent" : "high";
        for (const id of p.subscriberIds)
          lines.push([id, "priorityRaised", `${p.key} is now ${level}`]);
      }
    }
    if (lines.length > 0) await deliver(p, lines);
  },
);
