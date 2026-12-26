import { action, z } from "@stackforge/sdk";

const input = z.object({ invitation: z.string().min(1) });

export const renewInvitation = action(
  {
    name: "people.renewInvitation",
    description: "Mails a new link in place of a waiting invitation's; the old one stops working.",
    access: "admin",
    input,
    output: input,
  },
  async ({ invitation }, { admin }) => {
    const renewed = await admin.members.renewInvitation(invitation);
    return { invitation: renewed.invitation.id };
  },
);

export const cancelInvitation = action(
  {
    name: "people.cancelInvitation",
    description: "Takes a waiting invitation back: its link stops working.",
    access: "admin",
    input,
  },
  async ({ invitation }, { admin }) => {
    await admin.members.cancelInvitation(invitation);
    return { invitation };
  },
);
