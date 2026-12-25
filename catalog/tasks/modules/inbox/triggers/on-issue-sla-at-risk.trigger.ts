import { on, trigger } from "@stackforge/sdk";

/** An SLA about to breach: the assignee first, then whoever follows the issue. */
export const onIssueSlaAtRisk = trigger(
  { name: "inbox-on-issue-sla-at-risk", on: on.event("issue.slaAtRisk", { mode: "sync" }) },
  async (payload, { deliver }) => {
    const p = payload as {
      issueId: string;
      key: string;
      title: string;
      breachesAt: string;
      breached: boolean;
      assigneeId: string | null;
      subscriberIds: string[];
    };
    const text = p.breached
      ? `SLA breached on ${p.key}: ${p.title}`
      : `SLA breaches at ${p.breachesAt.slice(11, 16)} UTC on ${p.key}: ${p.title}`;
    const people = [...new Set([...(p.assigneeId ? [p.assigneeId] : []), ...p.subscriberIds])];
    await deliver(
      { issueId: p.issueId, key: p.key, title: p.title, actorId: "system" },
      people.map((id): [string, "slaAtRisk", string] => [id, "slaAtRisk", text]),
    );
  },
);
