import { on, trigger } from "@stackforge/sdk";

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
export const tidyIssues = trigger(
  {
    name: "tidy-issues",
    on: on.cron("30 3 * * *", { timezone: "UTC" }),
    description:
      "Close stale issues, archive old closed ones and empty the trash after 30 days, team by team.",
  },
  async ({ step, scheduledAt }, { issues, comments, relations, history, tracker, logger }) => {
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
      const ids: string[] = [];
      const where = {
        teamId,
        [column]: { lte: new Date(before) },
        ...(families.length ? { family: { in: families } } : {}),
        ...(archived === null ? {} : { archivedAt: archived ? { ne: null } : null }),
        ...(column === "trashedAt" ? {} : { trashedAt: null }),
      };
      for await (const { id } of issues.each({ where })) ids.push(id);
      return ids;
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
          await comments.deleteMany({ where: { issueId: id } });
          await history.deleteMany({ where: { issueId: id } });
          await relations.deleteMany({ where: { OR: [{ fromId: id }, { toId: id }] } });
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
