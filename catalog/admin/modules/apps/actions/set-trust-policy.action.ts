import { action, z } from "@stackforge/sdk";

export const setTrustPolicy = action(
  {
    name: "apps.setTrust",
    description:
      "Turns on or off the rule that only Official and Partner apps install here. Apps already installed keep running.",
    access: "admin",
    output: z.object({ only_trusted: z.boolean() }),
    input: z.object({ only_trusted: z.boolean() }),
  },
  async ({ only_trusted }, { admin }) => admin.apps.setTrust(only_trusted),
);
