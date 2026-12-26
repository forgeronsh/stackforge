import { query, z } from "@stackforge/sdk";

import { Label } from "../domain/entities/label.entity.ts";
import { Status, type StatusRow } from "../domain/entities/status.entity.ts";
import { Team, type TeamRow } from "../domain/entities/team.entity.ts";

export const lookup = query(
  {
    name: "teams.lookup",
    description:
      "What a list of issues needs to name things: the teams the person can see, their statuses in workflow order, the labels their issues can carry, and whether the person is an admin of the app.",
    access: "read",
    input: z.object({}),
    output: z.object({
      teams: z.array(Team),
      statuses: z.array(Status),
      labels: z.array(Label),
      admin: z.boolean(),
    }),
  },
  async (_input, { db, teams, statuses, caller }) => {
    const all: TeamRow[] = await teams.list({ orderBy: { name: "a-z" } });
    const seen = all.filter(
      (t) =>
        t.archivedAt === null &&
        (!t.private || t.memberIds.includes(caller.id) || caller.has("admin")),
    );
    const ids = new Set(seen.map((t) => t.id));
    const rows: StatusRow[] = await statuses.list();
    const found = await db
      .selectFrom("labels")
      .selectAll()
      .where("archivedAt", "is", null)
      .orderBy("name")
      .execute();
    const own = rows.filter((s) => ids.has(s.teamId));
    return {
      teams: seen,
      statuses: own.length ? Status.sort(own[0]!, own) : [],
      labels: found.filter((l) => l.teamId === null || ids.has(l.teamId as string)),
      admin: caller.has("admin"),
    };
  },
);
