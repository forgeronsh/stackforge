import { action, z } from "@stackforge/sdk";

export const setSecret = action(
  {
    name: "apps.setSecret",
    description:
      "Seals a value in the Vault for a secret an app declares, or replaces it. The value is never shown again.",
    access: "admin",
    input: z.object({
      app: z.string().min(1),
      name: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
      value: z.string().min(1).max(16_384),
    }),
    output: z.object({ updated_at: z.string() }),
  },
  async ({ app, name, value }, { admin }) => admin.apps.setSecret(app, name, value),
);

export const deleteSecret = action(
  {
    name: "apps.deleteSecret",
    description:
      "Removes the value of an app's secret: the app is refused it until it is set again.",
    access: "admin",
    input: z.object({ app: z.string().min(1), name: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/) }),
    output: z.object({ deleted: z.boolean() }),
  },
  async ({ app, name }, { admin }) => admin.apps.deleteSecret(app, name),
);
