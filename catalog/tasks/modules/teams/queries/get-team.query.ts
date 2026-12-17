import { query, z } from "@stackforge/sdk";

import { Label } from "../domain/entities/label.entity.ts";
import { Status } from "../domain/entities/status.entity.ts";
import { Team } from "../domain/entities/team.entity.ts";

export const getTeam = query(
  {
    name: "teams.get",
    description:
      "A team by id or key (OPS), with its statuses in workflow order and the labels its issues can carry (its own and the app's).",
    access: "read",
    input: z.object({ team: z.string().min(1) }),
    output: z.object({ team: Team, statuses: z.array(Status), labels: z.array(Label) }),
  },
  async ({ team: ref }, { db, teams, statuses, authorize }) => {
    const team =
      (await teams.find(ref)) ??
      (await teams.list({ where: { key: ref.toUpperCase() }, limit: 1 }))[0] ??
      (await teams.get(ref));
    authorize("team.read", team);
    const own = await statuses.list({ where: { teamId: team.id } });
    const found = await db
      .selectFrom("labels")
      .selectAll()
      .where((eb) => eb.or([eb("teamId", "=", team.id), eb("teamId", "is", null)]))
      .where("archivedAt", "is", null)
      .orderBy("name")
      .execute();
    return { team, statuses: own.length ? Status.sort(own[0]!, own) : [], labels: found };
  },
);
