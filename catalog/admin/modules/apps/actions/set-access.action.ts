import { action, z } from "@stackforge/sdk";

import { Grant } from "../../../shared/views.ts";

export const setAccess = action(
  {
    name: "apps.setAccess",
    description:
      "Gives a team (team:<id>), a person (person:<id>) or everyone a role of an app, chosen levels, every level, or nothing; for good, or until a time.",
    access: "admin",
    input: z.object({
      app: z.string().min(1),
      subject: z.string().min(1),
      grant: Grant,
      until: z.string().optional(),
    }),
  },
  async ({ app, subject, grant, until }, { admin }) => {
    await admin.apps.setAccess(app, subject, grant, until);
    return { app, subject, grant };
  },
);
