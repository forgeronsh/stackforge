import { query, z } from "@stackforge/sdk";

import type { TeamRow } from "../../teams/index.ts";
import { View, type ViewRow } from "../domain/entities/view.entity.ts";

export const listViews = query(
  {
    name: "views.list",
    description:
      "The views the person sees: their own and the shared ones of their teams and of the whole app, by name. teamId keeps one team's; archived: true lists the archived ones.",
    access: "read",
    input: z.object({ teamId: z.string().optional(), archived: z.boolean().default(false) }),
    output: z.array(View),
  },
  async ({ teamId, archived }, { views, person, modules }) => {
    const teams = await (modules.teams as { all(): Promise<TeamRow[]> }).all();
    const members = new Map(teams.map((t) => [t.id, t.memberIds]));
    const all: ViewRow[] = await views.list();
    return all
      .filter((v) => (archived ? v.archivedAt !== null : v.archivedAt === null))
      .filter((v) => teamId === undefined || v.teamId === teamId)
      .filter((v) => View.visibleTo(v, person.id, v.teamId ? (members.get(v.teamId) ?? []) : null))
      .sort((a, b) => a.name.localeCompare(b.name));
  },
);
