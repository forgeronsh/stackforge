import { action, z } from "@stackforge/sdk";

import { Grant } from "../../../shared/views.ts";

export const setAccess = action(
  {
    name: "apps.setAccess",
    description:
      "Gives a team (team:<id>) or everyone a role of an app, chosen levels, every level, or nothing.",
    access: "admin",
    input: z.object({ app: z.string().min(1), subject: z.string().min(1), grant: Grant }),
  },
  async ({ app, subject, grant }, { admin }) => {
    await admin.apps.setAccess(app, subject, grant);
    return { app, subject, grant };
  },
);
