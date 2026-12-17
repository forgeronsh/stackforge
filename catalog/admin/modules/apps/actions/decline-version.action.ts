import { action, z } from "@stackforge/sdk";

export const declineVersion = action(
  {
    name: "apps.decline",
    description: "Drops the version waiting for an approval; the live one keeps serving.",
    access: "admin",
    input: z.object({ app: z.string().min(1) }),
  },
  async ({ app }, { admin }) => {
    await admin.apps.decline(app);
    return { app };
  },
);
