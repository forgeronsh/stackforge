// How far a cycle has come: what the progress query shows and the nightly snapshots keep.
import { service, type Context } from "@stackforge/sdk";

import type { CycleRow } from "../../planning/index.ts";
import type { TeamRow } from "../../teams/index.ts";

export const progress = service("progress", (ctx: Context) => {
  const { db } = ctx;
  return {
    /**
     * A cycle now: scope, started and done, in points when the team estimates (an issue
     * without estimate counts 1 point, as in Linear) and in issues otherwise.
     */
    async measure(
      cycle: CycleRow,
    ): Promise<{ unit: "points" | "issues"; scope: number; started: number; completed: number }> {
      const team = await (ctx.modules.teams as { team(id: string): Promise<TeamRow> }).team(
        cycle.teamId,
      );
      const points = team.settings.estimates.scale !== "none";
      const rows = (await db
        .selectFrom("issues")
        .select(["family", "estimate"])
        .where("cycleId", "=", cycle.id)
        .where("trashedAt", "is", null)
        .where("family", "not in", ["triage", "canceled", "duplicate"])
        .execute()) as { family: string; estimate: number | null }[];
      const weight = (r: { estimate: number | null }) => (points ? (r.estimate ?? 1) : 1);
      const sum = (pick: (r: { family: string }) => boolean) =>
        rows.filter(pick).reduce((total, r) => total + weight(r), 0);
      return {
        unit: points ? "points" : "issues",
        scope: sum(() => true),
        started: sum((r) => r.family === "started"),
        completed: sum((r) => r.family === "completed"),
      };
    },
  };
});
