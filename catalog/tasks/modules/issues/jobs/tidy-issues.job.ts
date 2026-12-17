import { job } from "@stackforge/sdk";

import type { TeamRow } from "../../teams/index.ts";
import { Issue, type IssueRow } from "../domain/entities/issue.entity.ts";

const DAY_MS = 86_400_000;
/** A month, for these settings: thirty days. */
const MONTH_MS = 30 * DAY_MS;
/** How long a deleted issue stays in the trash. */
const TRASH_DAYS = 30;

/**
 * Every night, team by team, as Linear does: close the issues nobody touched for the months the
 * team set (into its first canceled status), archive the issues done or canceled that long ago,
 * and empty the trash of what was deleted more than 30 days ago. Keys stay taken.
 */
export const tidyIssues = job(
  {
    name: "tidy-issues",
    cron: "30 3 * * *",
    timezone: "UTC",
    description:
      "Close stale issues, archive old closed ones and empty the trash after 30 days, team by team.",
  },
  async ({ step, scheduledAt }, { db, issues, comments, relations, history, tracker, logger }) => {
    const now = scheduledAt.getTime();
    const teamIds: string[] = await step("teams", async () =>
      ((await tracker.teams().all()) as TeamRow[]).map((t) => t.id),
    );
    const idsWhere = async (
      teamId: string,
      families: readonly string[],
      column: "updatedAt" | "completedAt" | "canceledAt" | "trashedAt",
      before: number,
      archived: boolean | null,
    ) => {
      let q = db
        .selectFrom("issues")
        .select("id")
        .where("teamId", "=", teamId)
        .where(column, "<=", new Date(before).toISOString());
      if (families.length) q = q.where("family", "in", families);
      if (archived !== null) q = q.where("archivedAt", archived ? "is not" : "is", null);
      if (column !== "trashedAt") q = q.where("trashedAt", "is", null);
      return ((await q.execute()) as { id: string }[]).map((r) => r.id);
    };
    const totals = { closed: 0, archived: 0, purged: 0 };
    for (const teamId of teamIds) {
      const done = await step(`team-${teamId}`, async () => {
        const team: TeamRow = await tracker.teams().team(teamId);
        const counts = { closed: 0, archived: 0, purged: 0 };
        const { autoCloseMonths, autoArchiveMonths } = team.settings;
        if (autoCloseMonths !== null && team.archivedAt === null) {
          const canceled = await tracker.firstOf(team, "canceled");
          const stale = now - autoCloseMonths * MONTH_MS;
          for (const id of await idsWhere(
            teamId,
            ["triage", "backlog", "unstarted"],
            "updatedAt",
            stale,
            false,
          )) {
            const issue: IssueRow = await issues.get(id);
            await tracker.save(issue, Issue.setStatus(issue, canceled, scheduledAt));
            counts.closed += 1;
          }
        }
        const old = now - autoArchiveMonths * MONTH_MS;
        const closed = [
          ...(await idsWhere(teamId, ["completed"], "completedAt", old, false)),
          ...(await idsWhere(teamId, ["canceled", "duplicate"], "canceledAt", old, false)),
        ];
        for (const id of closed) {
          const issue: IssueRow = await issues.get(id);
          await issues.update(Issue.archive(issue, scheduledAt));
          await tracker.record(id, "archived");
          counts.archived += 1;
        }
        for (const id of await idsWhere(teamId, [], "trashedAt", now - TRASH_DAYS * DAY_MS, null)) {
          for (const table of [comments, history])
            for (const row of (await table.list({ where: { issueId: id } })) as { id: string }[])
              await table.delete(row.id);
          for (const row of (await db
            .selectFrom("relations")
            .select("id")
            .where((eb: any) => eb.or([eb("fromId", "=", id), eb("toId", "=", id)]))
            .execute()) as { id: string }[])
            await relations.delete(row.id);
          await issues.delete(id);
          counts.purged += 1;
        }
        return counts;
      });
      totals.closed += done.closed;
      totals.archived += done.archived;
      totals.purged += done.purged;
    }
    logger.info("issues tidied", totals);
  },
);
