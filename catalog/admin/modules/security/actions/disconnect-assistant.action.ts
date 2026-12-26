import { action, z } from "@stackforge/sdk";

export const disconnectAssistant = action(
  {
    name: "security.disconnectAssistant",
    description: "Ends the connection of an assistant at once; its person can connect it again.",
    access: "admin",
    input: z.object({ connection: z.string().min(1) }),
  },
  async ({ connection }, { admin }) => {
    await admin.assistants.disconnect(connection);
    return { connection };
  },
);
