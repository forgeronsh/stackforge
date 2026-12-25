import { on, trigger } from "@stackforge/sdk";

import { Issue, type IssueRow } from "../domain/entities/issue.entity.ts";

/** Warn this long before an SLA breaches. */
const AHEAD_MS = 3_600_000;

/**
 * Every quarter of an hour, tell the people on an open issue, once, that its SLA breaches
 * within the hour or has breached. Each issue is a durable step.
 */
export const watchSlas = trigger(
  {
    name: "watch-slas",
    on: on.cron("*/15 * * * *", { timezone: "UTC" }),
    description:
      "Warn the assignee and subscribers of the open issues whose SLA breaches within the hour.",
  },
  async ({ step, scheduledAt }, { db, issues, events }) => {
    const now = scheduledAt.getTime();
    const due: string[] = await step("due", async () => {
      // Rows read through db come as stored (JSON as text): read each one through its table.
      const found = (await db
        .selectFrom("issues")
        .select("id")
        .where("sla", "is not", null)
        .where("family", "in", ["triage", "backlog", "unstarted", "started"])
        .where("trashedAt", "is", null)
        .execute()) as { id: string }[];
      const rows: IssueRow[] = await Promise.all(found.map((r) => issues.get(r.id)));
      return rows
        .filter(
          (i) =>
            i.sla !== null &&
            i.sla.outcome === null &&
            i.sla.notifiedAt === null &&
            i.sla.breachesAt.getTime() - now <= AHEAD_MS,
        )
        .map((i) => i.id);
    });
    for (const id of due) {
      await step(`warn-${id}`, async () => {
        const issue: IssueRow = await issues.get(id);
        const sla = issue.sla;
        if (!sla || sla.notifiedAt !== null) return;
        await issues.update(Issue.create({ ...issue, sla: { ...sla, notifiedAt: scheduledAt } }));
        events.emit("issue.slaAtRisk", {
          issueId: issue.id,
          key: issue.key,
          title: issue.title,
          breachesAt: sla.breachesAt.toISOString(),
          breached: sla.breachesAt.getTime() <= now,
          assigneeId: issue.assigneeId,
          subscriberIds: issue.subscriberIds,
        });
      });
    }
  },
);
