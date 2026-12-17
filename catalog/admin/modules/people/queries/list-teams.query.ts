import { query, z } from "@stackforge/sdk";

import { Teams } from "../../../shared/views.ts";

export const listTeams = query(
  {
    name: "people.teams",
    description: "Every team with the people in it, built-in teams (admin, developer) included.",
    access: "read",
    output: Teams,
    input: z.object({}),
  },
  async (_input, { admin }) => admin.teams.list(),
);
