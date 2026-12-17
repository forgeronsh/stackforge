import { action, z } from "@stackforge/sdk";

import { Invitation } from "../../../shared/views.ts";

export const inviteMember = action(
  {
    name: "people.invite",
    description: "Invites an address into teams: the server mails a link valid 7 days.",
    access: "admin",
    output: Invitation,
    input: z.object({
      email: z.string().trim().min(3).max(254),
      teams: z.array(z.string()).max(20).default([]),
    }),
  },
  async ({ email, teams }, { admin }) => (await admin.members.invite(email, teams)).invitation,
);
