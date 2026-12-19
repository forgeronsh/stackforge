import { action, z } from "@stackforge/sdk";

export const requestApp = action(
  {
    name: "marketplace.request",
    description: "Asks the admins to install an app, with a line on why.",
    access: "request",
    output: z.object({}),
    input: z.object({ app: z.string().min(1), note: z.string().max(280).default("") }),
  },
  async ({ app, note }, { admin }) => admin.marketplace.request(app, note),
);
