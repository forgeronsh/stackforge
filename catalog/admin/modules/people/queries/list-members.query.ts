import { query, z } from "@stackforge/sdk";

import { Members } from "../../../shared/views.ts";

export const listMembers = query(
  {
    name: "people.members",
    description:
      "Every person of the Organization with their teams, and the invitations not accepted yet.",
    access: "read",
    output: Members,
    input: z.object({}),
  },
  async (_input, { admin }) => admin.members.list(),
);
