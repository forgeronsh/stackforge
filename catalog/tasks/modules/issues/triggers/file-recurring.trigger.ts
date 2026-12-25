import { on, trigger } from "@stackforge/sdk";

import type { TeamRow } from "../../teams/index.ts";
import { Recurrence, type RecurrenceRow } from "../domain/entities/recurrence.entity.ts";

const DAY_MS = 86_400_000;

/**
 * Every hour, file the recurring issues that are due, as the person who set them up, with their
 * sub-issues; then set the next time. A team archived pauses its recurring issues.
 */
export const fileRecurring = trigger(
  {
    name: "file-recurring",
    on: on.cron("0 * * * *", { timezone: "UTC" }),
    description: "File the recurring issues that are due, and set when each comes back.",
  },
  async ({ step, scheduledAt }, { db, recurrences, tracker, opener, logger }) => {
    const due: string[] = await step("due", async () =>
      (
        (await db
          .selectFrom("recurrences")
          .select("id")
          .where("pausedAt", "is", null)
          .where("nextAt", "<=", scheduledAt.toISOString())
          .execute()) as { id: string }[]
      ).map((r) => r.id),
    );
    for (const id of due) {
      await step(`file-${id}`, async () => {
        const recurrence: RecurrenceRow = await recurrences.get(id);
        const team: TeamRow = await tracker.teams().team(recurrence.teamId);
        if (team.archivedAt) {
          await recurrences.update(Recurrence.pause(recurrence, scheduledAt));
          return;
        }
        const { dueInDays, subIssues, ...fields } = recurrence.fields;
        const source = { kind: "recurring" as const, label: "Recurring issue", ref: recurrence.id };
        const dueDate =
          dueInDays === null
            ? null
            : new Date(scheduledAt.getTime() + dueInDays * DAY_MS).toISOString().slice(0, 10);
        const parent = await opener.open(
          team,
          { ...fields, dueDate, source },
          recurrence.creatorId,
        );
        for (const sub of subIssues)
          await opener.open(
            team,
            { ...sub, parentId: parent.id, projectId: parent.projectId, source },
            recurrence.creatorId,
          );
        await recurrences.update(
          Recurrence.filedOne(recurrence, parent.id, scheduledAt, team.settings.timezone),
        );
      });
    }
    logger.info("recurring issues filed", { count: due.length });
  },
);
