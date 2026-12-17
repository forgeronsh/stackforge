import { action, z } from "@stackforge/sdk";

import { LiveVersion } from "../../../shared/views.ts";

export const approveVersion = action(
  {
    name: "apps.approve",
    description: "Puts the version waiting for an approval live, with what it asks for.",
    access: "admin",
    output: LiveVersion,
    input: z.object({ app: z.string().min(1) }),
  },
  async ({ app }, { admin }) => admin.apps.approve(app),
);
