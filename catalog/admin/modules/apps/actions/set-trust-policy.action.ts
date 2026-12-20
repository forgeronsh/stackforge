import { action, z } from "@stackforge/sdk";

export const setTrustPolicy = action(
  {
    name: "apps.setTrust",
    description:
      "Turns on or off the rule that only Official and Partner apps install here, and the rule that only apps built by Forgeron Cloud do. Apps already installed keep running.",
    access: "admin",
    output: z.object({ only_trusted: z.boolean(), official_builds_only: z.boolean() }),
    input: z.object({
      only_trusted: z.boolean(),
      official_builds_only: z.boolean().optional(),
    }),
  },
  async ({ only_trusted, official_builds_only }, { admin }) =>
    admin.apps.setTrust(only_trusted, official_builds_only),
);
