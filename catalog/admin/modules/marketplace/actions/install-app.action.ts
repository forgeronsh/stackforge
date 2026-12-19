import { action, z } from "@stackforge/sdk";

export const installApp = action(
  {
    name: "marketplace.install",
    description: "Installs a Forgeron app in the Organization, and answers the requests for it.",
    access: "admin",
    output: z.object({ version: z.string() }),
    input: z.object({ app: z.string().min(1) }),
  },
  async ({ app }, { admin }) => admin.marketplace.install(app),
);
