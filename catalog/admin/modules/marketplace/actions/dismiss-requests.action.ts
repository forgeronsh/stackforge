import { action, z } from "@stackforge/sdk";

export const dismissRequests = action(
  {
    name: "marketplace.dismiss",
    description: "Drops the requests for an app.",
    access: "admin",
    output: z.object({}),
    input: z.object({ app: z.string().min(1) }),
  },
  async ({ app }, { admin }) => admin.marketplace.dismiss(app),
);
