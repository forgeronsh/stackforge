import { query, z } from "@stackforge/sdk";

import { Issue } from "../domain/entities/issue.entity.ts";

export const triageQueue = query(
  {
    name: "issues.triage",
    description:
      "The triage queue of a team: issues waiting to be accepted, declined or marked as duplicates, oldest first. Snoozed ones come back when their time comes; snoozed: true lists them.",
    access: "read",
    input: z.object({ teamId: z.string(), snoozed: z.boolean().default(false) }),
    output: z.array(Issue.extend({ createdAt: z.date() })),
  },
  async ({ teamId, snoozed }, { db, tracker, clock, authorize }) => {
    authorize("team.read", await tracker.teams().team(teamId));
    const now = clock.now().toISOString();
    return db
      .selectFrom("issues")
      .selectAll()
      .where("teamId", "=", teamId)
      .where("family", "=", "triage")
      .where("trashedAt", "is", null)
      .where("archivedAt", "is", null)
      .where((eb: any) =>
        snoozed
          ? eb("snoozedUntil", ">", now)
          : eb.or([eb("snoozedUntil", "is", null), eb("snoozedUntil", "<=", now)]),
      )
      .orderBy("createdAt")
      .orderBy("id")
      .execute();
  },
);
