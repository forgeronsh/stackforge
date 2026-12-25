import { action, z } from "@stackforge/sdk";

export const installApp = action(
  {
    name: "marketplace.install",
    description:
      "Installs a Forgeron app in the Organization, answers the requests for it, and opens it to everyone (the default), to some teams, or to the admins alone.",
    access: "admin",
    output: z.object({ version: z.string() }),
    input: z.object({
      app: z.string().min(1),
      open: z
        .discriminatedUnion("to", [
          z.object({ to: z.literal("everyone") }),
          z.object({ to: z.literal("teams"), teams: z.array(z.string().min(1)).min(1).max(50) }),
          z.object({ to: z.literal("admins") }),
        ])
        .default({ to: "everyone" }),
    }),
  },
  async ({ app, open }, { admin }) => {
    const done = await admin.marketplace.install(app);
    // The server opens a new app to everyone, in its default role: that is the first choice.
    if (open.to === "everyone") return done;
    const installed = (await admin.apps.list()).apps.find((a) => a.app_id === app);
    if (installed === undefined) return done;
    await admin.apps.setAccess(installed.id, "everyone", { kind: "none" });
    if (open.to === "admins") return done;
    const role = installed.profiles.find((p) => p.default) ?? installed.profiles[0];
    for (const team of open.teams) {
      await admin.apps.setAccess(
        installed.id,
        `team:${team}`,
        role ? { kind: "profile", profile: role.name } : { kind: "custom", levels: ["read"] },
      );
    }
    return done;
  },
);
