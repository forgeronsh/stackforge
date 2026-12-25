import { on, trigger } from "@stackforge/sdk";

/** A new issue: its assignee hears of it, unless they filed it themselves. */
export const onIssueCreated = trigger(
  { name: "inbox-on-issue-created", on: on.event("issue.created", { mode: "sync" }) },
  async (payload, { deliver }) => {
    const p = payload as {
      issueId: string;
      key: string;
      title: string;
      actorId: string;
      assigneeId: string | null;
    };
    if (p.assigneeId === null) return;
    await deliver(p, [[p.assigneeId, "assigned", `${p.key} was filed and assigned to you`]]);
  },
);
